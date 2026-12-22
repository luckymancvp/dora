"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { useSetShopActive, useShopSettings } from "@/lib/hooks/useShopSettings";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { initials } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { ShopSettingDTO } from "@/lib/types/shop-settings";

/** Tooltip "ai đổi lúc nào" — chỉ khi đã từng đổi (có doc). */
function auditTitle(s: ShopSettingDTO): string | undefined {
  if (!s.updatedBy && !s.updatedAt) return undefined;
  const at = s.updatedAt ? new Date(s.updatedAt).toLocaleString("vi-VN") : "";
  return `Đổi lần cuối${s.updatedBy ? ` bởi ${s.updatedBy}` : ""}${at ? ` lúc ${at}` : ""}`;
}

function ShopRow({
  s,
  pending,
  onToggle,
}: {
  s: ShopSettingDTO;
  pending: boolean;
  onToggle: () => void;
}) {
  const label = s.shopName || `#${s.userId}`;
  return (
    <li className="flex items-center gap-2.5 px-3 py-2.5" title={auditTitle(s)}>
      <div className={cn("relative shrink-0", !s.active && "opacity-50")}>
        <Avatar className="h-8 w-8">
          {s.avatar ? <AvatarImage src={s.avatar} alt={s.shopName} /> : null}
          <AvatarFallback className="bg-accent text-[10px] font-bold text-primary">
            {initials(s.shopName)}
          </AvatarFallback>
        </Avatar>
        <span
          className={cn(
            "absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full border-2 border-card",
            s.online ? "bg-success" : "bg-input-strong",
          )}
          title={s.online ? "Online" : "Offline"}
        />
      </div>
      <div className={cn("min-w-0 flex-1", !s.active && "opacity-60")}>
        <div className="truncate text-sm font-semibold text-foreground">{label}</div>
        <div className={cn("text-xs", s.active ? "text-success" : "text-muted-foreground")}>
          {s.active ? "Active" : "Inactive"}
        </div>
      </div>
      {pending && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" />}
      {/* Công tắc tự dựng (repo chưa có components/ui/switch). */}
      <button
        type="button"
        role="switch"
        aria-checked={s.active}
        aria-label={`${s.active ? "Tắt" : "Bật"} shop ${label}`}
        disabled={pending}
        onClick={onToggle}
        className={cn(
          "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60",
          s.active ? "bg-primary" : "bg-input-strong",
        )}
      >
        <span
          className={cn(
            "inline-block h-4 w-4 rounded-full bg-white shadow transition-transform",
            s.active ? "translate-x-[18px]" : "translate-x-0.5",
          )}
        />
      </button>
    </li>
  );
}

export function ShopSettingsManager() {
  const query = useShopSettings();
  const setActive = useSetShopActive();
  const shops = query.data ?? [];
  // Theo dõi pending THEO TỪNG shop: bấm nhiều shop liên tiếp thì mỗi dòng giữ spinner/toast riêng
  // (callback của mutate() và `variables` chỉ giữ lần gọi cuối nên không dùng được).
  const [pendingIds, setPendingIds] = useState<ReadonlySet<number>>(() => new Set());

  const toggle = async (s: ShopSettingDTO) => {
    const label = s.shopName || `#${s.userId}`;
    setPendingIds((prev) => new Set(prev).add(s.userId));
    try {
      const { shop } = await setActive.mutateAsync({ userId: s.userId, active: !s.active });
      toast.success(`${shop.shopName || `#${shop.userId}`}: ${shop.active ? "Active" : "Inactive"}`);
    } catch (e) {
      toast.error(`${label}: ${e instanceof Error ? e.message : "Lỗi không xác định"}`);
    } finally {
      setPendingIds((prev) => {
        const next = new Set(prev);
        next.delete(s.userId);
        return next;
      });
    }
  };

  return (
    <div className="mt-8">
      <h2 className="mb-1 text-base font-semibold text-foreground">Shop</h2>
      <p className="mb-3 text-sm text-muted-foreground">
        Shop tắt (Inactive) sẽ không tính vào Dashboard và bị ẩn khỏi Inbox. Áp dụng cho cả team.
      </p>

      {query.isLoading ? (
        <p className="py-6 text-center text-sm text-muted-foreground">Đang tải…</p>
      ) : query.isError ? (
        <p className="py-6 text-center text-sm text-destructive">
          {query.error instanceof Error ? query.error.message : "Không tải được danh sách shop."}
        </p>
      ) : shops.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">Chưa có shop nào.</p>
      ) : (
        <ul className="divide-y divide-border rounded-2xl border border-border">
          {shops.map((s) => (
            <ShopRow
              key={s.userId}
              s={s}
              pending={pendingIds.has(s.userId)}
              onToggle={() => void toggle(s)}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
