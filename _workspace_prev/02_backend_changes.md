# 02 — Backend: Shop inactive

Contract: `_workspace/01_architect_contract.md` + `lib/types/shop-settings.ts` (KHÔNG đổi type). DB: `meta_local`.

## File thay đổi

| File | Thay đổi |
|---|---|
| `lib/db/collections.ts` | + `getShopSettingsCollection(): Promise<Collection<ShopSettingDoc>>` → `getDb()` + `"shop_settings"` (sau `getUserPreferencesCollection`). |
| `lib/db/indexes.ts` | + `SHOP_SETTING_INDEXES` (`{shopUserId:1}`, `uq_shop_user_id`, unique) + `createIndexes(db, "shop_settings", …)` cuối `ensureIndexes`. Index tạo lazy lúc `getDb()` lần đầu của process — KHÔNG chạy tay trên DB. |
| `lib/services/shop-settings.ts` (mới) | `getInactiveShopUserIds`, `getInactiveShopConversationIds`, `invalidateShopSettingsCache`, `listShopSettings`, `setShopActive`. |
| `app/api/shop-settings/route.ts` (mới) | `GET`. |
| `app/api/shop-settings/[userId]/route.ts` (mới) | `PATCH`. |
| `app/api/shops/route.ts` | `GET(req)`; `?activeOnly=1` lọc shop inactive. |
| `lib/services/analytics.ts` | A0–A8 (chỉ Edit cục bộ; diff `UNREAD_PER_BUCKET` của user còn nguyên). |
| `lib/services/conversation-read.ts` | I1. |
| `lib/services/tag.ts` | I2. |

## Service `lib/services/shop-settings.ts`

- `getInactiveShopUserIds(): Promise<number[]>` — `shop_settings.find({active:false}, {projection:{shopUserId:1}})`, giữ safe-int > 0, dedupe. Cache module-level TTL `INACTIVE_SHOPS_CACHE_TTL_MS` (30s) + gộp in-flight. Fail-open: lỗi ⇒ `console.warn`, trả cache cũ hoặc `[]`.
- `getInactiveShopConversationIds(): Promise<number[]>` — inactive rỗng ⇒ `[]` (không query). Ngược lại `conversations.distinct("etsy.conversation_id", {"user_data.user_id": {$in: inactive}})`, giữ số hữu hạn. Cache TTL như trên, khoá theo danh sách inactive đã sort (danh sách đổi ⇒ tính lại). Fail-open.
- `invalidateShopSettingsCache(): void` — xoá cả 2 cache + in-flight; tăng `cacheGeneration` để promise đang bay (khởi tạo trước invalidate) không ghi đè cache bằng dữ liệu cũ.
- `listShopSettings(): Promise<ShopSettingDTO[]>` — `Promise.all([getShops(), shop_settings.find({}, projection shopUserId/shopName/active/updated_by/updated_at)])`; hợp theo userId (shop trong getShops trước, rồi doc còn lại với avatar `""`, online `false`, tên từ doc). Sort online trước rồi `shopName.localeCompare`. `getShops()` lỗi ⇒ throw (route trả 500) — không trả list thiếu.
- `setShopActive(userId, active, email): Promise<ShopSettingDTO>` — guard userId/active (400 qua `.status`). `shopName` = item getShops (`getShops().catch(() => [])`) → `resolveShopNameByUserId` → không có thì giữ tên cũ. `findOneAndUpdate({shopUserId}, {$set:{active, updated_by, updated_at, shopName?}, $setOnInsert:{shopUserId, created_at, shopName:""?}}, {upsert, returnDocument:"after"})`; dính E11000 (2 upsert đồng thời) ⇒ thử lại 1 lần. Sau ghi `invalidateShopSettingsCache()`. DTO dựng như 1 dòng GET.

## Endpoint thực tế

| Endpoint | Auth | Request | Response 200 | Lỗi |
|---|---|---|---|---|
| `GET /api/shop-settings` | `requireEmail` | — | `ShopSettingsListResponse` `{ shops: ShopSettingDTO[] }` | 401 `{error:"unauthenticated"}`; 500 `{error}` |
| `PATCH /api/shop-settings/:userId` | `requireEmail` | body `{ active: boolean }` | `ShopSettingPatchResponse` `{ shop: ShopSettingDTO }` | 401; 400 `{error:"userId không hợp lệ"}` (không khớp `/^\d+$/`, không safe-int, ≤0); 400 `{error:"Body JSON không hợp lệ"}`; 400 `{error:"active phải là boolean"}`; 500 |
| `GET /api/shops` | (như cũ, không auth) | — | `{ shops: ShopItem[] }` y nguyên | 500 |
| `GET /api/shops?activeOnly=1` | (như cũ) | — | `{ shops: ShopItem[] }` bỏ `userId ∈ getInactiveShopUserIds()` | 500 |

## Điểm lọc

| # | Hàm | Query thực tế |
|---|---|---|
| A0 | `AnalyticsOpts` | + `excludeShopIds?: number[]` |
| A1 | `withInactiveExcluded(opts)` | `{...opts, excludeShopIds: await getInactiveShopUserIds()}` |
| A2 | `buildBaseMatch` | `user_data.user_id: { $in?: shopIds, $nin?: excludeShopIds }` — chỉ set khi có khoá |
| A3/A4/A5/A6 | `getMessageOverview` / `getShopAnalytics` / `getTagsOverview` / `getCompletedConversations` | đầu hàm `opts = await withInactiveExcluded(opts)` |
| A7 | `getAgentPerformance` | `ex = getInactiveShopConversationIds(); if (ex.length) match.conversation_id = {$nin: ex}` |
| A8 | `getAiEffectiveness` | `match.shopId = { $in?: shopIds, $nin?: inactive }` — chỉ set khi có khoá |
| I1 | `getConversations` | sau khối lọc shop: `clauses.push({"user_data.user_id": {$nin: inactive}})` nếu có (áp cả `filter` + `filterNoCursor`) |
| I2 | `getTagStats` | `match["user_data.user_id"] = { $in?: shopIds, $nin?: inactive }` — chỉ set khi có khoá |

## Lệch contract

- Không lệch shape. Khác nhỏ về cách hiện thực: PATCH dùng `findOneAndUpdate` (upsert, `returnDocument:"after"`) thay cho `updateOne` + đọc lại — cùng update document, bớt 1 round-trip. Thông báo JSON hỏng: `"Body JSON không hợp lệ"` (contract không chốt chữ).

## Kiểm tra

`npx tsc --noEmit -p .` — sạch (0 lỗi). Repo không có `eslint.config.*` nên không chạy lint được.
