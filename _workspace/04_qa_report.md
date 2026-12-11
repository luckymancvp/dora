# 04 — QA tích hợp: Scan auto reply

Ngày: 2026-12-11 · Phạm vi: diff chưa commit trên `dev` (efec64a) · Phương pháp: skill `dora-integration-qa` (so khớp chéo 4 tầng theo bảng seam §6 của contract) + query Mongo CHỈ ĐỌC trên prod (không gọi endpoint send, không ghi DB).

## Kết quả kiểm chứng bằng thực thi

| Kiểm | Kết quả |
|---|---|
| `npx tsc --noEmit` | **exit 0** |
| `npm run build` (Next 16.2.6, Turbopack) | **exit 1**: lỗi ở bước prerender `/_global-error` — `InvariantError: Expected workStore to be initialized. This is a bug in Next.js.` Chạy lại vẫn lỗi y hệt. **Có sẵn từ trước, không do tính năng này gây ra**: build HEAD sạch (efec64a, worktree riêng, cùng env) lỗi giống hệt. Bước compile + collect page data đều qua; `.next/server/app/api/auto-replies/scan/route.js` và `.../scan/send/route.js` có được tạo. Lưu ý: `next.config.mjs` có `ignoreBuildErrors: true` → bước kiểm type thật là tsc. |
| Projection `findOne` của send (`$slice:-1` + các field inclusion) | Đọc thử 3 hội thoại trên prod: trả `{_id, etsy:{detail:{messages:[1 phần tử]}, user_data}, user_data}` ≈1 KB → đúng shape mà `evaluateLastMessage`/`toSnapshot` đọc. |
| Kiểu dữ liệu prod | `lastMessageDate`: double/int (4 doc vắng); `last.create_date` của ứng viên: double; `messages.etsy.sender_id` (auto-sync): double; `user_data.user_id`/`etsy.user_data.user_id`: double → so sánh `===` trong S3-ii đúng kiểu. Doc auto-sync có `status:""` + `created_at` (0 doc thiếu `created_at`) → S3-ii có hiệu lực. |
| Scan có bỏ sót so với send không | 0 hội thoại có `lastMessageDate < since` mà phần tử cuối là tin hệ thống có `create_date ≥ since` → bộ lọc `$match lastMessageDate` trước của scan không làm lệch với send. |
| Unique | `conversations` có unique index trên `etsy.conversation_id` → `findOne` của send không chọn nhầm doc. |
| Mongo read preference | URI không đặt `readPreference` → đọc từ primary → không có chuyện vừa insert xong mà poll ra 404 do replica trễ. |

## Bảng so khớp seam (4 tầng)

