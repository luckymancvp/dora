import type { WithId } from "mongodb";
import { getConversationsCollection, getShopSettingsCollection } from "@/lib/db/collections";
import { getShops, resolveShopNameByUserId } from "@/lib/services/shop-read";
import type { ShopItem } from "@/lib/types/etsy";
import {
  INACTIVE_SHOPS_CACHE_TTL_MS,
  type ShopSettingDTO,
  type ShopSettingDoc,
} from "@/lib/types/shop-settings";

/** Lỗi nghiệp vụ mang status — errorResponse() đọc `.status` để trả 4xx. */
class ShopSettingError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = "ShopSettingError";
  }
}

// ── Cache in-memory danh sách shop inactive ────────────────────────────────
// Dashboard gọi 5-6 endpoint analytics song song + Inbox poll liên tục, mỗi lần đều cần
// danh sách shop inactive ⇒ cache module-level TTL ngắn + gộp in-flight để khỏi bắn N query
// giống nhau cùng lúc. PATCH ở instance này xoá cache ngay; instance khác tự hết hạn ≤ TTL.

interface CacheEntry<T> {
  value: T;
  at: number;
  /** Khoá đầu vào (chỉ dùng cho cache conversation ids: danh sách shop inactive đã dùng để tính). */
  key?: string;
}

let inactiveIdsCache: CacheEntry<number[]> | null = null;
let inactiveIdsInflight: Promise<number[]> | null = null;
let inactiveConvCache: CacheEntry<number[]> | null = null;
let inactiveConvInflight: { key: string; promise: Promise<number[]> } | null = null;
/**
 * Tăng mỗi lần invalidate: promise đang bay được khởi tạo TRƯỚC khi invalidate có thể đọc dữ liệu
 * cũ — không cho nó ghi đè cache mới (tránh vừa tắt shop xong lại bị cache bản trước đó 30s).
 */
let cacheGeneration = 0;

function isFresh<T>(entry: CacheEntry<T> | null): entry is CacheEntry<T> {
  return !!entry && Date.now() - entry.at < INACTIVE_SHOPS_CACHE_TTL_MS;
}

/** Xoá cache shop inactive (+ conversation ids suy ra từ nó). Gọi sau mỗi lần ghi shop_settings. */
export function invalidateShopSettingsCache(): void {
  cacheGeneration++;
  inactiveIdsCache = null;
  inactiveIdsInflight = null;
  inactiveConvCache = null;
  inactiveConvInflight = null;
}

/**
 * Danh sách shopUserId (= conversations.user_data.user_id) đang inactive.
 * FAIL-OPEN: lỗi DB ⇒ dùng bản cache cũ nếu có, không thì [] — dashboard/inbox không được chết
 * chỉ vì bảng setting (cùng tinh thần `getShops().catch(() => [])` trong analytics).
 */
export async function getInactiveShopUserIds(): Promise<number[]> {
  if (isFresh(inactiveIdsCache)) return inactiveIdsCache.value;
  if (inactiveIdsInflight) return inactiveIdsInflight;

  const gen = cacheGeneration;
  const promise = (async () => {
    try {
      const coll = await getShopSettingsCollection();
      const docs = await coll
        .find({ active: false }, { projection: { shopUserId: 1 } })
        .toArray();
      const ids = Array.from(
        new Set(
          docs
            .map((d) => d.shopUserId)
            .filter((v): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0),
        ),
      );
      if (gen === cacheGeneration) inactiveIdsCache = { value: ids, at: Date.now() };
      return ids;
    } catch (e) {
      console.warn("[getInactiveShopUserIds] failed:", (e as Error)?.message);
      return inactiveIdsCache?.value ?? [];
    } finally {
      if (gen === cacheGeneration) inactiveIdsInflight = null;
    }
  })();
  inactiveIdsInflight = promise;
  return promise;
}

/**
 * etsy.conversation_id của mọi hội thoại thuộc shop inactive — cho các collection KHÔNG có
 * shop id (vd `messages` → năng suất nhân viên) lọc bằng `conversation_id $nin`.
 * Không có shop inactive ⇒ [] ngay, không query. Cùng TTL/invalidate/fail-open với
 * getInactiveShopUserIds. Hội thoại mới của shop inactive phát sinh trong ≤ TTL có thể lọt — chấp nhận.
 */
export async function getInactiveShopConversationIds(): Promise<number[]> {
  const inactive = await getInactiveShopUserIds();
  if (inactive.length === 0) return [];

  // Khoá theo danh sách shop inactive: nếu danh sách đổi (instance khác bật/tắt, cache ids
  // hết hạn và đọc lại) thì không dùng nhầm conversation ids tính theo danh sách cũ.
  const key = [...inactive].sort((a, b) => a - b).join(",");
  if (isFresh(inactiveConvCache) && inactiveConvCache.key === key) return inactiveConvCache.value;
  if (inactiveConvInflight && inactiveConvInflight.key === key) return inactiveConvInflight.promise;

  const gen = cacheGeneration;
  const promise = (async () => {
    try {
      const coll = await getConversationsCollection();
      const raw: unknown[] = await coll.distinct("etsy.conversation_id", {
        "user_data.user_id": { $in: inactive },
      } as Parameters<typeof coll.distinct>[1]);
      const ids = raw.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
      if (gen === cacheGeneration) inactiveConvCache = { value: ids, at: Date.now(), key };
      return ids;
    } catch (e) {
      console.warn("[getInactiveShopConversationIds] failed:", (e as Error)?.message);
      return inactiveConvCache?.key === key ? inactiveConvCache.value : [];
    } finally {
      if (gen === cacheGeneration && inactiveConvInflight?.key === key) inactiveConvInflight = null;
    }
  })();
  inactiveConvInflight = { key, promise };
  return promise;
}

