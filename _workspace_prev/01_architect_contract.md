# 01 — Hợp đồng: Shop inactive (ẩn shop khỏi Dashboard + Inbox)

Ngày: 2026-12-21 · Trang: `app/settings/page.tsx` (bật/tắt), `app/page.tsx` (Dashboard), Inbox (`components/messenger/ConversationList.tsx` + `app/board/page.tsx`).
DB: **`meta_local`** (collection mới `shop_settings` + đọc `conversations`/`messages`/`ai_suggestion_events`). Không chạm `dora-master`.
Type contract: **`lib/types/shop-settings.ts` (ĐÃ VIẾT, `tsc --noEmit` sạch)**.

## 0. Quyết định chốt

| # | Quyết định |
|---|---|
| D1 | Định danh shop = `shopUserId` = `conversations.user_data.user_id` (= `ShopItem.userId`). Không dùng Etsy shop_id. |
| D2 | Collection `shop_settings` (meta_local), 1 doc/shop, unique `shopUserId`. **Không có doc ⇒ active** (mặc định). Bật lại active KHÔNG xoá doc, chỉ `$set active:true` (giữ vết `updated_by`). Không cần migration/seed. |
| D3 | Áp dụng CHUNG cả team. Quyền: repo KHÔNG có cơ chế admin/role (route settings hiện có — `app/api/order-statuses/*` — chỉ `requireEmail()`), nên **mọi user đăng nhập đều sửa được**, theo đúng convention đó. |
| D4 | Lọc ở **tầng query server** bằng `{"user_data.user_id": {$nin: inactiveIds}}` (chỉ thêm khi `inactiveIds.length > 0`). `$nin` vẫn khớp doc THIẾU `user_data.user_id` ⇒ dòng "Chưa xác định shop" (UNKNOWN_SHOP_ID=0) và bucket unknown giữ nguyên hành vi cũ. Không lọc ở client. |
| D5 | Helper server `getInactiveShopUserIds(): Promise<number[]>` — cache in-memory module-level, TTL `INACTIVE_SHOPS_CACHE_TTL_MS` (30s), gộp in-flight promise; `invalidateShopSettingsCache()` gọi trong PATCH. **Fail-open**: lỗi DB ⇒ `console.warn` + trả bản cache cũ nếu có, không thì `[]` (giống `getShops().catch(() => [])` trong analytics — dashboard không được chết vì bảng setting). Multi-instance: mỗi instance tự hết hạn sau ≤30s — chấp nhận. |
| D6 | Năng suất nhân viên (`messages` không có shop id): loại theo `conversation_id $nin` danh sách `etsy.conversation_id` của shop inactive — helper `getInactiveShopConversationIds()` (cùng cache/TTL/invalidate với D5; `[]` ngay khi không có shop inactive, không query). Không thêm index mới. |
| D7 | Hiệu quả AI (`ai_suggestion_events.shopId` = user_data.user_id): `shopId $nin inactiveIds`. User nói "mọi số liệu trên dashboard" ⇒ gồm panel này. |
| D8 | `GET /api/shops` (không param) **giữ nguyên** — vẫn dùng bởi Orders, Tracking, cron fetch-orders, map tên shop trong ConversationList/ConversationView (ngoài phạm vi; map tên thừa 1 shop vô hại). Thêm query `?activeOnly=1` chỉ cho bộ lọc Shop của Inbox. `getShops()` KHÔNG đổi. |
| D9 | Inbox = `getConversations` (danh sách + `total`, dùng bởi Inbox sidebar **và** `/board` — board phải khớp số Dashboard nên cũng bị lọc, đúng ý) + `getTagStats` (số đếm trong TagFilter). Repo không có endpoint "unread count" riêng; số chưa trả lời của Inbox = `total` của `getConversations(notReplied)` ⇒ đã phủ. KHÔNG lọc: detail/messages của 1 hội thoại mở trực tiếp (tab đã mở, mở từ trang Orders), auto-reply, orders, cron, extension sync. |
| D10 | `lib/services/analytics.ts` có diff CHƯA COMMIT của user (bỏ `UNREAD_PER_BUCKET`, dòng ~28-32, 208, 466, 471). Backend chỉ được **Edit cục bộ, thêm dòng**; KHÔNG Write đè file, KHÔNG khôi phục `UNREAD_PER_BUCKET`. |

