# 01 — Hợp đồng: Scan auto reply (gửi lại tin tự động bị sót)

Ngày: 2026-12-11 · Trang: `app/auto-replies/page.tsx` · DB: **`meta_local`** (conversations, messages, auto_reply_messages — không chạm `dora-master`).
Tham khảo: Go `ProcessAutoReplyScan`/`processAutoReplyForConversation` (dashboard_service.go); script đã chạy thật `resend.mjs` + `check74.mjs` (scratchpad).
Type contract: **`lib/types/auto-reply-scan.ts` (ĐÃ VIẾT, `npx tsc --noEmit` sạch)**.

## 0. Quyết định chốt

| # | Quyết định |
|---|---|
| S1 | Ứng viên = hội thoại mà: (a) phần tử CUỐI `etsy.detail.messages` có `is_system_message === true`; (b) `create_date` (epoch giây) ≥ `now - 7*86400`; (c) `normalizeText(decodeHtmlEntities(message))` === 1 token trong trigger index (S2); (d) shop chưa trả lời (S3). |
| S2 | Trigger index: `auto_reply_messages.find({enabled:true})` (thứ tự tự nhiên, KHÔNG sort — giống `getRepliesForIncoming`), token = `normalized_triggers` (rỗng → `normalizeTriggersList(trigger)`), bỏ rule `reply` rỗng (sau trim), **first-wins** khi 2 rule trùng token. Gửi đúng 1 tin/hội thoại (rule khớp đầu tiên — như Go). |
| S3 | "Đã trả lời" (=> loại/skip `already_replied`) khi có doc `messages` của `conversation_id` đó thoả MỘT trong: (i) `status ∈ {DONE, NEW, SENDING}` và `created_at ≥ new Date(sysCreateDate*1000)`; (ii) **giả định bổ sung an toàn**: doc auto-sync (`status` `""`/vắng), `etsy.is_system_message !== true`, `etsy.sender_id === shopUserId` (≠0), `etsy.create_date > sysCreateDate` — tức shop đã tự trả lời trực tiếp trên Etsy mà `detail.messages` chưa cập nhật. (ii) chỉ làm GIẢM số tin gửi; orchestrator có thể bỏ nếu user không muốn. FAILED/CANCELLED **không** tính là đã trả lời (đếm vào `failedAttempts`). |
| S4 | Gửi = `createOutgoingMessage(conversationId, rule.reply, "", [], { skipLearning: true })` — `sender_email ""` giống Go cũ; email user đăng nhập chỉ dùng để `console.log` audit. |
| S5 | `createOutgoingMessage` thêm tham số thứ 5 tuỳ chọn `options: { skipLearning?: boolean } = {}`; `skipLearning === true` → KHÔNG gọi `captureSentReply`. Mọi caller cũ (2 route conversations + incoming-actions) không đổi chữ ký gọi → hành vi giữ nguyên. |
| S6 | Đọc trạng thái: **dùng lại `GET /v1/messages/status/:id`** (route có sẵn, `getMessageStatus`, đã được `useSendMessage` dùng). KHÔNG tạo route status mới. FE cast `MessageStatusSnapshot`. **404 sau khi đã tạo tin ⇒ coi là DONE** (nhánh dedup của `updateMessageStatus` xoá doc tạm, gộp vào bản auto-sync rồi đánh DONE — đây là chỗ DUY NHẤT xoá doc messages). |
| S7 | Vòng lặp chạy ở FE: tuần tự, gap 3s, poll 3s, timeout 90s; dừng ở FAILED/CANCELLED/timeout/HTTP lỗi/`outcome:"failed"`; `outcome:"skipped"` → ghi nhận, đi tiếp ngay (**không** nghỉ gap vì không có tin nào được bắn). Có nút Dừng (dừng sau bước hiện tại, không huỷ tin đã tạo). |
| S8 | Thứ tự gửi: `systemMessageDate` tăng dần (cũ nhất trước). Trần 500 item/scan (`truncated`). |
| S9 | Không sửa `lib/services/incoming-actions.ts`. Không thêm index mới (dùng `idx_lastMessageDate_id` + `idx_conversation_id` có sẵn). |
| S10 | Auth: cả 2 route mới dùng `auth()` → `session?.user?.email`, thiếu → 401 `{error:"unauthenticated"}` (khuôn `app/api/auto-replies/route.ts`). |

## 1. Type contract — `lib/types/auto-reply-scan.ts`

Hằng: `AUTO_REPLY_SCAN_WINDOW_DAYS=7`, `AUTO_REPLY_SCAN_MAX_ITEMS=500`, `AUTO_REPLY_RESEND_GAP_MS=3000`, `AUTO_REPLY_RESEND_POLL_MS=3000`, `AUTO_REPLY_RESEND_TIMEOUT_MS=90000`.

