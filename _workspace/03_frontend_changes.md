# 03 — Frontend: Scan auto reply

Ngày: 2026-12-11 · Contract: `_workspace/01_architect_contract.md` §5 · Type: `lib/types/auto-reply-scan.ts` (không đổi).

## File

| File | Loại | Ghi chú |
|---|---|---|
| `lib/hooks/useAutoReplyScan.ts` | mới (F1) | `useAutoReplyScan()`; export `AUTO_REPLY_SCAN_QUERY_KEY = ["auto-replies","scan"]` |
| `lib/hooks/useAutoReplyResend.ts` | mới (F2) | `useAutoReplyResend()` → `{ ...AutoReplyResendRunState, start(items), stop(), reset() }` |
| `components/auto-replies/AutoReplyScanPanel.tsx` | mới (F3) | `"use client"` |
| `components/ui/alert-dialog.tsx` | mới (phụ trợ) | shadcn AlertDialog style base-nova trên `@base-ui/react/alert-dialog` (dep có sẵn). Repo chưa có dialog trong `components/ui`; cần cho bước xác nhận (không dùng `window.confirm`). |
| `app/auto-replies/page.tsx` | sửa (F4) | +1 import, chèn `<AutoReplyScanPanel />` giữa đoạn mô tả và form tạo mới. CRUD không đổi. |

## Hook

### `useAutoReplyScan()`
- `useQuery({ queryKey: ["auto-replies","scan"], enabled: false, staleTime: 0, retry: false })`
- `GET /api/auto-replies/scan` → `as AutoReplyScanResponse`. `!res.ok` → `throw new Error(body.error ?? "Lỗi <status>")`.

### `useAutoReplyResend()`
- `start(items: AutoReplyScanItem[])`: tuần tự theo thứ tự `items` (server đã sắp systemMessageDate tăng dần).
  - POST `/api/auto-replies/scan/send` body `AutoReplyResendRequest` `{ conversationId }` → `as AutoReplyResendResult`, switch `outcome`.
  - `skipped` → state `skipped`, sang tin kế NGAY (không nghỉ).
  - `failed` → state `failed`, dừng `send_failed` (detail = `reason`).
  - `sent` → state `waiting`, poll `GET /v1/messages/status/{messageId}` mỗi `AUTO_REPLY_RESEND_POLL_MS` → `as MessageStatusSnapshot`:
    - `status === "DONE"` hoặc **HTTP 404** → `done`, sent++.
    - `FAILED` / `CANCELLED` → `failed`, dừng `message_failed` (detail = status).
    - HTTP lỗi khác 404 / lỗi mạng → **không** coi là DONE, thử tiếp tới timeout (ghi vào detail).
    - quá `AUTO_REPLY_RESEND_TIMEOUT_MS` → dừng `timeout` (state giữ `waiting` → UI "Chưa xác nhận").
  - HTTP lỗi / lỗi mạng ở POST → state `failed`, dừng `http_error` (detail = `HTTP <status>: <error>`).
  - Sau tin `done` → nghỉ `AUTO_REPLY_RESEND_GAP_MS` (bỏ qua nếu là tin cuối).
  - Trả Promise state cuối (component dùng để toast).
- `stop()`: cờ ref + đánh thức sleep đang chờ → dừng ngay khi đang nghỉ/poll; nếu đang chờ POST thì dừng ngay sau POST. Không huỷ tin đã tạo (state giữ `waiting`, `stoppedAt` = hội thoại đó).
- Unmount → set cờ dừng, không setState nữa. Không fetch trong useEffect (effect chỉ để guard mount).
- State thêm 1 field ngoài contract: `finished: boolean` (đi hết danh sách không dừng) — chỉ là state FE, không chạm shape API.

## Field component đọc (cho QA so khớp)

- `AutoReplyScanResponse`: `scannedAt`, `windowDays`, `total`, `truncated`, `byShop[].{shopName,count}`, `byRule[].{ruleId,ruleTrigger,count}`, `items[]`.
- `AutoReplyScanItem`: `conversationId` (key, link `/messages/{id}` mở tab mới, body POST), `shopName` ("" → "Không rõ shop"), `systemMessage` (line-clamp-2), `systemMessageDate` (**×1000**, vi-VN), `matchedTrigger`, `ruleTrigger`, `failedAttempts` (>0 → badge "đã FAILED n lần"). Không đọc `ruleId`, `reply` của item.
- `AutoReplyResendResult`: `outcome`; `messageId` (khi sent); `reason` (skipped → `skipReasonLabel`, failed → `failReasonLabel`).
- `MessageStatusSnapshot`: `status`.
- Map reason: `skipReasonLabel` phủ đủ 5 mã `AutoReplyResendSkipReason`, `failReasonLabel` phủ 2 mã `AutoReplyResendFailReason`, `stopReasonText` phủ 5 mã `AutoReplyResendStopReason`, `ItemStatus` phủ 6 `AutoReplyResendItemState` — tất cả switch có nhánh `never` (exhaustive, TS báo nếu union đổi).

## UI

- Nút "Scan auto reply" (khoá khi đang scan/gửi; bấm = reset kết quả gửi cũ + refetch).
- Nút "Gửi N tin" chỉ bật khi có items, không đang scan, không đang gửi → AlertDialog xác nhận ghi rõ số tin, gap ~3s, dừng khi lỗi, giữ trang mở.
- Khi chạy: thanh tiến độ `index/items.length`, "đã gửi / bỏ qua", nút "Dừng" (→ "Đang dừng…"), trạng thái từng dòng.
- Khi dừng: hộp lý do (đỏ nếu lỗi, xám nếu user dừng) + link hội thoại gây dừng; dòng đó tô nền đỏ nhạt. Xong hết: hộp xanh + toast.
- Link hội thoại mở tab mới để không rời trang (rời trang = unmount = vòng gửi dừng).

## Kiểm tra

- `npx tsc --noEmit` → exit 0 (đã có cả file backend `app/api/auto-replies/scan/**`).
- Repo không có `eslint.config.*` → không chạy được eslint.
- KHÔNG chạy app / không gọi endpoint send.

## Lệch contract

- Không lệch shape API. `start(items)` nhận items qua tham số (contract ghi "input items") thay vì tham số hook — tránh gán ref trong render.
- Thêm `finished` vào state FE và `reset()`; thêm `components/ui/alert-dialog.tsx`.
