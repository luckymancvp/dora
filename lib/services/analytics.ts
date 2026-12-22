import type { Document, Filter, WithId } from "mongodb";
import {
  getAiSuggestionEventsCollection,
  getConversationsCollection,
  getMessagesCollection,
} from "@/lib/db/collections";
import { getShops } from "@/lib/services/shop-read";
import { getInactiveShopConversationIds, getInactiveShopUserIds } from "@/lib/services/shop-settings";
import { mapConversation } from "@/lib/services/conversation-read";
import { COMPLETED_LIST_LIMIT } from "@/lib/types/etsy";
import type {
  AgentPerformanceResponse,
  AiEffectivenessResponse,
  CompletedConversationsResponse,
  CompletedScope,
  ShopAnalyticsResponse,
  ConversationDoc,
  MessageOverviewResponse,
  OverviewTotals,
  ShopMetricRow,
  ShopOverviewRow,
  TagOverviewRow,
  TagsOverviewResponse,
  UnreadConvItem,
} from "@/lib/types/etsy";

/** Tag đánh dấu đã xử lý — hội thoại có 1 trong các tag này KHÔNG tính là unread. */
const HANDLED_TAGS = ["handled", "approved"];

/** Giới hạn số hội thoại unread fetch về (oldest-first) để liệt kê + mở nhiều tab. */
const UNREAD_FETCH_LIMIT = 3000;
/** Giới hạn số hội thoại unread đính kèm mỗi shop/tag. */
const UNREAD_PER_BUCKET = 200;

/** Projection đủ field cho mapConversation() (xem conversation-read.ts). */
const UNREAD_PROJECTION = {
  "etsy.conversation_id": 1,
  "etsy.other_user": 1,
  "etsy.buyer_info.buyer_profile": 1,
  "etsy.excerpt": 1,
  "etsy.preview": 1,
  "etsy.title": 1,
  "etsy.message_count": 1,
  "etsy.has_replied": 1,
  lastMessageDate: 1,
  tags: 1,
  "user_data.user_id": 1,
} as const;

export interface AnalyticsOpts {
  from?: number | null; // unix giây
  to?: number | null; // unix giây
  shopIds?: number[];
  /** Shop inactive cần loại (user_data.user_id $nin). Chỉ service tự điền — route KHÔNG đọc từ query. */
  excludeShopIds?: number[];
}

/** Khoảng [from,to] trên lastMessageDate (unix giây). */
function dateClause(from?: number | null, to?: number | null): Record<string, number> | null {
  const range: Record<string, number> = {};
  if (typeof from === "number" && Number.isFinite(from)) range.$gte = from;
  if (typeof to === "number" && Number.isFinite(to)) range.$lte = to;
  return Object.keys(range).length > 0 ? range : null;
}

/** Match cơ bản cho collection conversations (date + shop). */
function buildBaseMatch(opts: AnalyticsOpts): Filter<ConversationDoc> {
  const m: Record<string, unknown> = {};
  const dc = dateClause(opts.from, opts.to);
  if (dc) m.lastMessageDate = dc;
  // Gộp $in (bộ lọc shop) và $nin (shop inactive) trên CÙNG khoá để không ghi đè nhau.
  // $nin vẫn khớp doc THIẾU user_data.user_id ⇒ dòng "Chưa xác định shop" giữ nguyên.
  const cond: Record<string, unknown> = {};
  if (opts.shopIds && opts.shopIds.length > 0) cond.$in = opts.shopIds;
  if (opts.excludeShopIds && opts.excludeShopIds.length > 0) cond.$nin = opts.excludeShopIds;
  if (Object.keys(cond).length > 0) m["user_data.user_id"] = cond;
  return m as Filter<ConversationDoc>;
}

/** Điền excludeShopIds = shop inactive (trang Cài đặt) — mọi số liệu dashboard bỏ các shop này. */
async function withInactiveExcluded(opts: AnalyticsOpts): Promise<AnalyticsOpts> {
  return { ...opts, excludeShopIds: await getInactiveShopUserIds() };
}