| Type | Shape |
|---|---|
| `AutoReplyScanItem` | `{ conversationId: number; shopName: string; systemMessage: string; systemMessageDate: number /*epoch s*/; ruleId: string; ruleTrigger: string; matchedTrigger: string; reply: string; failedAttempts: number }` |
| `AutoReplyScanShopGroup` | `{ shopName: string /*"" = không rõ*/; count: number }` |
| `AutoReplyScanRuleGroup` | `{ ruleId: string; ruleTrigger: string; count: number }` |
| `AutoReplyScanResponse` | `{ scannedAt: string /*ISO*/; since: number /*epoch s*/; windowDays: number; total: number; truncated: boolean; byShop: AutoReplyScanShopGroup[]; byRule: AutoReplyScanRuleGroup[]; items: AutoReplyScanItem[] }` |
| `AutoReplyResendRequest` | `{ conversationId: number }` |
| `AutoReplyResendSkipReason` | `"conversation_not_found" \| "last_not_system" \| "outside_window" \| "no_rule_match" \| "already_replied"` |
| `AutoReplyResendFailReason` | `"shop-unknown" \| "no-browser"` (= `CreatedMessage.reason`) |
| `AutoReplyResendResult` | union theo `outcome`: `{outcome:"sent", conversationId, messageId, status:"NEW", ruleId, reply}` \| `{outcome:"failed", conversationId, messageId, status:"FAILED", reason: AutoReplyResendFailReason, ruleId}` \| `{outcome:"skipped", conversationId, reason: AutoReplyResendSkipReason}` |
| `MessageStatusSnapshot` | `{ _id: string; conversation_id: number; status: MessageStatus \| "" }` (tập con JSON của `/v1/messages/status/:id`) |
| `AutoReplyResendStopReason` (FE) | `"user_stopped" \| "send_failed" \| "message_failed" \| "timeout" \| "http_error"` |
| `AutoReplyResendItemState` (FE) | `"pending" \| "sending" \| "waiting" \| "done" \| "skipped" \| "failed"` |

## 2. Endpoints

### 2.1 `GET /api/auto-replies/scan` — xem trước
- File `app/api/auto-replies/scan/route.ts` (segment tĩnh `scan` ưu tiên hơn `[id]` — không xung đột). Không query param. `export const dynamic = "force-dynamic"`.
- 200 → `AutoReplyScanResponse`; 401 `{error:"unauthenticated"}`; 500 `{error}` + `console.error("[GET /api/auto-replies/scan]", …)`.

### 2.2 `POST /api/auto-replies/scan/send` — gửi bù 1 hội thoại
- File `app/api/auto-replies/scan/send/route.ts`. Body `AutoReplyResendRequest`.
- `conversationId` phải `Number.isSafeInteger(v) && v > 0` (chấp nhận số; KHÔNG nhận chuỗi) → sai: 400 `{error:"conversationId không hợp lệ"}`.
- 200 → `AutoReplyResendResult` (cả 3 outcome). 401/400/500 như trên, log `"[POST /api/auto-replies/scan/send]"`.
- Log audit mỗi lần: `[auto-reply-scan] actor=<email> conv=<id> outcome=<…> reason=<…>`.

### 2.3 `GET /v1/messages/status/:id` — CÓ SẴN, không sửa
- 200 → MessageDoc serialize (FE đọc `MessageStatusSnapshot.status`); 404 `{error:"not found"}` ⇒ FE coi DONE (S6).

## 3. Chiến lược query (backend)

**Scan** (`scanMissedAutoReplies`):
1. Song song: `loadEnabledTriggerIndex()` + aggregate conversations.
2. Aggregate `conversations`:
   ```js
   [
     { $match: { lastMessageDate: { $gte: since } } },   // idx_lastMessageDate_id; lastMessageDate = create_date của phần tử cuối detail.messages (extractLastMessageDate / computeHasRepliedAndDate) → điều kiện (b) đã thu hẹp bằng index
     { $project: { _id: 0,
         conversationId: "$etsy.conversation_id",
         last: { $arrayElemAt: ["$etsy.detail.messages", -1] },
         shopName: { $ifNull: ["$user_data.shop_name", "$etsy.user_data.shop_name"] },
         shopUserId: { $ifNull: ["$user_data.user_id", "$etsy.user_data.user_id"] } } },
     { $match: { "last.is_system_message": true, "last.create_date": { $gte: since } } },
     { $project: { conversationId: 1, shopName: 1, shopUserId: 1, "last.message": 1, "last.create_date": 1 } }
   ]
   ```
   Sau đó ở Node vẫn parse phòng thủ (`asNumber`/`asString`), `decodeHtmlEntities` → `normalizeText` → tra trigger index; không khớp thì bỏ.