## 1. Type contract — `lib/types/shop-settings.ts`

| Type | Shape | Tầng dùng |
|---|---|---|
| `ShopSettingDoc` | `{ _id?: ObjectId; shopUserId: number; shopName: string; active: boolean; updated_by: string; created_at: Date; updated_at: Date }` | collections + service |
| `ShopSettingDTO` | `ShopItem & { active: boolean; updatedBy: string \| null; updatedAt: string \| null /*ISO*/ }` — `ShopItem` = `{ userId; shopName; avatar; online }` từ `lib/types/etsy.ts` | service → route → hook → component |
| `ShopSettingsListResponse` | `{ shops: ShopSettingDTO[] }` | GET |
| `ShopSettingPatchBody` | `{ active: boolean }` | PATCH body |
| `ShopSettingPatchResponse` | `{ shop: ShopSettingDTO }` | PATCH response |
| `INACTIVE_SHOPS_CACHE_TTL_MS` | `30_000` | service cache |

Không đổi type cũ nào. `AnalyticsOpts` (nội bộ `lib/services/analytics.ts`) thêm field tuỳ chọn `excludeShopIds?: number[]` — chỉ service tự điền, route KHÔNG đọc từ query.

## 2. Endpoints

### 2.1 `GET /api/shop-settings` (mới — `app/api/shop-settings/route.ts`)
- Auth: `requireEmail()` → 401 `{error:"unauthenticated"}`.
- Response 200: `ShopSettingsListResponse`. Lỗi: `errorResponse(err, "GET /api/shop-settings")`.
- Ngữ nghĩa: **hợp** của `getShops()` (shop có hội thoại 3 tháng) và MỌI doc `shop_settings` (kể cả shop đã hết hội thoại 3 tháng — vẫn phải hiện để bật lại).
  - Shop trong getShops: `{...ShopItem, active: doc?.active ?? true, updatedBy: doc?.updated_by ?? null, updatedAt: doc?.updated_at?.toISOString() ?? null}`.
  - Doc không có trong getShops: `{userId: doc.shopUserId, shopName: doc.shopName, avatar: "", online: false, active: doc.active, updatedBy, updatedAt}`.
  - Sort cuối: online trước, rồi `shopName.localeCompare` (y như getShops). FE render nguyên thứ tự.

### 2.2 `PATCH /api/shop-settings/:userId` (mới — `app/api/shop-settings/[userId]/route.ts`)
- Auth: `requireEmail()` → 401.
- Path `userId`: chỉ chấp nhận `/^\d+$/`, `Number.isSafeInteger`, `> 0`; sai → 400 `{error:"userId không hợp lệ"}`.
- Body `ShopSettingPatchBody`: `typeof body.active !== "boolean"` → 400 `{error:"active phải là boolean"}`. JSON hỏng → 400.
- Ghi: `updateOne({shopUserId}, {$set:{active, updated_by: email, updated_at: now, ...(shopName ? {shopName} : {})}, $setOnInsert:{shopUserId, created_at: now, ...(shopName ? {} : {shopName: ""})}}, {upsert:true})`. (Lưu ý không để cùng field ở cả `$set` và `$setOnInsert`.)
  - `shopName` server tự tra: getShops item → `resolveShopNameByUserId(userId)` → giữ tên cũ trong doc.
- Sau ghi: `invalidateShopSettingsCache()`.
- Response 200: `ShopSettingPatchResponse` — `shop` dựng như 1 dòng của GET (avatar/online lấy từ `getShops().catch(() => [])`, không có thì `""`/`false`).
- Idempotent: PATCH cùng giá trị 2 lần → 200 như nhau.

### 2.3 `GET /api/shops?activeOnly=1` (sửa nhẹ — `app/api/shops/route.ts`)
- Không param / param khác `"1"` ⇒ hành vi cũ y nguyên `{ shops: ShopItem[] }`.
- `activeOnly=1` ⇒ cùng shape `{ shops: ShopItem[] }`, đã bỏ các `userId ∈ getInactiveShopUserIds()`.