/**
 * Biểu thức aggregation: 1 nếu hội thoại là unread (has_replied=false và không có tag handled).
 * Dùng trong $cond để $sum.
 */
const UNREAD_EXPR = {
  $and: [
    { $eq: ["$etsy.has_replied", false] },
    {
      $eq: [
        { $size: { $setIntersection: [{ $ifNull: ["$tags", []] }, HANDLED_TAGS] } },
        0,
      ],
    },
  ],
};

/**
 * Filter find(): hội thoại "đã xong" = PHẦN BÙ CHÍNH XÁC của UNREAD_EXPR — sửa cái này thì
 * sửa cái kia, không thì số trên cột "Đã xong" (total - unread) lệch với số tin mở ra.
 * `$ne: false` khớp cả has_replied thiếu/null/true: đúng như `$eq` trong aggregate coi
 * field thiếu là "không unread".
 */
const COMPLETED_MATCH = {
  $or: [{ "etsy.has_replied": { $ne: false } }, { tags: { $in: HANDLED_TAGS } }],
} as Filter<ConversationDoc>;

/**
 * Bucket "No Tag": tags rỗng/không tồn tại. Dùng chung cho phép đếm (getTagsOverview) và
 * danh sách tin đã xong (getCompletedConversations) để 2 bên luôn cùng tập hội thoại.
 * (Doc có `tags: null` không thuộc bucket nào — chấp nhận, nhất quán cả 2 phía.)
 */
const UNTAGGED_MATCH = {
  $or: [{ tags: { $exists: false } }, { tags: { $size: 0 } }],
} as Filter<ConversationDoc>;

/** Tổng Total/Unread/Completed cho 1 base match. */
async function computeTotals(base: Filter<ConversationDoc>): Promise<OverviewTotals> {
  const coll = await getConversationsCollection();
  const rows = await coll
    .aggregate<{ total: number; unread: number }>([
      { $match: base },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          unread: { $sum: { $cond: [UNREAD_EXPR, 1, 0] } },
        },
      },
    ])
    .toArray();
  const total = rows[0]?.total ?? 0;
  const unread = rows[0]?.unread ?? 0;
  return { total, unread, completed: Math.max(total - unread, 0) };
}

/**
 * Lấy danh sách hội thoại unread (oldest-first) trong phạm vi base match.
 * Trả về dạng đã map (có name/avatar/lastMessageDate/tags/shopUserId).
 */
async function fetchUnreadConversations(base: Filter<ConversationDoc>) {
  const coll = await getConversationsCollection();
  const filter: Filter<ConversationDoc> = {
    $and: [
      base,
      { "etsy.has_replied": false } as Filter<ConversationDoc>,
      { tags: { $nin: HANDLED_TAGS } } as Filter<ConversationDoc>,
    ],
  } as Filter<ConversationDoc>;

  const docs = (await coll
    .find(filter, { projection: UNREAD_PROJECTION })
    .sort({ lastMessageDate: 1, _id: 1 }) // cũ nhất lên đầu (để mở/ xử lý trước)
    .limit(UNREAD_FETCH_LIMIT)
    .toArray()) as WithId<ConversationDoc>[];

  return docs.map(mapConversation);
}

function toUnreadItem(
  c: {
    conversationId: number;
    name: string;
    avatar: string;
    lastMessageDate: number;
  },
  shop?: string,
): UnreadConvItem {
  return {
    conversationId: c.conversationId,
    name: c.name,
    avatar: c.avatar,
    lastMessageDate: c.lastMessageDate,
    ...(shop ? { shop } : {}),
  };
}

/** Đếm total + unread theo shop (group user_data.user_id). */
async function getShopCounts(base: Filter<ConversationDoc>) {
  const coll = await getConversationsCollection();
  return coll
    .aggregate<{ _id: number | null; shopName: string | null; total: number; unread: number }>([
      { $match: base },
      {
        $group: {
          _id: "$user_data.user_id",
          shopName: { $first: "$user_data.shop_name" },
          total: { $sum: 1 },
          unread: { $sum: { $cond: [UNREAD_EXPR, 1, 0] } },
        },
      },
      { $sort: { total: -1 } },
    ])
    .toArray();
}

