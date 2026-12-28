# 01 — Architect contract: Mera panel hiển thị ĐƠN ĐẨY LẠI (reship)

Ngày: 2026-12-28. Phạm vi: CHỈ luồng resolve Mera (`/api/mera/resolve`) + panel `MeraReceiptEditor`.
KHÔNG đụng hệ Sheet, KHÔNG đụng `getMeraOrderStatuses` (import tracking), KHÔNG đổi `/api/mera/update`.

## 0. Dữ kiện (đã xác minh prod)

`GET /api/v2/orders?q=4187445530&include_items=true` trả CẢ 2 đơn trong 1 lần gọi:

| | order_id | reship_root | reship_of | reship_seq | reship_reason | item_key |
|---|---|---|---|---|---|---|
| gốc | `DANA-4187445530` | — | — | — | — | `DANA-4187445530-5233437362` |
| reship | `DANA-4187445530-1` | `DANA-4187445530` | `DANA-4187445530` | 1 | `lỗi thiết kế` | `DANA-4187445530-1-5233437362` |

Mera model (`mera-shared/pkg/order/models.go` ~104-118): `reship_of/reship_root/reship_seq/reship_reason`
SYSTEM-managed, `omitempty`, không patch được. Reship của reship vẫn đánh số theo root (DAC-1 → DAC-2,
reship_root = DAC, reship_of = DAC-1). `ShipFamilyKey`: seq ≤ 4 chữ số.

Lý do bug hiện tại: `resolveMeraOrder` lọc `orderId.endsWith("-<receipt>") || === receipt` →
`DANA-4187445530-1` bị loại.

## 1. Type contract (ĐÃ SỬA `lib/types/mera.ts`)

Một type – bốn tầng: `resolveMeraOrder` → route `NextResponse.json(data)` (không đổi) →
`useResolveMeraOrder` cast `ResolveMeraOrderResponse` (không đổi) → `MeraReceiptEditor`.

### 1a. `MeraOrderSummary` — thêm 4 field BẮT BUỘC (không optional)

```ts
reshipSeq: number;     // reship_seq; 0 = KHÔNG phải reship
reshipRoot: string;    // reship_root; "" nếu không phải reship
reshipOf: string;      // reship_of;   "" nếu không phải reship
reshipReason: string;  // reship_reason; "" nếu không có
```

Chỉ `mapOrder` tạo `MeraOrderSummary` → điền ở đó là đủ cho resolve, update response, conflict `latest`.

### 1b. Type mới `MeraReshipOrder`

```ts
export interface MeraReshipOrder {
  order: MeraOrderSummary;   // order.reshipSeq >= 1
  items: MeraOrderItem[];    // resolve cùng bộ itemFieldKeys với đơn gốc
}
```

### 1c. `ResolveMeraOrderResponse` — thêm `reships`

```ts
export interface ResolveMeraOrderResponse {
  order: MeraOrderSummary | null;   // ĐƠN GỐC (xem ngoại lệ 1d)
  items: MeraOrderItem[];           // items đơn gốc
  columns: MeraColumn[];
  reason: MeraResolveReason;
  reships: MeraReshipOrder[];       // MỚI — LUÔN là mảng; không gồm chính `order`
}
```

- `reships` sort `order.reshipSeq` tăng; hoà → `created_at` tăng.
- Mọi nhánh return (not_configured / not_found / có đơn) PHẢI có `reships` (`[]` khi không có).
- FE vẫn đọc `resolve.data?.reships ?? []` (phòng cache/response cũ trong lúc deploy).

### 1d. Quyết định edge case: tìm thấy reship nhưng KHÔNG thấy đơn gốc

(vd đơn gốc đã `is_deleted`.) → **vẫn hiển thị**: `order` = reship có `reshipSeq` NHỎ NHẤT
(`order.reshipSeq >= 1`), `items` = items của nó, `reships` = các reship còn lại, `reason: null`.
Lý do: 3 consumer (`MeraReceiptEditor`, `OrderUpdateSidebar`, `ReceiptUpdateEditor`) gate theo
`order !== null`; giữ nguyên cách gate → không phải sửa sidebar/receipt editor. FE nhận biết qua
`order.reshipSeq > 0` để hiện badge ở header.