### 2.4 Endpoint có sẵn — chỉ đổi kết quả (không đổi shape/param)
`/api/analytics/overview`, `/api/analytics/tags-overview`, `/api/analytics/agent-performance`, `/api/analytics/shops`, `/api/analytics/ai-effectiveness`, `/api/analytics/completed-conversations`, `/api/conversations`, `/api/conversations/tag-stats`. Route KHÔNG sửa — lọc nằm trong service.

## 3. Task backend (`backend-engineer`)

### B1. Collection + index
- `lib/db/collections.ts`: thêm `getShopSettingsCollection(): Promise<Collection<ShopSettingDoc>>` → `getDb()` + `"shop_settings"` (đặt cạnh `getUserPreferencesCollection`, ~dòng 141-145). Import type từ `@/lib/types/shop-settings`.
- `lib/db/indexes.ts`: thêm `SHOP_SETTING_INDEXES = [{ keys: { shopUserId: 1 }, options: { name: "uq_shop_user_id", unique: true } }]` và `await createIndexes(db, "shop_settings", SHOP_SETTING_INDEXES);` cuối `ensureIndexes` (sau dòng 239). Không thêm index nào khác.

### B2. Service mới `lib/services/shop-settings.ts`
- `getInactiveShopUserIds(): Promise<number[]>` — `find({active:false}, {projection:{shopUserId:1}})`, chỉ giữ số > 0; cache theo D5.
- `getInactiveShopConversationIds(): Promise<number[]>` — D6: inactive rỗng ⇒ `[]`; ngược lại `conversations.distinct("etsy.conversation_id", {"user_data.user_id": {$in: inactive}})` lọc số hữu hạn; cache TTL như trên (invalidate chung).
- `invalidateShopSettingsCache(): void` — xoá cả 2 cache.
- `listShopSettings(): Promise<ShopSettingDTO[]>` — §2.1.
- `setShopActive(userId: number, active: boolean, email: string): Promise<ShopSettingDTO>` — §2.2 (gồm invalidate).
- Dùng `getShops`, `resolveShopNameByUserId` từ `lib/services/shop-read.ts` (KHÔNG sửa shop-read.ts).

### B3. Route
- `app/api/shop-settings/route.ts` (GET) và `app/api/shop-settings/[userId]/route.ts` (PATCH) — khuôn `app/api/order-statuses/route.ts` + `[id]/route.ts` (`requireEmail`, `errorResponse`, `ctx.params` là Promise).
- `app/api/shops/route.ts` dòng 5-7: `GET(req: NextRequest)`, nếu `req.nextUrl.searchParams.get("activeOnly") === "1"` thì filter bằng `getInactiveShopUserIds()`.

### B4. Điểm lọc analytics — `lib/services/analytics.ts` (CHỈ Edit thêm, xem D10)
| # | Vị trí (dòng hiện tại) | Thay đổi |
|---|---|---|
| A0 | `AnalyticsOpts` 47-51 | thêm `excludeShopIds?: number[];` |
| A1 | helper mới (sau `buildBaseMatch`) | `async function withInactiveExcluded(opts: AnalyticsOpts): Promise<AnalyticsOpts>` → `{...opts, excludeShopIds: await getInactiveShopUserIds()}` |
| A2 | `buildBaseMatch` 62-70 | dựng `cond: Record<string, unknown> = {}`; `shopIds` có ⇒ `cond.$in = shopIds`; `excludeShopIds` có ⇒ `cond.$nin = excludeShopIds`; `Object.keys(cond).length` ⇒ `m["user_data.user_id"] = cond`. Ảnh hưởng mọi nơi gọi base: `computeTotals`, `fetchUnreadConversations`, `getShopCounts`, `getOrderCountsByShop`, aggregate tag 425-452, `getCompletedConversations` 536. |
| A3 | `getMessageOverview` 195-196 | đầu hàm `opts = await withInactiveExcluded(opts)` trước `buildBaseMatch`. (Tổng quan tin nhắn.) |
| A4 | `getShopAnalytics` 304-305 | như A3. (Phân tích shop: hội thoại + số đơn.) |
| A5 | `getTagsOverview` 416-417 | như A3. (Tổng quan theo tag — totals + từng tag + No Tag + danh sách unread.) |
| A6 | `getCompletedConversations` 530-536 | như A3 (danh sách "Đã xong" phải cùng tập với số đếm). |
| A7 | `getAgentPerformance` 330-342 | sau khi dựng `match`: `const ex = await getInactiveShopConversationIds(); if (ex.length) match.conversation_id = { $nin: ex };` (Năng suất nhân viên.) |
| A8 | `getAiEffectiveness` 374-387 | thay gán `match.shopId` ở 387 bằng gộp `{ $in?: shopIds, $nin?: inactive }` (inactive = `getInactiveShopUserIds()`); chỉ set khi có ít nhất 1 khoá. |