// ── Trang Cài đặt ──────────────────────────────────────────────────────────

/** Projection đủ field để dựng ShopSettingDTO. */
const SETTING_PROJECTION = {
  shopUserId: 1,
  shopName: 1,
  active: 1,
  updated_by: 1,
  updated_at: 1,
} as const;

type SettingRow = Pick<ShopSettingDoc, "shopUserId" | "shopName" | "active" | "updated_by" | "updated_at">;

/**
 * Dựng 1 dòng DTO. Ưu tiên thông tin sống từ getShops (tên/avatar/online hiện tại);
 * shop không còn hội thoại 3 tháng ⇒ chỉ còn doc ⇒ tên lưu trong doc, avatar "", offline.
 * Không có doc ⇒ active (mặc định), chưa từng đổi ⇒ updatedBy/updatedAt null.
 */
function toDTO(userId: number, item: ShopItem | undefined, doc: SettingRow | null | undefined): ShopSettingDTO {
  const updatedAt = doc?.updated_at instanceof Date ? doc.updated_at.toISOString() : null;
  return {
    userId,
    shopName: item?.shopName || (typeof doc?.shopName === "string" ? doc.shopName : "") || "",
    avatar: item?.avatar ?? "",
    online: item?.online ?? false,
    active: typeof doc?.active === "boolean" ? doc.active : true,
    updatedBy: typeof doc?.updated_by === "string" && doc.updated_by ? doc.updated_by : null,
    updatedAt,
  };
}

/** Cùng thứ tự với getShops: online trước, rồi theo tên. */
function sortShops(rows: ShopSettingDTO[]): ShopSettingDTO[] {
  return rows.sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    return a.shopName.localeCompare(b.shopName);
  });
}

/**
 * Danh sách shop cho trang Cài đặt = HỢP của getShops() (shop có hội thoại 3 tháng) và MỌI doc
 * shop_settings — shop inactive đã hết hội thoại 3 tháng vẫn phải hiện để còn bật lại được.
 */
export async function listShopSettings(): Promise<ShopSettingDTO[]> {
  const coll = await getShopSettingsCollection();
  const [shops, docs] = await Promise.all([
    getShops(),
    coll.find({}, { projection: SETTING_PROJECTION }).toArray() as Promise<WithId<SettingRow>[]>,
  ]);

  const docById = new Map<number, SettingRow>();
  for (const d of docs) {
    if (typeof d.shopUserId === "number" && d.shopUserId > 0) docById.set(d.shopUserId, d);
  }

  const rows: ShopSettingDTO[] = [];
  const seen = new Set<number>();
  for (const s of shops) {
    if (seen.has(s.userId)) continue;
    seen.add(s.userId);
    rows.push(toDTO(s.userId, s, docById.get(s.userId)));
  }
  for (const [userId, d] of docById) {
    if (seen.has(userId)) continue;
    seen.add(userId);
    rows.push(toDTO(userId, undefined, d));
  }
  return sortShops(rows);
}

/**
 * Bật/tắt 1 shop (chung cả team). Upsert theo shopUserId (index uq_shop_user_id); bật lại KHÔNG xoá
 * doc, chỉ set active:true để giữ vết updated_by. Idempotent.
 * shopName do server tự tra (getShops → resolveShopNameByUserId); tra không ra thì giữ tên cũ trong doc.
 */
export async function setShopActive(userId: number, active: boolean, email: string): Promise<ShopSettingDTO> {
  if (!Number.isSafeInteger(userId) || userId <= 0) {
    throw new ShopSettingError(400, "userId không hợp lệ");
  }
  if (typeof active !== "boolean") {
    throw new ShopSettingError(400, "active phải là boolean");
  }

  // getShops lỗi (vd Ably/DB chậm) không được chặn việc bật/tắt — chỉ mất avatar/online ở response.
  const shops = await getShops().catch(() => [] as ShopItem[]);
  const item = shops.find((s) => s.userId === userId);
  const shopName = item?.shopName || (await resolveShopNameByUserId(userId));

  const coll = await getShopSettingsCollection();
  const now = new Date();
  // Không để cùng field ở cả $set và $setOnInsert (Mongo báo conflict): có tên ⇒ $set; không có ⇒
  // chỉ đặt "" khi tạo mới, doc cũ giữ nguyên tên đã lưu.
  const update = {
    $set: { active, updated_by: email, updated_at: now, ...(shopName ? { shopName } : {}) },
    $setOnInsert: { shopUserId: userId, created_at: now, ...(shopName ? {} : { shopName: "" }) },
  };
  const opts = { upsert: true, returnDocument: "after" as const, projection: SETTING_PROJECTION };

  let doc: SettingRow | null;
  try {
    doc = (await coll.findOneAndUpdate({ shopUserId: userId }, update, opts)) as SettingRow | null;
  } catch (e) {
    // 2 request upsert đồng thời cho shop chưa có doc: 1 bên dính E11000 (unique) ⇒ thử lại 1 lần,
    // lúc này doc đã tồn tại nên thành update thường.
    if ((e as { code?: unknown })?.code !== 11000) throw e;
    doc = (await coll.findOneAndUpdate({ shopUserId: userId }, update, opts)) as SettingRow | null;
  }

  invalidateShopSettingsCache();
  return toDTO(userId, item, doc);
}