3. 1 query `messages` cho mọi hội thoại còn lại (idx_conversation_id):
   `find({ conversation_id: { $in: ids }, created_at: { $gte: new Date(minSysDate*1000) } }, { projection: { conversation_id:1, status:1, created_at:1, "etsy.sender_id":1, "etsy.create_date":1, "etsy.is_system_message":1 } })` → gom theo conversation, áp S3 trong bộ nhớ (so với sysCreateDate của TỪNG hội thoại), đếm `failedAttempts` (FAILED/CANCELLED có `created_at ≥ sysDate`). Không N+1.
4. Sắp `systemMessageDate` tăng dần; `total`, `byShop`, `byRule` tính trên toàn bộ; `items` cắt 500.

**Send** (`resendMissedAutoReply(conversationId, actorEmail)`): kiểm tra lại đúng 1 hội thoại bằng CÙNG hàm đánh giá với scan (tách helper thuần dùng chung để 2 đường không lệch điều kiện):
- `findOne({"etsy.conversation_id": id}, { projection: { "etsy.detail.messages": { $slice: -1 }, "user_data.user_id":1, "user_data.shop_name":1, "etsy.user_data.user_id":1, "etsy.user_data.shop_name":1 } })` → không có: `conversation_not_found`.
- Thứ tự skip: `conversation_not_found` → `last_not_system` → `outside_window` → `no_rule_match` → `already_replied`.
- Đủ điều kiện → `createOutgoingMessage(id, rule.reply, "", [], { skipLearning: true })` → `status FAILED` ⇒ `outcome:"failed"` (reason từ `CreatedMessage.reason`, mặc định `"no-browser"` nếu vắng); ngược lại `outcome:"sent"`.

## 4. Task backend (`backend-engineer`)

| # | File | Việc |
|---|---|---|
| B1 | `lib/services/message-send.ts` | Thêm `options: { skipLearning?: boolean } = {}` (tham số 5) cho `createOutgoingMessage`; bọc `void captureSentReply(...)` trong `if (!options.skipLearning)`. Comment VN: tin auto không phải câu trả lời của nhân viên → không nạp AI learning. Không đổi gì khác. |
| B2 | `lib/services/auto-reply.ts` | Export `loadEnabledTriggerIndex(): Promise<Map<string, WithId<AutoReplyDoc>>>` theo S2 (dùng `normalizeTriggersList` fallback). Không đổi `getRepliesForIncoming`. |
| B3 | `lib/services/auto-reply-scan.ts` (mới) | `scanMissedAutoReplies(nowSec?: number): Promise<AutoReplyScanResponse>` và `resendMissedAutoReply(conversationId: number, actorEmail: string): Promise<AutoReplyResendResult>` theo §3; helper thuần dùng chung đánh giá điều kiện S1/S3 (trả `AutoReplyResendSkipReason \| match`). Import type từ `@/lib/types/auto-reply-scan`. Dùng getter `getConversationsCollection`/`getMessagesCollection`/`getAutoRepliesCollection`. |
| B4 | `app/api/auto-replies/scan/route.ts` (mới) | GET theo §2.1. |
| B5 | `app/api/auto-replies/scan/send/route.ts` (mới) | POST theo §2.2. |
| B6 | — | `npx tsc --noEmit` sạch; chạy thử scan read-only (GET endpoint khi dev server chạy, hoặc script Node đọc Mongo) để kiểm số ứng viên hợp lý. **KHÔNG** gọi thử send trên prod. Ghi `_workspace/02_backend_changes.md`. |

## 5. Task frontend (`frontend-engineer`)