## 2. Task BACKEND (`backend-engineer`) — chỉ `lib/services/mera-order.ts`

Route `app/api/mera/resolve/route.ts` KHÔNG đổi (đã `NextResponse.json(data)` nguyên khối).

**B1. `mapOrder` (dòng ~231-245)** — thêm:
```ts
reshipSeq: asNumber(getPath(raw, "reship_seq")) ?? 0,
reshipRoot: firstString(raw, ["reship_root"]),
reshipOf: firstString(raw, ["reship_of"]),
reshipReason: firstString(raw, ["reship_reason"]),
```
Nếu `reship_seq` thiếu nhưng order được nhận diện là reship bằng regex (B3) → caller ghi đè
`reshipSeq` = số đuôi parse từ order_id (để sort/badge không ra 0). Làm ở resolve, không trong mapOrder
(mapOrder không biết root).

**B2. Các return sớm (dòng 344, 360)** — thêm `reships: []`.

**B3. Nhận diện reship trong `resolveMeraOrder` (dòng ~352-372)**

Gọi API giữ nguyên (1 lần `q=<receipt>&include_items=true&page_size=50`). Từ `orders` (đã loại
`is_deleted === true`):

1. `roots` = như cũ: `orderId.endsWith("-"+receipt) || orderId === receipt`. Thu hẹp store + chọn mới
   nhất NHƯ CŨ → `chosen`, `rootId = order_id(chosen)`.
2. `isReshipOf(o, rootId)`:
   - `o.order_id === rootId` → false.
   - `reship_root` khác rỗng → `reship_root === rootId` (ưu tiên field hệ thống).
   - `reship_root` rỗng → fallback regex `^<escapeRegExp(rootId)>-(\d{1,4})$` trên order_id.
3. `reshipRaws` = orders thoả `isReshipOf`. KHÔNG lọc store (reship luôn copy store của gốc).
4. **Không có root** (`roots` rỗng): tìm reship mồ côi theo receipt —
   `rootIdOf(o)` = `reship_root` nếu có, else order_id bỏ đuôi `-\d{1,4}` (chỉ khi khớp regex).
   Ứng viên = orders có `rootIdOf(o)` thoả `endsWith("-"+receipt) || === receipt` và `rootIdOf(o) !== order_id`.
   Rỗng → `not_found` như cũ. Nhiều root khác nhau → thu hẹp theo store (normalizeStore) như cũ, rồi
   chọn root của ứng viên `created_at` mới nhất; giữ các ứng viên cùng root đó. Sort seq tăng →
   phần tử đầu thành `order` (primary), còn lại vào `reships` (xem 1d).
5. `seqOf(o)` = `asNumber(reship_seq)` nếu > 0, else số đuôi regex, else 0. Sort `reshipRaws` theo
   seqOf tăng, hoà → `createdAtMs` tăng.

Gợi ý: viết helper thuần `escapeRegExp`, `reshipSuffixSeq(orderId, rootId): number | null`.

**B4. Items + columns song song (dòng ~378-389)**

Gom MỌI đơn cần items (primary + từng reship) vào 1 `Promise.all` cùng với `fetchMeraColumns`:
mỗi đơn: `items` inline (`getPath(o,"items")`) nếu không rỗng, else
`GET /api/v2/orders/:orderId/items` → `asArray(getPath(r.data,"items"))`.
Lỗi fallback items CỦA RESHIP không được kéo sập resolve → `.catch(() => [])` cho reship
(đơn gốc giữ hành vi cũ: lỗi mạng ném `MeraApiError` như hiện tại).

**B5. Map values (dòng ~394-409)**

Dùng CHUNG `orderFieldKeys`/`itemFieldKeys` (tính từ columns của project đơn primary) cho cả reship.
`reships = reshipRaws.map(r => ({ order: {...mapOrder(r, orderFieldKeys), reshipSeq: seqOf(r)}, items: rawItems.map(it => mapItem(it, itemFieldKeys)) }))`.
Return `{ order, items, columns, reason: null, reships }`.