| Seam | Service (1) | Route (2) | Hook (3) | Component (4) | Kết luận |
|---|---|---|---|---|---|
| Scan | `scanMissedAutoReplies(): Promise<AutoReplyScanResponse>` (`lib/services/auto-reply-scan.ts:197-323`) trả đủ 8 field top-level + 9 field item | `NextResponse.json(result)`, không bọc (`app/api/auto-replies/scan/route.ts:15-16`); 401/500 `{error}` | `as AutoReplyScanResponse`, key `["auto-replies","scan"]`, `enabled:false`, `!ok` → đọc `{error}` (`lib/hooks/useAutoReplyScan.ts:8-22`) | đọc `scannedAt, windowDays, total, truncated, byShop[].{shopName,count}, byRule[].{ruleId,ruleTrigger,count}, items[].{conversationId, shopName, systemMessage, systemMessageDate(×1000), matchedTrigger, ruleTrigger, failedAttempts}` | **KHỚP** — mọi field component đọc đều có trong service. `systemMessageDate` nhân 1000 (`AutoReplyScanPanel.tsx:109-110`). Không có query param nên queryKey tĩnh là đúng. |
| Gửi 1 | `resendMissedAutoReply` → union 3 outcome (`auto-reply-scan.ts:330-398`) | body `{conversationId}` chỉ nhận số nguyên dương an toàn, chuỗi → 400 (`scan/send/route.ts:43-53`); 200 trả result trực tiếp | gửi `AutoReplyResendRequest`, `!ok` → `http_error`, cast `AutoReplyResendResult`, switch `outcome` (`useAutoReplyResend.ts:233-268`) | `outcome`, `messageId`, `reason` → `skipReasonLabel` (5/5), `failReasonLabel` (2/2), switch exhaustive có `never` | **KHỚP** |
| Trạng thái | `getMessageStatus(id)` → `MessageDoc \| null`; id không phải ObjectId hợp lệ → null (`message-send.ts:125-134`) | `GET /v1/messages/status/:id`: null → 404 `{error:"not found"}`, có → `corsJson(msg)` = MessageDoc **không bọc**, `_id` hex, `status` (`app/v1/messages/status/[id]/route.ts:9-22`) | `as MessageStatusSnapshot`; `404` → done; `DONE` → done; `FAILED/CANCELLED` → dừng; lỗi HTTP khác/lỗi mạng → thử tiếp tới timeout (`useAutoReplyResend.ts:155-194`) | `status` | **KHỚP** — xem phân tích 404 bên dưới. |
| Learning | `createOutgoingMessage(..., options = {})`; `captureSentReply` chỉ chạy khi `!options.skipLearning` (`message-send.ts:31,77-85`) | — | — | — | **KHỚP** — grep `skipLearning`: chỉ `auto-reply-scan.ts:377` truyền. 3 caller cũ gọi ≤4 tham số, không đổi: `app/api/conversations/[conversation_id]/messages/route.ts:62`, `app/api/machine/conversations/[conversation_id]/messages/route.ts:62`, `lib/services/incoming-actions.ts:88` → vẫn nạp learning như cũ. |

### 404 ⇒ DONE có an toàn không
- Route chỉ trả 404 khi `getMessageStatus` trả null: (a) id không phải ObjectId hợp lệ, hoặc (b) doc không tồn tại. `messageId` FE poll luôn là `created.id` = `_id.toHexString()` do server tạo (`auto-reply-scan.ts:383,393`), lại được `encodeURIComponent` → (a) không xảy ra với luồng này.
- Trong dora-1 chỉ có MỘT chỗ xoá doc `messages`: nhánh dedup DONE của `updateMessageStatus` (`message-send.ts:161-168`), đánh DONE bản auto-sync rồi xoá doc tạm. `message-sync.ts` upsert theo `etsy.conversation_message_id` (doc tạm mang `tmp-…` riêng) nên không đè/xoá doc tạm. Không có TTL index trên `messages` (đã đọc index prod).
- `/v1/*` được middleware cho qua không cần session → không bị redirect `/login` thành 200 HTML.
- Kết luận: 404 ⇒ DONE đúng với contract S6; không thấy đường nào khiến 404 báo DONE nhầm. Lỗi khác 404 không bị coi là DONE (`useAutoReplyResend.ts:169,178-181`).

### Scan và send dùng chung điều kiện
- Cùng `evaluateLastMessage` (S1 a–c, `auto-reply-scan.ts:99-115`), `evaluateReplies` (S3, `:136-166`), `loadReplyProbes` (`:169-180`), `toSnapshot` (`:86-93`), `loadEnabledTriggerIndex`. Hai bộ lọc thô ở DB mà chỉ scan có (`lastMessageDate ≥ since`, `last.is_system_message:true`) chỉ thu hẹp, nên tập scan ⊆ tập send chấp nhận. Đã đo trên prod: 0 trường hợp lệch.

### Auth / middleware / ranh giới client-server
- 2 route mới: `auth()` → thiếu `session.user.email` → 401 `{error:"unauthenticated"}`, giống hệt `app/api/auto-replies/route.ts:11-14`.
- `proxy.ts`: `/api/auto-replies/scan*` không nằm trong danh sách bỏ qua và không phải machineRoute → chưa đăng nhập thì bị redirect `/login` như mọi route auto-replies khác (xem L1).
- `AutoReplyScanPanel.tsx`, 2 hook, `alert-dialog.tsx`, `app/auto-replies/page.tsx` đều có `"use client"`. Client chỉ import `@/lib/types/auto-reply-scan` (hằng + type; file này chỉ `import type` từ `lib/types/etsy`), `components/ui`, `@tanstack/react-query`, `sonner`, `lucide-react`. Không import `lib/services/*`, `mongodb` hay `@/auth`. `QueryClientProvider` + `Toaster` có ở `components/providers.tsx`.

