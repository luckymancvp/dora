# 04 — QA Integration: Mera panel hiển thị ĐƠN ĐẨY LẠI (reship)

Ngày: 2026-12-28. Phạm vi: `lib/types/mera.ts`, `lib/services/mera-order.ts`, `components/messenger/MeraItemEditor.tsx`
(+ consumer không đổi: `app/api/mera/resolve|update/route.ts`, `lib/hooks/useMera.ts`,
`components/messenger/ReceiptUpdateEditor.tsx`, `components/orders/OrderUpdateSidebar.tsx`).

## Kết luận

**Không có finding chặn merge. Không sửa code.** 1 finding "nên sửa" (FE, key remount), 4 lưu ý.

- `npx tsc --noEmit -p .` → exit 0, sạch.
- `npm run build` → exit 0 (Next build hoàn tất, đủ route).
- ESLint: repo không có `eslint.config.*` → không chạy (như báo cáo FE).
- Prod (CHỈ GET — fetch bị chặn mọi method ≠ GET): transpile service hiện tại rồi resolve 18 receipt thật có reship,
  tất cả đúng (xem §3).

## 1. So khớp 4 tầng

| Seam | Service (1) | Route (2) | Hook (3) | Component (4) | Kết quả |
|---|---|---|---|---|---|
| S1 reships | `reships` có ở cả 3 return: `mera-order.ts:410` (not_configured), `:462` (not_found), `:523-529` (có đơn) | `resolve/route.ts:15-20` `json(data)` nguyên khối, không lọc | `useMera.ts:22-25` cast `ResolveMeraOrderResponse` (import từ `lib/types`), key `["mera-order", receiptId]` | `MeraItemEditor.tsx:447` `resolve.data?.reships ?? []` | Khớp |
| S2 reshipSeq | `mapOrder` `:248` + ghi đè `seqOf` `:514`, `:518` | — | — | `:382` badge block, `:481` badge header (edge 1d), `:414` subtitle dialog | Khớp |
| S3 reshipReason | `:251` `firstString` ("" khi thiếu) | — | — | `:393-395` ẩn khi "" | Khớp (prod: `DAC-4261581877-2` reason "" → ẩn đúng) |
| S4 PATCH item reship | — | `update/route.ts:30` bắt buộc orderId/orderVersion | `useUpdateMera` invalidate `["mera-order"]` | `:399-405` `order={order}` với `order = reship.order` (`:376`) → `:221-227` `mutateAsync({orderId: order.orderId, orderVersion: order.version})`; dialog item `:337-343` cũng dùng `order` đó | **Đúng orderId/version của reship** (không phải gốc). Auto-split `patchItem` POST `/orders/<orderId>/split` với orderId reship → split đúng đơn |
| S5 PATCH order reship | — | như S4 | như S4 | `:418-422` `buildRequest` = `order.orderId/order.version` của reship | Đúng |
| S6 values | reship dùng chung `orderFieldKeys/itemFieldKeys` của primary `:514-520` | — | — | `MERA_FORM_FIELDS`/`MERA_ITEM_ALL_FIELDS`/`MERA_ORDER_ALL_FIELDS` đọc `values[fk]` | Khớp (prod: `values.status` = "TRACKING" có ở item reship) |
| S7 gate | `order` = gốc; mất gốc → reship seq nhỏ nhất | — | — | `ReceiptUpdateEditor.tsx:28,50`, `OrderUpdateSidebar.tsx:35,92` chỉ đọc `data.order`/`data.reason` | Không vỡ (tsc + build sạch) |

Update response / 409: `patchOrder` → `mapOrder` (`:782`) và `latest: mapOrder(...)` (`:786`) → có đủ 4 field mới
(mapOrder luôn điền). FE chỉ đọc `res.splitApplied` và `ApiError.code`, không đọc `order`/`latest` → không phụ thuộc.

## 2. Đánh giá rule backend thêm ngoài contract

"Đơn có `reship_root` không bao giờ là ứng viên gốc" (`mera-order.ts:441-443`) — **ĐÚNG**.
Bằng chứng nguồn Mera: `mera-fulfill-backend/internal/services/reship_order_service.go:328-331` chỉ gán
`ReshipOf/ReshipRoot/ReshipSeq/ReshipReason` trên ĐƠN MỚI tạo; đơn gốc không bị ghi; model `omitempty`
(`mera-shared/pkg/order/models.go:77`). `resolveRoot` (`:396-418`) cũng coi `src.ReshipRoot != ""` là reship.
Prod: mọi đơn gốc trong 18 receipt quét có `reship_root = null`. Rule chỉ có tác dụng với receipt ≤4 chữ số
(không phải Etsy thật) → không ảnh hưởng luồng thật, chặn đúng ca `q=1` khớp nhầm `…-1`.

