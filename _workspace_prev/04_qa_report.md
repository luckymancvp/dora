# 04 — QA tích hợp: Shop inactive

Ngày: 2026-12-21 · Phạm vi: contract `_workspace/01_architect_contract.md` §5 + `02_backend_changes.md` + `03_frontend_changes.md`.
Kết luận: **KHÔNG có finding chặn merge.** Không sửa code. 6 finding không chặn (1 nên sửa, còn lại lưu ý) + danh sách đọc conversations ngoài phạm vi.

## Kiểm chứng bằng thực thi

| Lệnh | Kết quả |
|---|---|
| `npx tsc --noEmit -p .` | EXIT 0 |
| `npx tsc --noEmit -p . --incremental false` (chạy lại không cache) | EXIT 0 |
| `npm run build` (Next 16.2.6 Turbopack, ~1 phút) | EXIT 0; có route `/api/shop-settings`, `/api/shop-settings/[userId]`, `/api/shops`. Lưu ý `next.config.mjs` có `ignoreBuildErrors: true` nên build không kiểm type — tsc ở trên mới là bước kiểm type. |
| Probe Mongo CHỈ ĐỌC (`.env.local`, meta_local) | `user_data.user_id`: int 1990 / double 14 / missing 3 (không có string ⇒ `$nin` số khớp đúng). `count($nin [X]) + count(X) == total` (703+1304=2007). 3 doc thiếu `user_id` đều nằm trong `$nin` ⇒ dòng "Chưa xác định shop" giữ nguyên. `{$in:[X],$nin:[X]}` = 0 (shop chọn mà inactive ⇒ rỗng, đúng ý). `{$in:[Y],$nin:[X]}` = count(Y). `distinct(etsy.conversation_id)` trả `number` (Long được promote) ⇒ lọt qua filter `typeof === "number"`. `shop_settings` chưa tồn tại (index tạo lazy khi deploy). |
| Kiểm cache cùng process | Bundle Turbopack: module `shop-settings` có cùng module id `576153` ở cả 6 chunk; `moduleCache` khai báo top-level ở `.next/server/chunks/[turbopack]_runtime.js:688` và mọi route `require` chung runtime ⇒ PATCH `invalidateShopSettingsCache()` có hiệu lực cho mọi route analytics/conversations trong CÙNG process. |

Không gọi PATCH, không chạy `next start` (sẽ kích `ensureIndexes` = ghi lên DB thật).

## So khớp 4 tầng

| Seam | Service (1) | Route (2) | Hook (3) | Component (4) | Kết quả |
|---|---|---|---|---|---|
| GET /api/shop-settings | `listShopSettings(): ShopSettingDTO[]` (`lib/services/shop-settings.ts:170`) — đủ 7 field qua `toDTO` (:145-156) | `{shops}` typed `ShopSettingsListResponse` (`app/api/shop-settings/route.ts:11`) | `jsonFetch<ShopSettingsListResponse>` → `d.shops`, key `["shop-settings"]` (`lib/hooks/useShopSettings.ts:16-18`) | `ShopSettingsManager` đọc `userId, shopName, avatar, online, active, updatedBy, updatedAt` — đều ⊂ DTO | Khớp |
| PATCH /api/shop-settings/:userId | `setShopActive` (:202-237), `findOneAndUpdate` upsert (mongodb ^6.21 ⇒ trả doc trực tiếp), invalidate :235 | regex `/^\d+$/` + safe-int + >0 (`[userId]/route.ts:13-17`), body `typeof active === "boolean"` (:26), `requireEmail` trước mọi thứ | `jsonFetch<ShopSettingPatchResponse>`, body `{active} satisfies ShopSettingPatchBody` (:30-35) | gửi `{userId, active: !s.active}`; toast đọc `shop.shopName/userId/active` | Khớp. "abc"/"0"/"-1"/"1e3" ⇒ 400; `"false"` string ⇒ 400 |
| GET /api/shops?activeOnly=1 | `getShops()` − `getInactiveShopUserIds()` | `searchParams.get("activeOnly") === "1"`; không param ⇒ nhánh cũ y nguyên (`app/api/shops/route.ts:10-17`) | `useActiveShops` gửi `?activeOnly=1`, key `["shops","active"]`, cast `{shops: ShopItem[]}` (`lib/hooks/useShops.ts:23-38`) | `ShopFilter` đọc `userId, shopName, avatar, online` | Khớp |
| Inbox / Board list | `getConversations` clause `$nin` trong `clauses` (`conversation-read.ts:192-195`) ⇒ áp cả `filter` và `filterNoCursor` (`total`) | `/api/conversations` không đổi | key `["conversations", filters]` | `items`, `pages[0].total` | Khớp |
| Đếm tag Inbox | `getTagStats` gộp `{$in?,$nin?}` cùng khoá (`tag.ts:51-56`) | không đổi | key `["tag-stats", shopIds]` | `TagFilter` | Khớp |
| Dashboard | `withInactiveExcluded` ở overview :207, shops :317, tags :439, completed :558; `buildBaseMatch` gộp `$in/$nin` cùng khoá (:69-75); agents dùng `conversation_id $nin` chỉ khi có shop inactive (:358-359); AI gộp `shopId {$in?,$nin?}` (:404-409) | `parseAnalyticsParams` KHÔNG đọc `excludeShopIds` từ query (`analytics-params.ts:9-25`) | key `["analytics", …]` (`useAnalytics.ts:35-77`, `completedConversationsKey`) | 5 panel + "Đã xong" | Khớp |

