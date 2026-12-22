import type { ObjectId } from "mongodb";
import type { ShopItem } from "@/lib/types/etsy";

/**
 * Collection `shop_settings` (DB meta_local) — cấu hình shop dùng CHUNG cả team (không theo user).
 * 1 doc / shop, khoá = shopUserId (= conversations.user_data.user_id).
 * Shop KHÔNG có doc ⇒ coi là active (mặc định). Bật lại active vẫn giữ doc (active: true) để lưu vết.
 */
export interface ShopSettingDoc {
  _id?: ObjectId;
  /** = conversations.user_data.user_id (= ShopItem.userId). Unique. */
  shopUserId: number;
  /** Tên shop lúc ghi gần nhất (để trang Cài đặt vẫn hiện tên khi shop không còn trong getShops 3 tháng). */
  shopName: string;
  /** false = inactive: loại khỏi Dashboard + Inbox. */
  active: boolean;
  /** Email người đổi gần nhất (session.user.email). */
  updated_by: string;
  created_at: Date;
  updated_at: Date;
}

/**
 * 1 dòng trên trang Cài đặt → khu "Shop".
 * = ShopItem (userId/shopName/avatar/online từ getShops) + trạng thái active.
 * Shop chỉ có trong `shop_settings` (không còn hội thoại 3 tháng gần nhất) ⇒ avatar "" , online false.
 */
export interface ShopSettingDTO extends ShopItem {
  active: boolean;
  /** Email người đổi gần nhất; null nếu chưa từng đổi (không có doc). */
  updatedBy: string | null;
  /** ISO string; null nếu chưa từng đổi. */
  updatedAt: string | null;
}

/** Response GET /api/shop-settings — ĐỦ mọi shop, GỒM CẢ shop inactive (để bật lại). */
export interface ShopSettingsListResponse {
  shops: ShopSettingDTO[];
}

/** Body PATCH /api/shop-settings/:userId. Chỉ nhận `active` (boolean); shopName do server tự tra. */
export interface ShopSettingPatchBody {
  active: boolean;
}

/** Response PATCH /api/shop-settings/:userId — dòng sau khi cập nhật. */
export interface ShopSettingPatchResponse {
  shop: ShopSettingDTO;
}

/**
 * TTL cache in-memory danh sách shop inactive (getInactiveShopUserIds) ở server.
 * Ngắn vì Vercel chạy nhiều instance: PATCH chỉ xoá cache ở instance xử lý nó, instance khác
 * còn dữ liệu cũ tối đa TTL. Client invalidate lần 2 sau TTL (useSetShopActive) để bắt kịp.
 */
export const INACTIVE_SHOPS_CACHE_TTL_MS = 5_000;
