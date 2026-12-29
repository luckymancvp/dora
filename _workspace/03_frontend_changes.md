# 03 — Frontend: Mera panel hiển thị ĐƠN ĐẨY LẠI (reship)

File sửa duy nhất: `components/messenger/MeraItemEditor.tsx`. Hook `lib/hooks/useMera.ts` KHÔNG đổi.

## Hook / queryKey / type
- `useResolveMeraOrder` · queryKey `["mera-order", receiptId]` · cast `ResolveMeraOrderResponse` (không đổi).
- Type mới tiêu thụ: `MeraReshipOrder` (import type từ `@/lib/types/mera`).

## Thay đổi
- F1 `MeraReceiptEditor`: `const reships = resolve.data?.reships ?? [];`
- F2 header: `countLabel` = ["N dòng" khi items.length > 1, "M đẩy lại" khi reships.length > 0].join(" · ").
  Edge 1d: `order.reshipSeq > 0` → `ReshipBadge` ("ĐẨY LẠI #seq") trước `CopyCode orderCode`.
- F3 component con `MeraReshipBlock` (state dialog riêng), render sau danh sách item gốc + dòng
  "Đơn không có item nào." (nên vẫn hiện khi đơn gốc 0 item). Key `${r.order.orderId}-${r.order.version}`,
  không sort lại. Gồm: `ReshipBadge` + `CopyCode r.order.orderId` + nút ⤢ mở `MeraFieldsDialog` order-scope
  (title orderId, subtitle `Mera · đơn đẩy lại #seq`, MERA_ORDER_ALL_FIELDS, MERA_EDITABLE_ORDER_FIELD_KEYS,
  buildRequest `{updates, orderId: r.order.orderId, orderVersion: r.order.version}`, onSaved refetch);
  "Lý do: …" khi `reshipReason` khác rỗng; `MeraItemMatchEditor` key `${itemKey}-${version}` với
  **`order={r.order}`**; rỗng → "Đơn đẩy lại không có item nào."
- Style: badge reship `bg-warning/15 text-warning-foreground` (badge Mera giữ `bg-primary/10`), khối
  reship viền `border-dashed border-warning/50`.
- F4: không toggle, không fetch mới, không đổi `MeraItemMatchEditor` / `MeraFieldsDialog`.

## Field component đọc từ response
- `data.reships` (`?? []`), `data.order`, `data.items`, `data.reason` (như cũ)
- `order.reshipSeq` (header edge 1d)
- `r.order.orderId`, `r.order.version`, `r.order.reshipSeq`, `r.order.reshipReason`, `r.order.values`
- `r.items[]` → `itemKey`, `version`, `values` (qua MeraItemMatchEditor như item gốc)

## Kiểm
- `npx tsc --noEmit -p .`: chỉ 3 lỗi ở `lib/services/mera-order.ts` (thiếu `reships` ở các return — backend đang sửa). File FE sạch.
- `npx eslint`: repo không có `eslint.config.*` → không chạy được (không phải lỗi của thay đổi này).