Điểm QA §5 của architect:
1. Totals nhất quán: `MessageOverview.totals` (tổng shopBreakdown gồm dòng unknown) và `TagsOverview.totals` (`computeTotals`) cùng `base` đã `$nin` ⇒ bằng nhau (chỉ lệch thoáng qua nếu cache 30s hết hạn đúng giữa 2 request). OK.
2. `/board` notReplied vs `totals.unread`: cả 2 cùng loại X. OK.
3. "Chưa xác định shop": đã chứng minh bằng probe (3 doc thiếu `user_id` vẫn khớp `$nin`). OK.
4. Trang Cài đặt hợp getShops + mọi doc (:184-193); bật lại chỉ `$set active:true`. OK.
5. `/api/shops` không param giữ nguyên. OK.
6. `$in` + `$nin` cùng khoá ở `buildBaseMatch`, `getTagStats`, `getAiEffectiveness`; không đặt `$nin` khi list rỗng. OK.
7. `getInactiveShopConversationIds` trả `[]` trước khi query khi không có shop inactive (`shop-settings.ts:98`). OK.
8. Validation PATCH. OK (đọc code; middleware `proxy.ts` redirect request chưa login về /login trước khi tới route — hành vi sẵn có, như mọi route khác).
9. Diff chưa commit của user ở `analytics.ts` (bỏ `UNREAD_PER_BUCKET` ở hằng số + 3 chỗ dùng) còn nguyên, không bị khôi phục. OK.
10. Hook cast đúng tên type, import từ `lib/types/shop-settings` (không nhân bản type). OK.

Invalidate phía client (`useShopSettings.ts:36-42`): `["shop-settings"]`, `["analytics"]`, `["conversations"]`, `["tag-stats"]`, `["shops"]` — đối chiếu với mọi `queryKey` trong `lib/hooks` + `components`: phủ đủ key thực tế; không còn key nào của Dashboard/Inbox bị sót.

Cache server cùng process: invalidate xoá cả 2 cache + in-flight và tăng `cacheGeneration`, nên promise đã chạy TRƯỚC invalidate không ghi đè cache (`shop-settings.ts:46-52, 77, 114`). Request mới sau PATCH đọc lại DB ⇒ thấy ngay. OK.

## Finding (không chặn merge)

### F1 — Nên sửa · Chạy nhiều instance (Vercel), Inbox có thể còn hiện shop vừa tắt
- **Seam:** PATCH → cache server → `/api/conversations`.
- **Tầng:** 1 (cache service) × 3 (hook không poll).
- **Bằng chứng:** repo deploy Vercel (`vercel.json`); `invalidateShopSettingsCache()` chỉ chạy trong instance xử lý PATCH (`lib/services/shop-settings.ts:235`), instance khác giữ list cũ tới `INACTIVE_SHOPS_CACHE_TTL_MS = 30_000` (`lib/types/shop-settings.ts:52`). Client invalidate ngay sau PATCH (`useShopSettings.ts:38-41`) có thể rơi vào instance cũ ⇒ refetch vẫn ra dữ liệu cũ. Dashboard tự đúng lại sau ≤30s + poll 10s (`useAnalytics.ts:31`), ShopFilter sau ≤30s + poll 15s; nhưng `useConversations` KHÔNG có `refetchInterval` (`lib/hooks/useConversations.ts:39-45`) ⇒ danh sách Inbox chỉ đúng lại khi có event realtime / đổi filter / focus lại cửa sổ. Contract D5 đã chấp nhận độ trễ ≤30s giữa các instance, nhưng chưa tính tới việc Inbox không poll.
- **Gợi ý sửa (chọn 1):** (a) hạ TTL xuống ~5s: query `shop_settings.find({active:false})` trên collection vài chục doc rất rẻ; hoặc (b) trong `onSuccess`, `setTimeout(() => invalidate(["conversations"], ["analytics"], ["shops"], ["tag-stats"]), INACTIVE_SHOPS_CACHE_TTL_MS + 1000)`.
- **Mức:** nên sửa (UX); cần xác nhận nếu prod thật sự chạy 1 instance.

