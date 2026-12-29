# 02 — Backend: Mera resolve trả ĐƠN ĐẨY LẠI (reship)

File duy nhất sửa: `lib/services/mera-order.ts`. Route/hook/type không đổi (type đã có sẵn trong `lib/types/mera.ts`).

## Endpoint (không đổi)
`GET /api/mera/resolve?store=<store>&receiptId=<receipt>` → `ResolveMeraOrderResponse` (nguyên khối `NextResponse.json`).
Nguồn: Mera fulfill API (không Mongo). Gọi: 1x `GET /api/v2/orders?q=<receipt>&include_items=true&page_size=50`,
`GET /api/v1/projects/:projectId/order-table-columns` (cache 5'), fallback `GET /api/v2/orders/:orderId/items` khi item inline rỗng.

## Thay đổi
- **B1 `mapOrder`**: thêm `reshipSeq` (`reship_seq` ?? 0), `reshipRoot`, `reshipOf`, `reshipReason` ("" khi thiếu).
- **B2**: mọi return (`not_configured`, `not_found`, có đơn) đều có `reships` (`[]` khi không có).
- **B3 nhận diện** (helper thuần): `escapeRegExp`, `reshipSuffixSeq(orderId, rootId)` (regex `^<root>-(\d{1,4})$`),
  `isReshipOf` (ưu tiên `reship_root`, chỉ fallback regex khi thiếu), `rootIdOf`, `seqOf`, `sortReships` (seq tăng, hoà → created_at tăng).
  - Có gốc: chọn gốc như cũ (store narrow + mới nhất), `reships` = mọi đơn `isReshipOf(o, rootId)` — KHÔNG lọc store.
  - Không thấy gốc: gom reship mồ côi theo `rootIdOf(o)` khớp receipt → seq nhỏ nhất thành `order`, còn lại vào `reships` (contract 1d).
  - `order.reshipSeq` và `reships[i].order.reshipSeq` ghi đè bằng `seqOf` (payload cũ thiếu `reship_seq` vẫn ra số đuôi).
  - **Chốt thêm (lệch nhỏ so với "roots như cũ")**: đơn có `reship_root` không bao giờ là ứng viên gốc. Lý do: receipt ngắn
    (vd `q=1`) khớp nhầm `…-1` qua `endsWith` — đã tái hiện trên prod (trả `DAC-4252546312-1` làm order). Receipt Etsy thật
    10 số nên không ảnh hưởng luồng thật; chỉ đảm bảo QA điểm 4.
- **B4**: `Promise.all([columns, items gốc, Promise.all(items từng reship .catch(() => []))])`. Lỗi items gốc giữ hành vi cũ (ném MeraApiError).
- **B5**: reship dùng chung `orderFieldKeys`/`itemFieldKeys` của đơn primary.
- **B6**: không đụng `getMeraOrderStatuses`, `updateMeraOrder`, `patchItem`, `patchOrder`.

## Shape thật (prod, receipt 4187445530)
```
order:   { orderId: "DANA-4187445530", reshipSeq: 0, reshipRoot: "", reshipReason: "", ... }
items:   ["DANA-4187445530-5233437362"]
reships: [{ order: { orderId: "DANA-4187445530-1", reshipSeq: 1, reshipRoot: "DANA-4187445530",
                     reshipOf: "DANA-4187445530", reshipReason: "lỗi thiết kế", version: 1 },
            items: ["DANA-4187445530-1-5233437362"] (status TRACKING) }]
```
Receipt không reship (4295549539) → `order DAC-4295549539`, `reships: []`. Receipt không tồn tại → `not_found`, `reships: []`.

## Kiểm
- `npx tsc --noEmit -p .`: sạch.
- Chạy service thật (transpile ra scratchpad, fetch bị chặn mọi method ≠ GET) với prod: đúng như trên.
- Mô phỏng trên dữ liệu prod (sửa response trong bộ nhớ): gốc bị xoá → `order = DANA-4187445530-1` (seq 1), `reships []`;
  payload cũ thiếu `reship_*` → regex vẫn ra seq 1; reship không có item inline → fallback GET items đúng.