Không đổi: `getShops()` dùng để map tên (201, 309, 423, 546), `scopeMatch`, `COMPLETED_MATCH`, `UNTAGGED_MATCH`, `UNREAD_EXPR`.

### B5. Điểm lọc Inbox
| # | File:dòng | Thay đổi |
|---|---|---|
| I1 | `lib/services/conversation-read.ts` 186-189 (`getConversations`, khối "Lọc theo shop") | thêm sau khối đó: `const inactive = await getInactiveShopUserIds(); if (inactive.length) clauses.push({ "user_data.user_id": { $nin: inactive } });` — clause nằm trong `clauses` nên áp cho cả `filter` lẫn `filterNoCursor` (`total`). Phủ Inbox sidebar + `/board` + search. |
| I2 | `lib/services/tag.ts` 47-52 (`getTagStats`) | gộp vào `match["user_data.user_id"]`: `{ $in?: shopIds, $nin?: inactive }`, chỉ set khi có khoá. (Số đếm TagFilter.) |
| I3 | `app/api/shops/route.ts` | §2.3 (`activeOnly=1`). |

Kiểm: `npx tsc --noEmit` sạch; `git diff lib/services/analytics.ts` chỉ có thêm dòng so với bản working-tree hiện tại (diff cũ của user còn nguyên).

## 4. Task frontend (`frontend-engineer`)

### F1. Hook mới `lib/hooks/useShopSettings.ts`
- `useShopSettings()`: `useQuery({ queryKey: ["shop-settings"], queryFn: () => jsonFetch<ShopSettingsListResponse>("/api/shop-settings").then(d => d.shops) })` — `jsonFetch` từ `lib/hooks/useSheets.ts`. KHÔNG `refetchInterval` (không cần poll; online chỉ là thông tin phụ).
- `useSetShopActive()`: `useMutation({ mutationFn: ({ userId, active }: { userId: number } & ShopSettingPatchBody) => jsonFetch<ShopSettingPatchResponse>(\`/api/shop-settings/${userId}\`, { method: "PATCH", headers: {"Content-Type":"application/json"}, body: JSON.stringify({ active }) }) })`.
- `onSuccess` invalidate (prefix): `["shop-settings"]`, `["analytics"]` (phủ overview/shops/agents/ai-effectiveness/tags/completed), `["conversations"]`, `["tag-stats"]`, `["shops"]` (phủ cả `["shops","active"]`).
- Không merge `response.shop` vào cache (tránh lệch sort) — chỉ invalidate. Có thể dùng `response.shop` để toast.

### F2. Hook bộ lọc shop chỉ-active — `lib/hooks/useShops.ts`
- Thêm `useActiveShops()`: key `["shops", "active"]`, fetch `/api/shops?activeOnly=1`, cast `{ shops: ShopItem[] }`, cùng `refetchInterval: 15_000, staleTime: 10_000` như `useShops`. KHÔNG sửa `useShops()`.
- `components/messenger/ShopFilter.tsx` dòng 17: `useShops()` → `useActiveShops()`. Không đổi `ConversationList.tsx`/`ConversationView.tsx` (vẫn `useShops()` để map tên), không đổi orders/tracking.

### F3. Component `components/settings/ShopSettingsManager.tsx` + mount
- `"use client"`. Khu tiêu đề "Shop" + mô tả ngắn: "Shop tắt (Inactive) sẽ không tính vào Dashboard và bị ẩn khỏi Inbox. Áp dụng cho cả team."
- Mỗi dòng: avatar (`Avatar` + `initials`, khuôn `ShopFilter`), chấm online, `shopName || \`#${userId}\``, nhãn Active/Inactive, công tắc (repo chưa có `components/ui/switch` → tự làm `<button role="switch" aria-checked={active}>` bằng Tailwind; KHÔNG thêm dependency).
- Đọc field: `userId`, `shopName`, `avatar`, `online`, `active` (tuỳ chọn hiển thị `updatedBy`/`updatedAt` dạng tooltip). Dòng inactive làm mờ nhẹ.
- Disable công tắc của dòng đang mutate (`mutation.variables?.userId === userId && isPending`). Lỗi → hiện message (ApiError.message). Loading/empty state như `OrderStatusManager`.
- Mount: `app/settings/page.tsx` — thêm `<ShopSettingsManager />` sau `<OrderStatusManager />` (dòng 17). Không đổi phần khác của trang.