### F2 — Lưu ý · Bấm 2 shop liên tiếp: mất toast + spinner của shop đầu
- **Tầng:** 4. `components/settings/ShopSettingsManager.tsx:127-134` truyền `onSuccess/onError` theo từng lần `mutate`; TanStack chỉ gọi callback của lần `mutate` cuối nếu lần trước chưa xong. `pending` dựa vào `setActive.variables` (:158) cũng chỉ là lần cuối ⇒ công tắc dòng 1 bật lại trong khi request còn bay. Dữ liệu vẫn đúng (PATCH idempotent, invalidate vẫn chạy ở hook).
- **Gợi ý:** chuyển toast vào `onSuccess/onError` của `useMutation` (nhận `variables`) và giữ `Set<userId>` đang pending (hoặc dùng `useMutationState`).

### F3 — Lưu ý · Shop đang được chọn trong ShopFilter rồi bị tắt
- **Tầng:** 4. `components/messenger/ShopFilter.tsx:17` lấy list đã lọc, nhưng `selected` (state ở `ConversationList.tsx:111` / `BoardToolbar.tsx:207`) vẫn chứa id cũ: badge vẫn đếm 1, không có dòng để bỏ chọn, kết quả rỗng. Còn nút "Bỏ chọn tất cả" để gỡ. Task ghi "shop đã chọn mà inactive ⇒ rỗng là chấp nhận".
- **Gợi ý (tuỳ chọn):** lọc `selected` theo danh sách active khi danh sách đổi.

### F4 — Lưu ý · PATCH nhận userId không tồn tại
- **Tầng:** 1/2. `setShopActive` (`lib/services/shop-settings.ts:202-213`) upsert với mọi số nguyên dương; `PATCH /api/shop-settings/999` tạo doc `shopName: ""`, hiện thành dòng `#999` trên trang Cài đặt. Chỉ user đã đăng nhập làm được; UI không gửi id lạ.
- **Gợi ý:** nếu không có trong getShops và `resolveShopNameByUserId` rỗng và chưa có doc ⇒ 404.

### F5 — Lưu ý · Chi phí `conversation_id $nin` cho Năng suất nhân viên
- `getInactiveShopConversationIds` (`shop-settings.ts:110`) lấy MỌI hội thoại (không giới hạn thời gian) của shop inactive; danh sách lớn dần theo lịch sử (probe: 1 shop có 1304 id). Với hàng chục nghìn id thì `$nin` trong `getAgentPerformance` (`analytics.ts:358-359`) nặng dần. Hiện tại ổn.
- **Gợi ý (sau này):** giới hạn bằng `lastMessageDate >= from` của filter dashboard, hoặc lưu shop id vào `messages`.

### F6 — Lưu ý · Artifact build
- `tsconfig.tsbuildinfo` đang modified (artifact của tsc incremental) — không nên đưa vào commit tính năng.

## Nơi đọc conversations / events CHƯA lọc (ngoài phạm vi, chỉ báo)
Theo D9, không thuộc Dashboard/Inbox:
- `lib/services/auto-reply-scan.ts:201, 354` — quét/gửi lại auto-reply (shop inactive vẫn được quét).
- `lib/services/ai/metrics.ts:41` — trang riêng `/ai-metrics` (`app/ai-metrics/page.tsx:40`), không phải panel Dashboard.
- `lib/services/order-conversation.ts:91`, `conversation-detail.ts:198`, `message-read.ts:133` — Orders / mở 1 hội thoại trực tiếp (cố ý giữ).
- `lib/services/shop-read.ts:175` `getShops()` — `/api/shops` không param (Orders/Tracking/cron, map tên) cố ý giữ.
- Ghi (sync/send/note/tag/incoming-actions) — không liên quan.

Không thấy endpoint "unread count"/badge riêng nào khác trong Dashboard/Inbox: mọi UI Inbox/Board đi qua `/api/conversations` + `/api/conversations/tag-stats`, Dashboard qua 6 route `/api/analytics/*` — đều đã lọc.

## Đã sửa
Không. Không có finding chặn merge.

## Gửi team
Không `SendMessage` cho backend/frontend: không có finding chặn; F1–F5 để leader quyết có làm tiếp không (tránh mở rộng phạm vi chưa yêu cầu).
