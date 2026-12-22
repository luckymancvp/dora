import type { Collection, Db } from "mongodb";
import clientPromise from "@/lib/mongodb-client";
import type { AiSuggestionEventDoc, AutoReplyDoc, ConversationDoc, EtsyOrderDoc, MessageDoc, MessageTemplateDoc, OrderConversationDoc, OrderMessageDoc, OrderTrackingDoc, PersonalizationFileDoc, ReplyExampleDoc } from "@/lib/types/etsy";
import type { SheetConfigDoc, SheetRowDoc } from "@/lib/types/sheets";
import type { OrderStatusDoc } from "@/lib/types/order-status";
import type { TrackingJob } from "@/lib/types/tracking";
import type { TrackingImportProfileDoc } from "@/lib/types/tracking-import";
import type { CarrierRuleSetDoc } from "@/lib/types/carrier-rule";
import type { UserPreferencesDoc } from "@/lib/types/user-preferences";
import type { ShopSettingDoc } from "@/lib/types/shop-settings";
import { ensureIndexes, ensureStoresIndexes } from "@/lib/db/indexes";

// Lazy ensure index một lần cho mỗi process (cache global cho dev hot-reload).
declare global {
  // eslint-disable-next-line no-var
  var _indexesEnsured: Promise<void> | undefined;
  // eslint-disable-next-line no-var
  var _storesIndexesEnsured: Promise<void> | undefined;
}

// Tên DB: ưu tiên env MONGODB_DB, mặc định "meta_local"
// (không phụ thuộc default "test" của connection string).
const DB_NAME = process.env.MONGODB_DB || "meta_local";

// DB chứa thông tin shop (dora) — nơi có Etsy shop_id thật.
const STORES_DB_NAME = process.env.DORA_STORES_DB || "dora-master";

/** Document shop trong dora-master.stores (chỉ khai báo trường dùng tới). */
export interface StoreDoc {
  type?: string;
  name?: string;
  data?: {
    context?: {
      data?: {
        current_shop?: { shop_id?: number; shop_name?: string };
        current_user?: { user_id?: number };
      };
    };
  };
}

export async function getDb(): Promise<Db> {
  const client = await clientPromise;
  const db = client.db(DB_NAME);

  if (!global._indexesEnsured) {
    global._indexesEnsured = ensureIndexes(db).catch((err) => {
      // Reset để lần sau thử lại nếu tạo index thất bại.
      global._indexesEnsured = undefined;
      throw err;
    });
  }
  await global._indexesEnsured;

  return db;
}

export async function getConversationsCollection(): Promise<Collection<ConversationDoc>> {
  const db = await getDb();
  return db.collection<ConversationDoc>("conversations");
}

export async function getMessagesCollection(): Promise<Collection<MessageDoc>> {
  const db = await getDb();
  return db.collection<MessageDoc>("messages");
}

export async function getAutoRepliesCollection(): Promise<Collection<AutoReplyDoc>> {
  const db = await getDb();
  return db.collection<AutoReplyDoc>("auto_reply_messages");
}

export async function getSheetConfigsCollection(): Promise<Collection<SheetConfigDoc>> {
  const db = await getDb();
  return db.collection<SheetConfigDoc>("sheet_configs");
}

export async function getSheetRowsCollection(): Promise<Collection<SheetRowDoc>> {
  const db = await getDb();
  return db.collection<SheetRowDoc>("sheet_rows");
}

export async function getOrderStatusesCollection(): Promise<Collection<OrderStatusDoc>> {
  const db = await getDb();
  return db.collection<OrderStatusDoc>("order_statuses");
}

export async function getMessageTemplatesCollection(): Promise<Collection<MessageTemplateDoc>> {
  const db = await getDb();
  return db.collection<MessageTemplateDoc>("message_templates");
}

export async function getPersonalizationFilesCollection(): Promise<Collection<PersonalizationFileDoc>> {
  const db = await getDb();
  return db.collection<PersonalizationFileDoc>("personalization_files");
}

/** Collection `reply_examples` — kho ví dụ trả lời thật cho few-shot động (GĐ2). */
export async function getReplyExamplesCollection(): Promise<Collection<ReplyExampleDoc>> {
  const db = await getDb();
  return db.collection<ReplyExampleDoc>("reply_examples");
}

/** Collection `ai_suggestion_events` — event đo lường acceptance rate (GĐ3). */
export async function getAiSuggestionEventsCollection(): Promise<Collection<AiSuggestionEventDoc>> {
  const db = await getDb();
  return db.collection<AiSuggestionEventDoc>("ai_suggestion_events");
}