/** shopId cho nhóm hội thoại không quy được về shop nào (mapConversation trả 0 khi thiếu). */
const UNKNOWN_SHOP_ID = 0;

function isValidShopId(v: unknown): v is number {
  return typeof v === "number" && v > 0;
}

/** Message Overview — tổng + breakdown theo shop + danh sách unread mỗi shop. */
export async function getMessageOverview(opts: AnalyticsOpts): Promise<MessageOverviewResponse> {
  opts = await withInactiveExcluded(opts);
  const base = buildBaseMatch(opts);

  const [counts, unreadConvs, shops] = await Promise.all([
    getShopCounts(base),
    fetchUnreadConversations(base),
    getShops().catch(() => []),
  ]);

  // Bucket unread conversations theo shop.
  const unreadByShop = new Map<number, UnreadConvItem[]>();
  for (const c of unreadConvs) {
    const arr = unreadByShop.get(c.shopUserId) ?? [];
    if (arr.length < UNREAD_PER_BUCKET) arr.push(toUnreadItem(c));
    unreadByShop.set(c.shopUserId, arr);
  }

  // Map shop info (online + tên đẹp) từ getShops.
  const shopInfo = new Map(shops.map((s) => [s.userId, s]));

  const shopBreakdown: ShopOverviewRow[] = counts
    .filter((r) => isValidShopId(r._id))
    .map((r) => {
      const shopId = r._id as number;
      const info = shopInfo.get(shopId);
      const total = r.total;
      const unread = r.unread;
      return {
        shopId,
        shopName: info?.shopName || r.shopName || `Shop ${shopId}`,
        online: info?.online ?? false,
        total,
        unread,
        completed: Math.max(total - unread, 0),
        unreadConversations: unreadByShop.get(shopId) ?? [],
      };
    })
    .sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      return b.total - a.total;
    });

  // Hội thoại thiếu user_data.user_id (sync qua detail trước khi có trong list) gom thành
  // 1 dòng thay vì bị loại: nếu bỏ đi, totals panel này lệch với panel Tag (dùng computeTotals
  // trên toàn bộ base match) và các tin chưa trả lời trong đó không ai mở được.
  const unknownRows = counts.filter((r) => !isValidShopId(r._id));
  const unknownTotal = unknownRows.reduce((a, r) => a + r.total, 0);
  if (unknownTotal > 0) {
    const unknownUnread = unknownRows.reduce((a, r) => a + r.unread, 0);
    shopBreakdown.push({
      shopId: UNKNOWN_SHOP_ID,
      shopName: "Chưa xác định shop",
      online: false,
      total: unknownTotal,
      unread: unknownUnread,
      completed: Math.max(unknownTotal - unknownUnread, 0),
      unreadConversations: unreadByShop.get(UNKNOWN_SHOP_ID) ?? [],
    });
  }

  const totals = shopBreakdown.reduce<OverviewTotals>(
    (acc, s) => ({
      total: acc.total + s.total,
      unread: acc.unread + s.unread,
      completed: acc.completed + s.completed,
    }),
    { total: 0, unread: 0, completed: 0 },
  );

  return { totals, shopBreakdown };
}