### An toàn gửi (double-click / StrictMode / Dừng)
- Double-click nút xác nhận: `start()` đặt `runningRef.current = true` đồng bộ trước `await` đầu tiên (`useAutoReplyResend.ts:198-199`) → lần gọi thứ 2 trả `null`. An toàn.
- React StrictMode: effect mount/cleanup chỉ bật/tắt `mountedRef`/`stopRef`; vòng gửi chỉ chạy từ click, không chạy trong effect → StrictMode không gây gửi đôi. `start()` reset `stopRef=false` nên cleanup giả của StrictMode không làm vòng mới dừng sai.
- Bấm Dừng: đầu mỗi vòng lặp kiểm `stopRef` (`:226`) trước khi POST; `sleep` resolve ngay nếu đã dừng (`:139-141`); poll trả `stopped` (`:163,185`). Nếu đang chờ POST thì POST đó vẫn hoàn tất (tin có thể đã tạo) nhưng **không có POST nào mới** sau khi bấm Dừng. Đúng contract.
- 2 tab / 2 người cùng lúc: **không có khoá phía server** → xem N1.

## Finding

### Chặn merge
_Không có._

### Nên sửa

**N1 — Gửi đồng thời từ 2 tab hoặc 2 người cho cùng hội thoại có thể ra 2 tin (check-then-act không nguyên tử)**
- Seam: Gửi 1 · tầng 1 (service).
- Bằng chứng: `lib/services/auto-reply-scan.ts:370-378` đọc probes → `evaluateReplies` → `createOutgoingMessage`, và doc NEW chỉ xuất hiện ở `lib/services/message-send.ts:72` (`insertOne`) sau 1 `findOne` + có thể thêm `resolveShopNameByUserId`. Hai request cùng `conversationId` chạy chồng trong cửa sổ đó đều thấy "chưa trả lời" → cả hai đều tạo tin. Guard `runningRef` chỉ chặn trong 1 tab. Hai tab bấm Gửi gần như cùng lúc sẽ chạy cùng danh sách, cùng thứ tự và nhịp gần nhau (gap/poll 3s) → dễ đụng nhau lặp lại, không chỉ 1 lần.
- Mức: nên sửa. Không chặn merge vì thường chỉ 1 người vận hành, và tab nào đến sau ≳0,3s sẽ thấy doc NEW rồi skip `already_replied`.
- Gợi ý (là thay đổi thiết kế, chưa sửa): giành quyền gửi bằng một thao tác ghi nguyên tử trước `createOutgoingMessage`, ví dụ `conversations.updateOne({"etsy.conversation_id": id, "autoReplyScanClaim.sysDate": {$ne: sysDate}}, {$set: {autoReplyScanClaim: {sysDate, at, by}}})`, `matchedCount === 0` → skip `already_replied`. Hoặc dùng một collection khoá với `_id = "${id}:${sysDate}"` và coi lỗi duplicate key của `insertOne` là đã có người gửi. Cần chốt thêm field/collection ghi mới. Cách tạm: trên UI ghi rõ "chỉ chạy ở 1 tab".

### Lưu ý / nit

**L1 — Hết session giữa chừng: nhánh 401 của route không bao giờ chạy, FE hiện lỗi parse JSON khó hiểu.** `proxy.ts` redirect mọi request chưa đăng nhập về `/login` trước khi vào route, nên `fetch` nhận HTML. Scan sẽ báo "Scan lỗi: Unexpected token '<'…" (`useAutoReplyScan.ts:21`). Send sẽ dừng `http_error` với cùng câu, nhưng vẫn **an toàn** vì vòng lặp dừng và không gửi thêm. Mọi route trong app đều có hành vi này, không riêng tính năng này. Có thể kiểm `res.redirected` hoặc `content-type` để báo "Phiên đăng nhập hết hạn". Tầng 3.