## 5. Bảng seam API ↔ UI (cho `qa-integration`)

| Luồng | Service trả | Route / param | Hook cast + key | Component đọc |
|---|---|---|---|---|
| Danh sách shop Cài đặt | `listShopSettings(): ShopSettingDTO[]` | `GET /api/shop-settings` → `{shops}` | `jsonFetch<ShopSettingsListResponse>` → `d.shops`; key `["shop-settings"]` | `ShopSettingsManager`: `userId, shopName, avatar, online, active, updatedBy?, updatedAt?` |
| Bật/tắt | `setShopActive(userId, active, email): ShopSettingDTO` | `PATCH /api/shop-settings/:userId` body `{active:boolean}` → `{shop}`; 400/401 `{error}` | `jsonFetch<ShopSettingPatchResponse>`; onSuccess invalidate 5 prefix (F1) | công tắc gửi `{active: !row.active}` |
| Bộ lọc shop Inbox | `getShops()` minus `getInactiveShopUserIds()` | `GET /api/shops?activeOnly=1` → `{shops: ShopItem[]}` | `useActiveShops` key `["shops","active"]` | `ShopFilter`: `userId, shopName, avatar, online` |
| Danh sách Inbox/Board | `getConversations` + clause `$nin` | `GET /api/conversations` (param không đổi) | `useConversations` key `["conversations", filters]` | `ConversationList`, `/board` — `items`, `pages[0].total` |
| Đếm tag Inbox | `getTagStats` + `$nin` | `GET /api/conversations/tag-stats?shopIds=` | `useTagStats` key `["tag-stats", shopIds]` | `TagFilter` |
| Dashboard 5 panel + "Đã xong" | `getMessageOverview / getTagsOverview / getAgentPerformance / getShopAnalytics / getAiEffectiveness / getCompletedConversations` | `/api/analytics/*` (param không đổi) | key `["analytics", …]` | `MessageOverview, TagsOverview, AgentPerformance, ShopAnalytics, AiEffectiveness` |

### Điểm QA phải kiểm
1. Tắt 1 shop X → trong ≤ 1 lần refetch (client invalidate + server cache đã bị xoá trong PATCH): X biến mất khỏi `shopBreakdown`, `ShopAnalytics.items`, ShopFilter; `MessageOverview.totals` == `TagsOverview.totals` (cả 2 cùng base đã `$nin`).
2. Số `/board` (notReplied, cùng from/to) == `MessageOverview.totals.unread` sau khi tắt X (cả 2 đều loại X).
3. Dòng "Chưa xác định shop" (shopId 0) KHÔNG biến mất do `$nin` (doc thiếu `user_data.user_id` vẫn khớp).
4. Trang Cài đặt vẫn hiện X với `active:false`; shop inactive không còn hội thoại 3 tháng vẫn hiện (từ doc). Bật lại → số quay về.
5. `GET /api/shops` (không param) vẫn trả X (Orders/Tracking/cron không đổi).
6. `buildBaseMatch` với `shopIds` + `excludeShopIds` cùng lúc ra `{ $in, $nin }` trên CÙNG khoá (không ghi đè nhau). Tương tự `getTagStats`, `getAiEffectiveness`.
7. `getAgentPerformance`: không shop inactive ⇒ không query `distinct` thừa, `match` y như cũ.
8. PATCH: `userId` "abc"/"0"/"-1"/"1e3" → 400; `active:"false"` (string) → 400; chưa login → 401.
9. Diff `lib/services/analytics.ts` của user (bỏ `UNREAD_PER_BUCKET`) còn nguyên.
10. Hook cast đúng tên type (`ShopSettingsListResponse`, `ShopSettingPatchResponse`); FE không đọc field ngoài `ShopSettingDTO`.