Legacy hand-made reship (`DAC-…-1` không có `reship_*`, Mera nói rõ có tồn tại — `reship_order_service.go:94-99`)
được bắt bằng regex fallback `isReshipOf`/`rootIdOf`; không thể bị chọn làm gốc vì `endsWith("-"+receipt)` loại `…-<receipt>-1`.

## 3. Kiểm chứng prod (GET-only)

Script: `C:\Users\admin\AppData\Local\Temp\claude\s\330421916688\scratchpad\qa-reship\scan.mjs`, `one.mjs`
(dùng bản transpile `...\scratchpad\mera-reship\mera-order.mjs` build lại từ source hiện tại).

- Quét 1000 đơn mới nhất → 57 đơn reship (đều có `reship_root`), resolve 15 receipt: tất cả `order` = gốc
  (`reshipSeq 0`), `reships` đúng, item_key dạng `<gốc>-<seq>-<line>`.
- Reship-của-reship: `4261581877` → reships `[-1 (seq1, of gốc), -2 (seq2, of -1)]`, sort đúng, cả 2 nằm trong `reships`.
- Nhiều reship: `4278627992`, `4234778302` → `[-1, -2]` đúng thứ tự, version riêng từng reship (vd -2 version 4).
- `4187445530` → `DANA-4187445530-1`, seq 1, "lỗi thiết kế" (QA điểm 9). Không reship `4295549539` → `reships []`.
  `receiptId=1` → `not_found`, `reships []`.
- Edge 1d / legacy / fallback items: script `sim.mjs` của backend (mô phỏng trong bộ nhớ) — đã xem logic, khớp contract.

## 4. Findings

### QA-1 · nên sửa · FE · S4/S5 remount
- **Tầng:** 4 (component). **Bằng chứng:** `components/messenger/MeraItemEditor.tsx:542`
  `key={`${r.order.orderId}-${r.order.version}`}` (theo contract F3).
- **Vấn đề:** key block reship gồm `order.version` → mỗi lần version đơn reship tăng (lưu dialog order-scope reship,
  auto-split khi sửa item, hoặc thay đổi nền rồi refetch khi focus lại tab) **toàn bộ item editor trong reship remount**
  → mất draft chưa lưu ở các item khác cùng reship và đóng dialog item đang mở. Đơn gốc KHÔNG như vậy: item gốc chỉ key
  theo version item (`:530`), `order` truyền qua prop nên save luôn đọc version mới — không cần remount.
  Phụ: key block và key item gốc cùng là `<x>-<version>` trong một list; item_key legacy dạng `<order>-<ordinal>`
  (Mera `reshipItemKey` fallback) có thể trùng key block (rất hiếm).
- **Sửa gợi ý (1 dòng):** `key={`reship:${r.order.orderId}`}`. An toàn: `MeraReshipBlock` chỉ có state `dialogOpen`;
  dialog order-scope tự đóng sau lưu/conflict; item editor vẫn remount theo version item như đơn gốc.
- Không chặn merge (mất draft chỉ ở ca hiếm, cùng loại rủi ro đang có với key version item).

### QA-2 · lưu ý · FE · edge 1d
`MeraItemEditor.tsx:481` — khi mất gốc, `order` là reship: header có badge "ĐẨY LẠI #seq" nhưng **lý do**
(`order.reshipReason`) của chính đơn đó không hiển thị ở đâu (khối "Lý do" chỉ render trong `MeraReshipBlock`).
Contract không yêu cầu; có thể thêm 1 dòng "Lý do: …" đầu body nếu muốn. Hiển thị còn lại hợp lý
(item của primary gửi đúng orderId reship qua `order={order}` `:532`; countLabel đếm reship còn lại).

### QA-3 · lưu ý · ngoài phạm vi · S7
`ReceiptUpdateEditor.tsx:34-36`, `OrderUpdateSidebar.tsx:83-84`: Sheet có match → chỉ render Sheet, panel Mera
(kèm reship) không hiện. Hành vi có sẵn, contract loại Sheet. Nếu shop vừa dùng Sheet vừa có reship trên Mera thì
user không thấy reship ở các màn này.

### QA-4 · lưu ý · BE · update response
`patchOrder` (`mera-order.ts:782,786`) dùng `mapOrder` thuần → với reship legacy thiếu `reship_seq`, `order.reshipSeq`
trong response update/409 là 0 (không ghi đè `seqOf` như resolve). Không consumer nào đọc → không phải bug; ghi để biết.

### QA-5 · lưu ý · có sẵn
Lưu thành công → `useUpdateMera.onSuccess` invalidate `["mera-order"]` + `onSaved` gọi `resolve.refetch()` → 2 lệnh
fetch (TanStack dedupe phần lớn). Có từ trước, không do tính năng này.

## 5. Đã sửa
Không sửa file nào (không có finding chặn merge).