**L2 — Rule có `reply` rỗng dùng chung token với rule khác: scan và luồng live xử lý khác nhau.** `loadEnabledTriggerIndex` bỏ rule reply rỗng TRƯỚC khi áp first-wins (`lib/services/auto-reply.ts:89` bỏ reply rỗng, `:95` first-wins), còn `getRepliesForIncoming` áp `seen` trước rồi `incoming-actions.ts:87` mới bỏ reply rỗng. Kết quả: live không gửi gì, scan lại gửi reply của rule thứ 2. Chỉ xảy ra với dữ liệu cũ vì `hasConflictingTrigger` đã chặn trùng token khi tạo/sửa, và route tạo trim reply. Tầng 1.

**L3 — Scan lại bị lỗi thì vẫn hiện danh sách cũ và vẫn bấm Gửi được.** TanStack giữ `data` cũ khi refetch lỗi, nên panel hiện cùng lúc "Scan lỗi" và danh sách cũ (`AutoReplyScanPanel.tsx:186-190,247-249`). Vẫn an toàn vì server kiểm lại từng hội thoại. Có thể khoá nút Gửi khi `scan.isError`. Tầng 4.

**L4 — `sender_email` khác luồng live.** Gửi bù dùng `""` (S4, giống Go) còn auto-reply live dùng `"auto-reply"` (`incoming-actions.ts:88`). Hệ quả: trên khung chat, tin gửi bù hiện như shop tự gửi từ Etsy (`message-read.ts:105-110`) và không tính vào Agent Performance (`analytics.ts:335`), trong khi tin live hiện tên "auto-reply" và có tính. Đây là quyết định của contract, ghi lại để leader xác nhận.

**L5 — Rời trang khi đang gửi thì toast "Đã dừng…" hiện ở trang mới.** Do `onConfirmSend` vẫn resolve sau unmount (`AutoReplyScanPanel.tsx:201-209`). Vô hại.

**L6 — Tin kẹt NEW/SENDING mãi sẽ chặn scan cho hội thoại đó.** S3-i tính NEW/SENDING là đã trả lời (`auto-reply-scan.ts:43,147-149`), nên nếu extension claim mà không bao giờ báo lại thì hội thoại không bao giờ được gửi bù. Đúng thiết kế, chỉ ghi lại.

**L7 — `npm run build` đang lỗi ở `/_global-error`, có sẵn từ trước** (xem bảng đầu). Cần xử lý riêng (thường do phiên bản Next/React hoặc môi trường) trước khi deploy, nếu Vercel cũng lỗi.

## Đã sửa
_Không sửa code._ Không có bug nhỏ rõ ràng ở seam nào cần sửa tại chỗ. N1 là thay đổi thiết kế.

## Sự cố môi trường trong lúc QA (đã khắc phục)
Để so build với HEAD, tôi tạo git worktree tạm `.qa_head_wt` và trỏ `node_modules` của nó (junction) về `node_modules` của repo. Turbopack build trong worktree tạo các link `.next/node_modules/{mongodb,mongoose,keyv,rimraf}-<hash>` trỏ thẳng vào `node_modules/.pnpm/...`. Khi chạy `git worktree remove --force`, git đi theo các link đó và **xoá ruột 4 package** `mongodb@6.21.0`, `mongoose@9.7.0`, `keyv@4.5.4`, `rimraf@2.7.1` trong `node_modules/.pnpm`. Đã khôi phục bằng `pnpm install --frozen-lockfile --offline` (relink 4 package từ store `D:\.pnpm-store\v10`, không tải gì, `pnpm-lock.yaml`/`package.json` không đổi). Đã kiểm lại: không còn thư mục package rỗng nào, `require('mongodb')` chạy được. Worktree đã gỡ (`git worktree list` chỉ còn repo chính), bản copy env trong worktree đã xoá. Bài học: trước khi xoá một worktree đã build bằng Turbopack, phải xoá `.next/node_modules` trước (hoặc không dùng junction).

## Ghi chú khác
- `tsconfig.tsbuildinfo` (M) là file sinh tự động, không nên commit cùng tính năng.
- Script đọc dùng cho QA (chỉ đọc): `C:\Users\admin\AppData\Local\Temp\claude\s\189866109102\scratchpad\qa_checks_ro.mjs`, `...\qa_send_proj_ro.mjs`.
