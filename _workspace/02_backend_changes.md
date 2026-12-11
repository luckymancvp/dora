# 02 — Backend: Scan auto reply (B1–B6)

Ngày: 2026-12-11 · Contract: `_workspace/01_architect_contract.md` · Type: `lib/types/auto-reply-scan.ts` (không sửa) · DB: `meta_local` (conversations, messages, auto_reply_messages) · `npx tsc --noEmit` sạch (exit 0) · Không commit. Giữ S3-ii.

## File

| # | File | Thay đổi |
|---|---|---|
| B1 | `lib/services/message-send.ts` | `createOutgoingMessage(conversationId, text, senderEmail, attachments = [], options: { skipLearning?: boolean } = {})`; `captureSentReply` bọc trong `if (!options.skipLearning)`. 3 caller cũ (2 route conversations + incoming-actions) không đổi → hành vi giữ nguyên. Chỉ `auto-reply-scan.ts` truyền `skipLearning: true`. |
| B2 | `lib/services/auto-reply.ts` | Thêm `loadEnabledTriggerIndex(): Promise<Map<string, WithId<AutoReplyDoc>>>` — `find({enabled:true})` không sort, token = `normalized_triggers` (rỗng/vắng → `normalizeTriggersList(trigger)`; 4 rule enabled cũ trên prod KHÔNG có `normalized_triggers` nên fallback là bắt buộc), bỏ rule `reply` rỗng sau trim, first-wins. `getRepliesForIncoming` không đổi. |
| B3 | `lib/services/auto-reply-scan.ts` (mới) | `scanMissedAutoReplies(nowSec?)`, `resendMissedAutoReply(conversationId, actorEmail)`. Helper thuần dùng CHUNG: `evaluateLastMessage` (S1 a–c, trả lý do `last_not_system`/`outside_window`/`no_rule_match` hoặc match) + `evaluateReplies` (S3 i/ii + `failedAttempts`) + `loadReplyProbes` (cùng query/projection `messages`) + `toSnapshot` (shop qua `firstString`/`firstNumber`). |
| B4 | `app/api/auto-replies/scan/route.ts` (mới) | GET, `dynamic = "force-dynamic"`, auth → 401, 500 + `console.error("[GET /api/auto-replies/scan]")`. |
| B5 | `app/api/auto-replies/scan/send/route.ts` (mới) | POST body `{conversationId:number}`; chỉ nhận `typeof number && Number.isSafeInteger && > 0` (chuỗi → 400 `{error:"conversationId không hợp lệ"}`; body không phải JSON cũng 400). 500 log `"[POST /api/auto-replies/scan/send]"`. |

## Endpoint

- `GET /api/auto-replies/scan` — không query param → 200 `AutoReplyScanResponse` (JSON trực tiếp, không bọc):
  `{ scannedAt, since, windowDays: 7, total, truncated, byShop: [{shopName, count}], byRule: [{ruleId, ruleTrigger, count}], items: [{conversationId, shopName, systemMessage, systemMessageDate, ruleId, ruleTrigger, matchedTrigger, reply, failedAttempts}] }`. `items` sắp `systemMessageDate` tăng dần (tie-break `conversationId`), cắt 500; `byShop`/`byRule` count giảm dần (tie-break tên), tính trên toàn bộ.
- `POST /api/auto-replies/scan/send` — 200 `AutoReplyResendResult`:
  - `{outcome:"skipped", conversationId, reason}` — reason theo thứ tự `conversation_not_found → last_not_system → outside_window → no_rule_match → already_replied`.
  - `{outcome:"failed", conversationId, messageId, status:"FAILED", reason:"shop-unknown"|"no-browser", ruleId}`.
  - `{outcome:"sent", conversationId, messageId, status:"NEW", ruleId, reply}`.
  - Log audit (trong service): `[auto-reply-scan] actor=<email> conv=<id> outcome=<…> reason=<…|->`.
  - Gửi = `createOutgoingMessage(id, rule.reply, "", [], { skipLearning: true })`.

## Ghi chú hiện thực (không đổi contract ngoài)

- Aggregate: `$project` giữ field thô `user_data.*`/`etsy.user_data.*` và resolve shop ở Node bằng `firstString/firstNumber` (thay `$ifNull` trong contract) — `$ifNull` coi `""` là có giá trị, còn `firstString` bỏ chuỗi rỗng giống `createOutgoingMessage`; scan và send dùng chung `toSnapshot`.
- `last` dùng `$cond $isArray` trước `$arrayElemAt` (field không phải mảng thì `$arrayElemAt` lỗi). Match ở DB chỉ `last.is_system_message: true`; điều kiện ngày + trigger chạy ở `evaluateLastMessage` (lastMessageDate ≥ since đã thu hẹp bằng index) để scan/send không lệch khi `create_date` là chuỗi số.
- `evaluateReplies` lọc lại `created_at ≥ sysDate` của TỪNG hội thoại cho mọi nhánh (query scan dùng mốc min chung).
- Không thêm index mới.

## Kiểm tra read-only trên prod (script ở scratchpad, chỉ find/aggregate)

- Scan hiện tại (now ≈ 2026-12-11 02:41Z): 28 hội thoại có tin cuối là tin hệ thống trong 7 ngày, cả 28 `no_rule_match` ("help requested" 14, "how satisfied are you with the case experience on etsy" 8, "order confirmed" 5, "order refunded" 1) → **total = 0**. Hợp lý sau đợt gửi bù 74 tin sáng nay.
- Mô phỏng "như tại T = 02:12Z" (trước đợt gửi bù, cắt detail.messages theo create_date ≤ T, messages theo created_at < T), cửa sổ 7 ngày: 12 ứng viên, 11 nằm trong 74 tin đã gửi + 1 hội thoại `1726282868` ("Order dispatched" 12-08, chưa từng thử gửi — khách nhắn tiếp lúc 02:31 nên giờ đã rớt). 63/74 tin gửi sáng nay có tin hệ thống CŨ HƠN 7 ngày (Nov 10–25) → nằm ngoài cửa sổ.
- Cùng mô phỏng với cửa sổ 40 ngày: 75 ứng viên = đủ 74/74 tin đã gửi + `1726282868` → logic S1/S3 khớp chính xác danh sách đã xử lý tay.