/** Số đơn (distinct transaction_id trong receipt_history) theo từng shop. */
async function getOrderCountsByShop(base: Filter<ConversationDoc>): Promise<Map<number, number>> {
  const coll = await getConversationsCollection();
  const rows = await coll
    .aggregate<{ _id: number | null; orders: number }>([
      { $match: base },
      {
        $unwind: {
          path: "$etsy.buyer_info.receipt_history",
          preserveNullAndEmptyArrays: false,
        },
      },
      {
        $unwind: {
          path: "$etsy.buyer_info.receipt_history.transactions",
          preserveNullAndEmptyArrays: false,
        },
      },
      {
        $group: {
          _id: "$user_data.user_id",
          // Distinct transaction_id để không đếm trùng 1 đơn xuất hiện ở nhiều hội thoại.
          txs: { $addToSet: "$etsy.buyer_info.receipt_history.transactions.transaction_id" },
        },
      },
      { $project: { orders: { $size: "$txs" } } },
    ])
    .toArray();

  const map = new Map<number, number>();
  for (const r of rows) {
    if (typeof r._id === "number" && r._id > 0) map.set(r._id, r.orders);
  }
  return map;
}

/** Phân tích shop — số hội thoại + số đơn mỗi shop (cho bar chart đa chỉ số). */
export async function getShopAnalytics(opts: AnalyticsOpts): Promise<ShopAnalyticsResponse> {
  opts = await withInactiveExcluded(opts);
  const base = buildBaseMatch(opts);
  const [counts, orderMap, shops] = await Promise.all([
    getShopCounts(base),
    getOrderCountsByShop(base),
    getShops().catch(() => []),
  ]);
  const shopInfo = new Map(shops.map((s) => [s.userId, s]));

  const items: ShopMetricRow[] = counts
    .filter((r) => typeof r._id === "number" && r._id > 0)
    .map((r) => {
      const shopId = r._id as number;
      return {
        shopId,
        shopName: shopInfo.get(shopId)?.shopName || r.shopName || `Shop ${shopId}`,
        conversations: r.total,
        orders: orderMap.get(shopId) ?? 0,
      };
    })
    .sort((a, b) => b.conversations - a.conversations);

  return { items };
}

/** Agent Performance — đếm tin nhắn nhân viên gửi (sender_email != ""), lọc theo created_at. */
export async function getAgentPerformance(opts: AnalyticsOpts): Promise<AgentPerformanceResponse> {
  const coll = await getMessagesCollection();
  // Chỉ tính tin nhân viên gửi thành công — loại tin FAILED và tin bị huỷ (CANCELLED) khỏi năng suất.
  const match: Document = { sender_email: { $ne: "" }, status: { $nin: ["FAILED", "CANCELLED"] } };
  // created_at là Date — chuyển from/to (giây) sang Date.
  const range: Record<string, Date> = {};
  if (typeof opts.from === "number" && Number.isFinite(opts.from)) {
    range.$gte = new Date(opts.from * 1000);
  }
  if (typeof opts.to === "number" && Number.isFinite(opts.to)) {
    range.$lte = new Date(opts.to * 1000);
  }
  if (Object.keys(range).length > 0) match.created_at = range;
  // messages không có shop id ⇒ loại shop inactive qua conversation_id của các shop đó.
  // Không có shop inactive ⇒ [] (không query distinct), match y như cũ.
  const ex = await getInactiveShopConversationIds();
  if (ex.length) match.conversation_id = { $nin: ex };

  const rows = await coll
    .aggregate<{ _id: string; messageCount: number; conversationCount: number }>([
      { $match: match },
      {
        $group: {
          _id: "$sender_email",
          messageCount: { $sum: 1 },
          conversationIds: { $addToSet: "$conversation_id" },
        },
      },
      {
        $project: {
          messageCount: 1,
          conversationCount: { $size: "$conversationIds" },
        },
      },
      { $sort: { messageCount: -1, _id: 1 } },
    ])
    .toArray();

  return {
    items: rows.map((r) => ({
      senderEmail: r._id,
      messageCount: r.messageCount,
      conversationCount: r.conversationCount,
    })),
  };
}