| # | File | Việc |
|---|---|---|
| F1 | `lib/hooks/useAutoReplyScan.ts` (mới) | `useAutoReplyScan()` = `useQuery({ queryKey: ["auto-replies","scan"], queryFn: fetch("/api/auto-replies/scan") as AutoReplyScanResponse, enabled: false, staleTime: 0, retry: false })` — nút Scan gọi `refetch()`. Ném `Error` khi `!res.ok` (đọc `{error}`). |
| F2 | `lib/hooks/useAutoReplyResend.ts` (mới) | Runner tuần tự: input `items: AutoReplyScanItem[]`; state `{ running, index, states: Record<conversationId, AutoReplyResendItemState>, results: Record<conversationId, AutoReplyResendResult>, sent, skipped, stopReason: AutoReplyResendStopReason \| null, stopDetail: string, stoppedAt: conversationId \| null }`; `start()`, `stop()` (cờ ref, dừng sau bước hiện tại — kể cả đang chờ gap/poll). Mỗi item: POST `/api/auto-replies/scan/send` body `AutoReplyResendRequest` → cast `AutoReplyResendResult`: `skipped` → state skipped, đi tiếp ngay; `failed` → dừng `send_failed` (detail = reason); `sent` → poll `GET /v1/messages/status/{messageId}` mỗi `AUTO_REPLY_RESEND_POLL_MS`, cast `MessageStatusSnapshot`: `DONE` hoặc 404 → done; `FAILED`/`CANCELLED` → dừng `message_failed`; quá `AUTO_REPLY_RESEND_TIMEOUT_MS` → dừng `timeout`; HTTP lỗi khác (≠404) khi poll → thử tiếp tới timeout; HTTP lỗi ở POST → dừng `http_error`. Xong 1 tin `done` → chờ `AUTO_REPLY_RESEND_GAP_MS` rồi sang tin kế. Hết danh sách → invalidate `["auto-replies","scan"]` không bắt buộc (user tự Scan lại). Không dùng `useEffect` để fetch; vòng lặp async trong callback, guard unmount bằng ref. |
| F3 | `components/auto-replies/AutoReplyScanPanel.tsx` (mới, `"use client"`) | Nút "Scan auto reply" → loading → hiển thị: tổng (`total`, cảnh báo nếu `truncated`), nhóm `byShop` (shopName "" → "Không rõ shop"), nhóm `byRule` (`ruleTrigger`), danh sách `items` (link `/messages/{conversationId}`, `shopName`, `systemMessage` (line-clamp), `matchedTrigger`/`ruleTrigger`, ngày `systemMessageDate*1000` định dạng vi-VN, badge "đã FAILED {failedAttempts} lần" nếu > 0, cột trạng thái theo `AutoReplyResendItemState`). Nút "Gửi {n} tin" (confirm trước) → thanh tiến độ `index/items.length` + đếm sent/skipped; nút "Dừng" khi running; hộp báo lý do dừng (map `AutoReplyResendStopReason` + `AutoReplyResendFailReason` sang câu VN, kèm conversationId gây dừng). Khoá nút Scan khi đang gửi. Dùng `Button` từ `components/ui`, icon `lucide-react`, toast `sonner` khi xong/dừng. Danh sách ≤500 → render thường được (không cần virtual). |
| F4 | `app/auto-replies/page.tsx` | Chỉ chèn `<AutoReplyScanPanel />` (vd giữa đoạn mô tả và form tạo mới). KHÔNG refactor phần CRUD có sẵn. |
| F5 | — | `npx tsc --noEmit` sạch; ghi `_workspace/03_frontend_changes.md`. |

## 6. Bảng seam cho QA (`qa-integration`)

| Luồng | Service trả | Route JSON | Hook cast / key | Component đọc |
|---|---|---|---|---|
| Scan | `scanMissedAutoReplies(): Promise<AutoReplyScanResponse>` | `GET /api/auto-replies/scan` → `NextResponse.json(result)` (không bọc `{item}`/`{items}`) | `as AutoReplyScanResponse`, key `["auto-replies","scan"]`, `enabled:false` | `total, truncated, windowDays, byShop[].{shopName,count}, byRule[].{ruleId,ruleTrigger,count}, items[].{conversationId, shopName, systemMessage, systemMessageDate, ruleTrigger, matchedTrigger, failedAttempts}` |
| Gửi 1 | `resendMissedAutoReply(id, email): Promise<AutoReplyResendResult>` | `POST /api/auto-replies/scan/send` body `{conversationId:number}` → JSON result trực tiếp | `as AutoReplyResendResult`, switch theo `outcome` (`"sent"/"failed"/"skipped"`) | `messageId` (poll), `reason` (skip/fail → câu VN) |
| Trạng thái | `getMessageStatus(id)` (có sẵn) | `GET /v1/messages/status/:id` → MessageDoc | `as MessageStatusSnapshot`; 404 ⇒ DONE | `status` ∈ `DONE/FAILED/CANCELLED/NEW/SENDING/""` |
| Learning | `createOutgoingMessage(..., { skipLearning: true })` | — | — | QA grep: chỉ `auto-reply-scan.ts` truyền `skipLearning`; 3 caller cũ không đổi |

Điểm QA cần soi kỹ:
1. `systemMessageDate` là epoch **giây** — component phải `*1000`.
2. Scan và send dùng CÙNG helper đánh giá (không viết 2 lần điều kiện S1/S3).
3. Mọi field ở cột "Component đọc" có trong `$project`/map của service (đặc biệt `shopName` fallback `etsy.user_data.shop_name`).
4. Mã `reason` FE map phải phủ đủ union `AutoReplyResendSkipReason` + `AutoReplyResendFailReason` (switch exhaustive).
5. `createOutgoingMessage` tham số 5 có default `{}` — caller cũ compile không đổi.
6. 404 ở poll được xử lý là DONE, lỗi HTTP khác không bị nuốt thành DONE.
