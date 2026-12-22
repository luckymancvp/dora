# 03 — Frontend: Shop inactive

Ngày: 2026-12-21 · Contract: `_workspace/01_architect_contract.md` §4 (F1–F3) · Type: `lib/types/shop-settings.ts` (không đổi).

## File

| File | Thay đổi |
|---|---|
| `lib/hooks/useShopSettings.ts` (mới) | `useShopSettings()`, `useSetShopActive()` |
| `lib/hooks/useShops.ts` | thêm `useActiveShops()`; `useShops()` giữ nguyên |
| `components/messenger/ShopFilter.tsx` | `useShops()` → `useActiveShops()` (chỉ import + 1 dòng) |
| `components/settings/ShopSettingsManager.tsx` (mới) | khu "Shop" trên trang Cài đặt |
| `app/settings/page.tsx` | import + `<ShopSettingsManager />` sau `<OrderStatusManager />` |

## Hook

| Hook | queryKey | Endpoint | Type cast | Tuỳ chọn |
|---|---|---|---|---|
| `useShopSettings` | `["shop-settings"]` | `GET /api/shop-settings` | `jsonFetch<ShopSettingsListResponse>` → `d.shops` (`ShopSettingDTO[]`) | không refetchInterval |
| `useSetShopActive` | mutation | `PATCH /api/shop-settings/:userId` body `{active}` (`ShopSettingPatchBody`) | `jsonFetch<ShopSettingPatchResponse>` | onSuccess invalidate 5 prefix ↓; không merge cache |
| `useActiveShops` | `["shops","active"]` | `GET /api/shops?activeOnly=1` | `{ shops: ShopItem[] }` | `refetchInterval 15_000`, `staleTime 10_000` (y `useShops`) |

### Prefix invalidate (đã đối chiếu key thực tế)

| Prefix | Key thực tế bị phủ | Nơi định nghĩa |
|---|---|---|
| `["shop-settings"]` | `["shop-settings"]` | `lib/hooks/useShopSettings.ts` |
| `["analytics"]` | `["analytics","overview",f]`, `["analytics","shops",f]`, `["analytics","agents",f]`, `["analytics","ai-effectiveness",f]`, `["analytics","tags",f]`, `["analytics","completed",f,scope]` | `lib/hooks/useAnalytics.ts:35,43,51,60,69,77` (`completedConversationsKey`, dùng bằng `fetchQuery` ở `components/dashboard/useOpenCompleted.ts:39`) |
| `["conversations"]` | `["conversations", filters]` (Inbox + `/board`) | `lib/hooks/useConversations.ts:41` |
| `["tag-stats"]` | `["tag-stats", shopIds]` | `lib/hooks/useTags.ts:77` |
| `["shops"]` | `["shops"]`, `["shops","active"]` | `lib/hooks/useShops.ts` |

## Field component đọc

- `ShopSettingsManager` (`ShopSettingDTO`): `userId`, `shopName`, `avatar`, `online`, `active`, `updatedBy`, `updatedAt` (2 field cuối chỉ làm tooltip `title` của dòng). Response PATCH: `shop.shopName`, `shop.userId`, `shop.active` (chỉ để toast).
- `ShopFilter` (`ShopItem`): `userId`, `shopName`, `avatar`, `online` — không đổi.

## UI

- Tiêu đề "Shop" + mô tả đúng chữ contract. Dòng: avatar + `initials` + chấm online (khuôn ShopFilter), `shopName || #userId`, nhãn Active/Inactive, công tắc `<button role="switch" aria-checked>` Tailwind (không thêm dependency). Dòng inactive mờ nhẹ.
- Pending: chỉ disable + spinner dòng có `mutation.variables.userId === userId && isPending`.
- Thành công → `toast.success("<tên>: Active|Inactive")`; lỗi → `toast.error("<tên>: <ApiError.message>")` (sonner, đã mount trong `components/providers.tsx`).
- Query: loading "Đang tải…", lỗi hiện message, rỗng "Chưa có shop nào." (khuôn OrderStatusManager).

## Kiểm tra

- `npx tsc --noEmit -p .` sạch (tại thời điểm chạy, kể cả file backend).
- Repo không có `eslint.config.*` → không chạy lint.

## Lệch contract

Không có. Type contract đủ cho FE, không cần field mới.