/** Hiệu quả gợi ý AI theo nhân viên — group ai_suggestion_events theo createdBy. */
export async function getAiEffectiveness(opts: AnalyticsOpts): Promise<AiEffectivenessResponse> {
  const events = await getAiSuggestionEventsCollection();
  // Chỉ tính các lần CÓ gợi ý (mẫu số của tỉ lệ dùng).
  const match: Document = { hadSuggestion: true };
  const range: Record<string, Date> = {};
  if (typeof opts.from === "number" && Number.isFinite(opts.from)) {
    range.$gte = new Date(opts.from * 1000);
  }
  if (typeof opts.to === "number" && Number.isFinite(opts.to)) {
    range.$lte = new Date(opts.to * 1000);
  }
  if (Object.keys(range).length > 0) match.created_at = range;
  // events.shopId = shopUserId (= user_data.user_id) nên khớp bộ lọc shop của dashboard.
  // Gộp bộ lọc shop ($in) + shop inactive ($nin) trên cùng khoá; chỉ set khi có ít nhất 1 khoá.
  const inactive = await getInactiveShopUserIds();
  const shopCond: Record<string, number[]> = {};
  if (opts.shopIds && opts.shopIds.length > 0) shopCond.$in = opts.shopIds;
  if (inactive.length > 0) shopCond.$nin = inactive;
  if (Object.keys(shopCond).length > 0) match.shopId = shopCond;

  const rows = await events
    .aggregate<{ _id: string; withSuggestion: number; used: number }>([
      { $match: match },
      {
        $group: {
          _id: "$createdBy",
          withSuggestion: { $sum: 1 },
          used: { $sum: { $cond: [{ $in: ["$outcome", ["sent_asis", "edited"]] }, 1, 0] } },
        },
      },
      { $sort: { used: -1, _id: 1 } },
    ])
    .toArray();

  return {
    items: rows
      .filter((r) => r._id)
      .map((r) => ({
        senderEmail: r._id,
        withSuggestion: r.withSuggestion,
        used: r.used,
        usageRate: r.withSuggestion ? Math.round((r.used / r.withSuggestion) * 1000) / 10 : 0,
      })),
  };
}

/** Tags Overview — tổng + breakdown theo tag (gồm bucket "No Tag"). */
export async function getTagsOverview(opts: AnalyticsOpts): Promise<TagsOverviewResponse> {
  opts = await withInactiveExcluded(opts);
  const base = buildBaseMatch(opts);
  const coll = await getConversationsCollection();

  const [totals, unreadConvs, shops, taggedRows, untaggedRow] = await Promise.all([
    computeTotals(base),
    fetchUnreadConversations(base),
    getShops().catch(() => []),
    // Đếm total/unread theo từng tag.
    coll
      .aggregate<{ _id: string; total: number; unread: number }>([
        { $match: base },
        { $project: { tags: { $ifNull: ["$tags", []] }, isUnread: UNREAD_EXPR } },
        { $unwind: "$tags" },
        {
          $group: {
            _id: "$tags",
            total: { $sum: 1 },
            unread: { $sum: { $cond: ["$isUnread", 1, 0] } },
          },
        },
        { $sort: { total: -1, _id: 1 } },
      ])
      .toArray(),
    // Bucket "No Tag": tags rỗng/không tồn tại.
    coll
      .aggregate<{ total: number; unread: number }>([
        { $match: { $and: [base, UNTAGGED_MATCH] } },
        {
          $group: {
            _id: null,
            total: { $sum: 1 },
            unread: { $sum: { $cond: [UNREAD_EXPR, 1, 0] } },
          },
        },
      ])
      .toArray(),
  ]);

  // Map shopUserId → tên shop để gắn vào từng item (gộp theo tag nên cần biết shop nào).
  const shopNameById = new Map(shops.map((s) => [s.userId, s.shopName]));

  // Bucket unread conversations theo tag + No Tag.
  const unreadByTag = new Map<string, UnreadConvItem[]>();
  const unreadNoTag: UnreadConvItem[] = [];
  for (const c of unreadConvs) {
    const shopName =
      shopNameById.get(c.shopUserId) || (c.shopUserId ? `Shop ${c.shopUserId}` : "");
    const item = toUnreadItem(c, shopName);
    if (!c.tags || c.tags.length === 0) {
      if (unreadNoTag.length < UNREAD_PER_BUCKET) unreadNoTag.push(item);
      continue;
    }
    for (const t of c.tags) {
      const arr = unreadByTag.get(t) ?? [];
      if (arr.length < UNREAD_PER_BUCKET) arr.push(item);
      unreadByTag.set(t, arr);
    }
  }

  const tags: TagOverviewRow[] = taggedRows.map((r) => ({
    tag: r._id,
    untagged: false,
    total: r.total,
    unread: r.unread,
    completed: Math.max(r.total - r.unread, 0),
    unreadConversations: unreadByTag.get(r._id) ?? [],
  }));

  const noTagTotal = untaggedRow[0]?.total ?? 0;
  if (noTagTotal > 0) {
    const noTagUnread = untaggedRow[0]?.unread ?? 0;
    tags.unshift({
      tag: "No Tag",
      untagged: true,
      total: noTagTotal,
      unread: noTagUnread,
      completed: Math.max(noTagTotal - noTagUnread, 0),
      unreadConversations: unreadNoTag,
    });
  }

  return { totals, tags };
}