**B6. KHÔNG sửa** `getMeraOrderStatuses` (dòng 449+), `updateMeraOrder`, `patchItem`, `patchOrder`.
PATCH reship dùng chung `/api/mera/update` với orderId/orderVersion của reship — Mera xử lý như đơn thường.
(Lưu ý: auto-split ở `patchItem` POST `/orders/<orderId>/split` với orderId do FE gửi → FE PHẢI gửi
orderId của reship cho item reship, xem F3.)

**Kiểm**: `npx tsc --noEmit` sạch; thử `GET /api/mera/resolve?store=...&receiptId=4187445530` → `reships.length === 1`,
`reships[0].order.orderId === "DANA-4187445530-1"`, `reshipSeq 1`, `reshipReason "lỗi thiết kế"`,
`reships[0].items[0].itemKey === "DANA-4187445530-1-5233437362"`.

## 3. Task FRONTEND (`frontend-engineer`) — chỉ `components/messenger/MeraItemEditor.tsx`

`lib/hooks/useMera.ts` KHÔNG đổi (queryKey `["mera-order", receiptId]`, cast `ResolveMeraOrderResponse`).
`OrderUpdateSidebar.tsx` / `ReceiptUpdateEditor.tsx` KHÔNG đổi (chỉ đọc `data.order` và `data.reason` —
đã kiểm: dòng 35/113 và 28/71; gate `order !== null` vẫn đúng nhờ quyết định 1d).

**F1. `MeraReceiptEditor` (dòng ~362-365)** — đọc thêm
`const reships = resolve.data?.reships ?? [];`. Import thêm `type MeraReshipOrder` nếu cần.

**F2. Header đếm dòng (dòng ~392-394)** — hiển thị khi `items.length > 1 || reships.length > 0`:
text = `[N dòng][ · ][M đẩy lại]`, trong đó phần "N dòng" chỉ khi `items.length > 1` (giữ hành vi cũ),
phần "M đẩy lại" chỉ khi `reships.length > 0`. Ví dụ: 1 item + 1 reship → "1 đẩy lại";
3 item + 2 reship → "3 dòng · 2 đẩy lại". (N chỉ đếm items đơn GỐC.)
Nếu `order.reshipSeq > 0` (edge 1d): thêm badge nhỏ "ĐẨY LẠI #seq" cạnh `orderCode` ở header.

**F3. Khối reship (sau danh sách item đơn gốc, trong `<div className="flex flex-col gap-2">` dòng ~435-449)**

Mỗi `r` trong `reships` (đã sort sẵn, KHÔNG sort lại) render 1 khối, key `${r.order.orderId}-${r.order.version}`:
- Hàng đầu: badge `ĐẨY LẠI #{r.order.reshipSeq}` (màu khác badge "Mera", vd warning) +
  `<CopyCode value={r.order.orderId} …/>` + nút ⤢ (`Maximize2`) mở `MeraFieldsDialog` order-scope CỦA RESHIP.
- Nếu `r.order.reshipReason` → 1 dòng `Lý do: {reshipReason}` (text-xs muted).
- Danh sách `MeraItemMatchEditor` của `r.items`, **`order={r.order}`** (bắt buộc — để PATCH gửi đúng
  `orderId`/`orderVersion` của reship và auto-split đúng đơn), key `${it.itemKey}-${it.version}`.
- `r.items.length === 0` → "Đơn đẩy lại không có item nào."
- Dialog order-scope reship: `title={r.order.orderId}`, `subtitle={"Mera · đơn đẩy lại #" + seq}`,
  `fields=MERA_ORDER_ALL_FIELDS`, `values=r.order.values`, `editableKeys=MERA_EDITABLE_ORDER_FIELD_KEYS`,
  `buildRequest = updates => ({ updates, orderId: r.order.orderId, orderVersion: r.order.version })`,
  `onSaved={() => resolve.refetch()}`. State mở dialog: lưu `orderId` của reship đang mở
  (`useState<string | null>`) hoặc tách component con `MeraReshipBlock` có state riêng — tuỳ FE, khuyến nghị
  tách component con (giống `MeraItemMatchEditor`).
