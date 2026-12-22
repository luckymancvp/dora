"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { jsonFetch } from "@/lib/hooks/useSheets";
import {
  INACTIVE_SHOPS_CACHE_TTL_MS,
  type ShopSettingPatchBody,
  type ShopSettingPatchResponse,
  type ShopSettingsListResponse,
} from "@/lib/types/shop-settings";

const KEY = ["shop-settings"] as const;

/** Danh sách shop trên trang Cài đặt — GỒM CẢ shop inactive (để bật lại). Server đã sort sẵn. */
export function useShopSettings() {
  return useQuery({
    queryKey: KEY,
    queryFn: () =>
      jsonFetch<ShopSettingsListResponse>("/api/shop-settings").then((d) => d.shops),
  });
}

/**
 * Bật/tắt active 1 shop (chung cả team). Thành công ⇒ invalidate theo prefix mọi số liệu bị ảnh hưởng:
 * Cài đặt, Dashboard (["analytics", …]), Inbox/Board (["conversations", …]), đếm tag, bộ lọc shop.
 * Không merge response vào cache (giữ đúng thứ tự sort của server).
 */
export function useSetShopActive() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, active }: { userId: number } & ShopSettingPatchBody) =>
      jsonFetch<ShopSettingPatchResponse>(`/api/shop-settings/${userId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ active } satisfies ShopSettingPatchBody),
      }),
    onSuccess: () => {
      const invalidateData = () => {
        void qc.invalidateQueries({ queryKey: ["analytics"] });
        void qc.invalidateQueries({ queryKey: ["conversations"] });
        void qc.invalidateQueries({ queryKey: ["tag-stats"] });
        void qc.invalidateQueries({ queryKey: ["shops"] }); // phủ cả ["shops", "active"]
      };
      invalidateData();
      // Instance server khác còn cache inactive cũ tối đa TTL → tải lại lần 2 sau TTL để chắc chắn đúng.
      setTimeout(invalidateData, INACTIVE_SHOPS_CACHE_TTL_MS + 1_000);
      // Trả promise ⇒ mutateAsync chờ danh sách Cài đặt tải lại xong (công tắc không nháy về trạng thái cũ).
      return qc.invalidateQueries({ queryKey: KEY });
    },
  });
}