/**
 * Điều kiện phạm vi của 1 dòng — PHẢI trùng match mà phép đếm của dòng đó dùng, để số trên
 * nút "Đã xong" == total trả về:
 * - tag: getTagsOverview `$unwind: "$tags"` + group theo tag.
 * - untagged: UNTAGGED_MATCH (dùng chung với untaggedRow).
 * - shop > 0: getShopCounts group theo user_data.user_id.
 * - shop = 0: dòng "Chưa xác định shop" gộp mọi nhóm !isValidShopId (thiếu/null/0/âm/không
 *   phải số). `$gt: 0` chỉ so được với kiểu số nên `$not` bắt đúng phần còn lại.
 */
function scopeMatch(scope: CompletedScope): Filter<ConversationDoc> {
  switch (scope.kind) {
    case "tag":
      return { tags: scope.tag } as Filter<ConversationDoc>;
    case "untagged":
      return UNTAGGED_MATCH;
    case "shop":
      return (
        scope.shopId > 0
          ? { "user_data.user_id": scope.shopId }
          : { "user_data.user_id": { $not: { $gt: 0 } } }
      ) as Filter<ConversationDoc>;
  }
}

/**
 * Danh sách hội thoại đã xong trong 1 phạm vi (lazy — chỉ gọi khi người dùng bấm mở).
 * Mới nhất trước (index idx_lastMessageDate_id) để khi cắt ở COMPLETED_LIST_LIMIT thì giữ
 * tin gần nhất; `total` đếm không cắt để UI báo khi bị cắt.
 */
export async function getCompletedConversations(
  opts: AnalyticsOpts,
  scope: CompletedScope,
): Promise<CompletedConversationsResponse> {
  // Danh sách "Đã xong" phải cùng tập với số đếm (đã loại shop inactive).
  opts = await withInactiveExcluded(opts);
  const coll = await getConversationsCollection();
  const filter = {
    $and: [buildBaseMatch(opts), scopeMatch(scope), COMPLETED_MATCH],
  } as Filter<ConversationDoc>;

  const [docs, total, shops] = await Promise.all([
    coll
      .find(filter, { projection: UNREAD_PROJECTION })
      .sort({ lastMessageDate: -1, _id: -1 })
      .limit(COMPLETED_LIST_LIMIT)
      .toArray() as Promise<WithId<ConversationDoc>[]>,
    coll.countDocuments(filter),
    getShops().catch(() => []),
  ]);

  const shopNameById = new Map(shops.map((s) => [s.userId, s.shopName]));
  const items = docs.map(mapConversation).map((c) => {
    // Giống bucket unread của getTagsOverview: tên từ getShops, fallback "Shop <id>";
    // không quy được về shop (id ≤ 0) → bỏ field shop.
    const shopName =
      shopNameById.get(c.shopUserId) || (c.shopUserId > 0 ? `Shop ${c.shopUserId}` : "");
    return toUnreadItem(c, shopName);
  });

  return { items, total, truncated: total > items.length };
}