/** Collection `order_messages` — trạng thái từng lần nhắn khách theo đơn (trang Orders). */
export async function getOrderMessagesCollection(): Promise<Collection<OrderMessageDoc>> {
  const db = await getDb();
  return db.collection<OrderMessageDoc>("order_messages");
}

export async function getTrackingJobsCollection(): Promise<Collection<TrackingJob>> {
  const db = await getDb();
  return db.collection<TrackingJob>("tracking_jobs");
}

/**
 * Collection `tracking_import_profiles` — cấu hình map cột CSV/XLSX theo nguồn file
 * (vd Printbell: order id cột A, tracking cột B, carrier cột C).
 */
export async function getTrackingImportProfilesCollection(): Promise<
  Collection<TrackingImportProfileDoc>
> {
  const db = await getDb();
  return db.collection<TrackingImportProfileDoc>("tracking_import_profiles");
}

/**
 * Collection `carrier_rules` — bộ quy tắc suy carrier từ số tracking (thay công thức
 * IFS/REGEXMATCH trên Sheet). Chỉ 1 document key="default", đọc/ghi nguyên khối vì
 * THỨ TỰ quy tắc là ngữ nghĩa (khớp đầu tiên thắng).
 */
export async function getCarrierRulesCollection(): Promise<Collection<CarrierRuleSetDoc>> {
  const db = await getDb();
  return db.collection<CarrierRuleSetDoc>("carrier_rules");
}

/** Collection `user_preferences` — tuỳ chọn riêng từng người dùng (1 doc / email), vd tag ghim. */
export async function getUserPreferencesCollection(): Promise<Collection<UserPreferencesDoc>> {
  const db = await getDb();
  return db.collection<UserPreferencesDoc>("user_preferences");
}

/**
 * Collection `shop_settings` (meta_local) — cấu hình shop CHUNG cả team, 1 doc / shop (unique shopUserId).
 * Shop không có doc ⇒ active (mặc định), nên không cần seed.
 */
export async function getShopSettingsCollection(): Promise<Collection<ShopSettingDoc>> {
  const db = await getDb();
  return db.collection<ShopSettingDoc>("shop_settings");
}

/** Collection shop của dora (DB khác: dora-master). Dùng để lấy Etsy shop_id thật. */
/**
 * DB stores (dora-master). Ensure index riêng — collection ở đây do extension /
 * dora-backend ghi nên ensureIndexes(getDb()) không chạm tới được.
 */
async function getStoresDb(): Promise<Db> {
  const client = await clientPromise;
  const db = client.db(STORES_DB_NAME);

  if (!global._storesIndexesEnsured) {
    global._storesIndexesEnsured = ensureStoresIndexes(db).catch((err) => {
      // Reset để lần sau thử lại nếu tạo index thất bại.
      global._storesIndexesEnsured = undefined;
      throw err;
    });
  }
  await global._storesIndexesEnsured;

  return db;
}

export async function getStoresCollection(): Promise<Collection<StoreDoc>> {
  const client = await clientPromise;
  return client.db(STORES_DB_NAME).collection<StoreDoc>("stores");
}

/**
 * Collection đơn hàng Etsy (DB dora-master, ghi bởi extension → dora-backend).
 * Bỏ qua getDb() (meta_local) vì collection nằm ở DB khác.
 */
export async function getEtsyOrdersCollection(): Promise<Collection<EtsyOrderDoc>> {
  const db = await getStoresDb();
  return db.collection<EtsyOrderDoc>("etsy_orders");
}

/**
 * Collection tracking thật theo đơn (DB dora-master, cạnh etsy_orders).
 * Ghi bởi extension qua /v1/extension/orders/tracking-sync; trang Orders đọc để
 * hiện số tracking (payload list order của Etsy không nhúng số tracking).
 */
export async function getOrderTrackingCollection(): Promise<Collection<OrderTrackingDoc>> {
  const db = await getStoresDb();
  return db.collection<OrderTrackingDoc>("order_tracking");
}

/**
 * Collection hội thoại theo ĐƠN (DB dora-master, cạnh etsy_orders).
 * Nguồn: extension GET mission-control/orders/convos/{orderId} → /v1/extension/order-conversations/sync.
 * Cần riêng vì thread khách guest / khách chưa trả lời không xuất hiện trong inbox
 * nên không bao giờ vào `conversations`.
 */
export async function getOrderConversationsCollection(): Promise<Collection<OrderConversationDoc>> {
  const client = await clientPromise;
  return client.db(STORES_DB_NAME).collection<OrderConversationDoc>("order_conversations");
}