- Các reship hiển thị cả khi `items.length === 0` ở đơn gốc (nhánh "Đơn không có item nào." vẫn hiện,
  rồi tới khối reship).

**F4. Không** thêm toggle ẩn/hiện, không thêm fetch, không đổi `MeraItemMatchEditor`/`MeraFieldsDialog`.

**Kiểm**: `npx tsc --noEmit`, `npx eslint components/messenger/MeraItemEditor.tsx`.

## 4. Bảng seam cho QA (`qa-integration`)

| # | Luồng | Service trả | API | Hook / queryKey | Component đọc |
|---|---|---|---|---|---|
| S1 | danh sách reship | `reships: MeraReshipOrder[]` (mọi nhánh return) | `GET /api/mera/resolve?store&receiptId` → `json(data)` nguyên | `useResolveMeraOrder` · `["mera-order", receiptId]` · cast `ResolveMeraOrderResponse` | `MeraReceiptEditor`: `resolve.data?.reships ?? []` |
| S2 | badge/seq | `order.reshipSeq` (number, 0 = gốc) | — | — | khối reship `r.order.reshipSeq`; header edge 1d `order.reshipSeq > 0` |
| S3 | lý do | `order.reshipReason` ("" nếu không) | — | — | khối reship, ẩn khi "" |
| S4 | PATCH item reship | — | `POST /api/mera/update` body `{updates,itemKey,itemVersion,orderId,orderVersion}` | `useUpdateMera` → invalidate `["mera-order"]` | `MeraItemMatchEditor` với `order={r.order}` → `orderId` = `<gốc>-<seq>`, `orderVersion` = version reship |
| S5 | PATCH order reship | — | như S4, không itemKey | như S4 | `MeraFieldsDialog` order-scope reship: `buildRequest` dùng `r.order.orderId/version` |
| S6 | values reship | `mapOrder/mapItem` cùng `orderFieldKeys/itemFieldKeys` với gốc | — | — | `MERA_FORM_FIELDS` / `MERA_ITEM_ALL_FIELDS` / `MERA_ORDER_ALL_FIELDS` đọc `values[fk]` |
| S7 | gate hiển thị | `order` = gốc, hoặc reship seq nhỏ nhất khi mất gốc | — | — | `OrderUpdateSidebar` dòng 35/92, `ReceiptUpdateEditor` dòng 28/50 gate `order` — không đổi |

### Điểm QA cần soi

1. Mọi `return` của `resolveMeraOrder` có `reships` (grep `reason:` trong hàm).
2. `MeraItemMatchEditor` của reship nhận `order={r.order}` — KHÔNG phải `order` gốc (lỗi copy-paste dễ gặp nhất; gửi sai → 409 version hoặc split nhầm đơn gốc).
3. Nhận diện: `reship_root` có giá trị thì KHÔNG dùng regex; regex escape `rootId` (prefix có thể chứa ký tự đặc biệt, vd `#`); `\d{1,4}` neo `^…$`.
4. Đơn gốc không bị lọt vào `reships`; reship không bị chọn làm `chosen` khi có gốc (filter `endsWith("-"+receipt)` vẫn loại `…-1`).
5. Sort seq tăng; reship-of-reship (`reship_of` ≠ root) vẫn nằm trong `reships` vì `reship_root` = root.
6. Lỗi fallback items reship → reship vẫn hiện với `items: []`, resolve không 5xx.
7. Header đếm theo F2 (N chỉ đếm items gốc).
8. `tsc` sạch: `MeraOrderSummary` thêm field bắt buộc — chỉ `mapOrder` tạo object này (đã grep).
9. Prod mẫu: receipt `4187445530` → 1 reship `DANA-4187445530-1`, seq 1, lý do "lỗi thiết kế".
