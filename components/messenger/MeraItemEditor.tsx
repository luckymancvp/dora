"use client";

import { useState } from "react";
import { toast } from "sonner";
import { ChevronDown, Loader2, Maximize2, RefreshCw, Save, X } from "lucide-react";
import {
  useMeraStatuses,
  useResolveMeraOrder,
  useUpdateMera,
} from "@/lib/hooks/useMera";
import { ApiError } from "@/lib/hooks/useSheets";
import {
  MERA_EDITABLE_ITEM_FIELD_KEYS,
  MERA_EDITABLE_ORDER_FIELD_KEYS,
  MERA_FORM_FIELDS,
  MERA_ITEM_ALL_FIELDS,
  MERA_ORDER_ALL_FIELDS,
  MERA_STATUS_OPTIONS,
  type MeraOrderItem,
  type MeraOrderSummary,
  type MeraReshipOrder,
  type MeraUpdateRequest,
} from "@/lib/types/mera";
import { CopyCode, FieldInput } from "@/components/messenger/field-editors";

/** Thông báo lỗi lưu Mera (toast) — tách riêng version_conflict để refetch/remount. */
function meraSaveError(e: unknown, onConflict: () => void) {
  if (e instanceof ApiError && e.code === "version_conflict") {
    toast.error("Dữ liệu đã bị sửa bởi người khác — đã tải lại dữ liệu mới");
    onConflict();
    return;
  }
  if (e instanceof ApiError && e.code === "mera_not_configured") {
    toast.error("Chưa cấu hình Mera API.");
    return;
  }
  if (e instanceof ApiError && e.code === "mera_unavailable") {
    toast.error("Không kết nối được Mera.");
    return;
  }
  toast.error(`Cập nhật Mera thất bại: ${e instanceof Error ? e.message : "lỗi không rõ"}`);
}

/**
 * Popup sửa TOÀN BỘ field của 1 scope Mera (item hoặc order) — như popup Sheet.
 * Field ngoài whitelist patch của scope (`editableKeys`) → chỉ đọc. `buildRequest` gắn khoá +
 * version đúng scope vào body (item: itemKey/itemVersion; order: chỉ orderId/orderVersion).
 */
function MeraFieldsDialog({
  title,
  subtitle,
  fields,
  values,
  editableKeys,
  buildRequest,
  statusOptions,
  onClose,
  onSaved,
}: {
  title: string;
  subtitle: string;
  fields: readonly { label: string; fieldKey: string }[];
  values: Record<string, string>;
  editableKeys: readonly string[];
  buildRequest: (updates: Record<string, string>) => MeraUpdateRequest;
  statusOptions: string[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields.map((f) => [f.fieldKey, values[f.fieldKey] ?? ""])),
  );
  const update = useUpdateMera();
  const isEditable = (fk: string) => editableKeys.includes(fk);

  const dirty = fields.filter(
    (f) => isEditable(f.fieldKey) && (draft[f.fieldKey] ?? "") !== (values[f.fieldKey] ?? ""),
  );

  const save = async () => {
    if (dirty.length === 0) {
      onClose();
      return;
    }
    const updates = Object.fromEntries(dirty.map((f) => [f.fieldKey, draft[f.fieldKey] ?? ""]));
    try {
      const res = await update.mutateAsync(buildRequest(updates));
      toast.success(
        `Cập nhật Mera thành công (${dirty.length} trường)` +
          (res.splitApplied ? " · đã bật split items trên Mera" : ""),
      );
      onSaved();
      onClose();
    } catch (e) {
      meraSaveError(e, () => {
        onSaved();
        onClose();
      });
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[85vh] w-full max-w-lg flex-col rounded-2xl bg-card shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between border-b border-border px-4 py-3">
          <div className="min-w-0">
            <h3 className="truncate font-bold text-foreground">{title}</h3>
            <p className="truncate text-xs text-muted-foreground">{subtitle}</p>
          </div>
          <button
            onClick={onClose}
            aria-label="Đóng"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-3">
          <div className="flex flex-col gap-3">
            {fields.map((f) => {
              const editable = isEditable(f.fieldKey);
              const value = draft[f.fieldKey] ?? "";
              return (
                <label key={f.fieldKey} className="block">
                  <span className="mb-1 block text-xs font-semibold text-foreground">
                    {f.label}
                    {!editable ? (
                      <span className="ml-1 font-normal text-muted-foreground">(chỉ đọc)</span>
                    ) : null}
                  </span>
                  {editable ? (
                    <FieldInput
                      field={f.label}
                      value={value}
                      onChange={(v) => setDraft((d) => ({ ...d, [f.fieldKey]: v }))}
                      statusOptions={statusOptions}
                      multiline
                    />
                  ) : (
                    <div className="min-h-[30px] whitespace-pre-wrap break-all rounded-lg bg-secondary px-2.5 py-1.5 text-sm text-muted-foreground opacity-80">
                      {value || "—"}
                    </div>
                  )}
                </label>
              );
            })}
          </div>
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border px-4 py-3">
          <button
            onClick={onClose}
            className="rounded-full bg-secondary px-4 py-2 text-sm font-medium text-muted-foreground hover:bg-muted"
          >
            Đóng
          </button>
          <button
            onClick={save}
            disabled={update.isPending}
            className="flex items-center gap-1.5 rounded-full bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-primary/90 disabled:bg-input-strong"
          >
            {update.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Save className="h-4 w-4" />
            )}
            Lưu {dirty.length > 0 ? `(${dirty.length})` : ""}
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * 1 item Mera khớp đơn — form CỐ ĐỊNH như panel Sheet (MERA_FORM_FIELDS, label trùng tên
 * field Sheet để FieldInput giữ nguyên behavior). "Order Note" ghi vào `order_items.note`
 * (fieldKey `item_note`). Tracking chỉ đọc.
 */
function MeraItemMatchEditor({
  item,
  order,
  statusOptions,
  onSaved,
}: {
  item: MeraOrderItem;
  order: MeraOrderSummary;
  statusOptions: string[];
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(MERA_FORM_FIELDS.map((f) => [f.fieldKey, item.values[f.fieldKey] ?? ""])),
  );
  const [open, setOpen] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const update = useUpdateMera();

  // Tracking (chỉ đọc) — hiện khi Mera có dữ liệu, trống thì ẩn.
  const trackingCode = (item.values["tracking.code"] ?? "").trim();
  const trackingUrl = (item.values["tracking.url"] ?? "").trim();
  // Provider (nhà fulfill, chỉ đọc) — badge cạnh mã tracking.
  const provider = (item.values["provider"] ?? "").trim();

  const dirtyFields = MERA_FORM_FIELDS.filter(
    (f) => (draft[f.fieldKey] ?? "") !== (item.values[f.fieldKey] ?? ""),
  );

  const save = async () => {
    if (dirtyFields.length === 0) return;
    const updates = Object.fromEntries(
      dirtyFields.map((f) => [f.fieldKey, draft[f.fieldKey] ?? ""]),
    );
    try {
      const res = await update.mutateAsync({
        updates,
        itemKey: item.itemKey,
        itemVersion: item.version,
        orderId: order.orderId,
        orderVersion: order.version,
      });
      toast.success(
        `Cập nhật Mera thành công (${dirtyFields.length} trường)` +
          (res.splitApplied ? " · đã bật split items trên Mera" : ""),
      );
      onSaved();
    } catch (e) {
      meraSaveError(e, onSaved);
    }
  };

  return (
    <div className="rounded-lg border border-border bg-card p-2.5">
      {/* Header item: ẩn/hiện riêng từng item + item_key */}
      <div className="flex items-center gap-2">
        <button
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-label={open ? "Thu gọn item" : "Mở item"}
          className="shrink-0 text-muted-foreground hover:text-foreground"
        >
          <ChevronDown className={"h-3.5 w-3.5 transition-transform " + (open ? "" : "-rotate-90")} />
        </button>
        <CopyCode value={item.itemKey} className="flex-1 break-all text-xs font-bold text-foreground" />
        {!open && dirtyFields.length > 0 ? (
          <span className="shrink-0 text-[11px] text-warning-foreground">• chưa lưu</span>
        ) : null}
        <button
          onClick={() => setDialogOpen(true)}
          aria-label="Sửa toàn bộ field"
          title="Sửa toàn bộ field"
          className="shrink-0 text-muted-foreground hover:text-primary"
        >
          <Maximize2 className="h-3.5 w-3.5" />
        </button>
      </div>

      {open ? (
        <>
          {trackingCode || trackingUrl || provider ? (
            <div className="mt-2 flex flex-wrap items-start gap-x-1.5 gap-y-1 text-xs">
              {trackingCode || trackingUrl ? (
                <>
                  <span className="shrink-0 font-semibold text-foreground">Tracking:</span>
                  {trackingUrl ? (
                    <a
                      href={trackingUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="break-all text-primary hover:underline"
                    >
                      {trackingCode || trackingUrl}
                    </a>
                  ) : (
                    <CopyCode value={trackingCode} className="break-all text-muted-foreground" />
                  )}
                </>
              ) : null}
              {provider ? (
                <span
                  title="Provider"
                  className="shrink-0 rounded-full bg-secondary px-2 py-0.5 text-[10px] font-semibold text-foreground"
                >
                  {provider}
                </span>
              ) : null}
            </div>
          ) : null}

          <div className="mt-2 flex flex-col gap-2.5">
            {MERA_FORM_FIELDS.map((f) => (
              <label key={f.fieldKey} className="block">
                <span className="mb-1 block text-xs font-semibold text-foreground">{f.label}</span>
                <FieldInput
                  field={f.label}
                  value={draft[f.fieldKey] ?? ""}
                  onChange={(v) => setDraft((d) => ({ ...d, [f.fieldKey]: v }))}
                  statusOptions={statusOptions}
                />
              </label>
            ))}
          </div>

          <div className="mt-2.5 flex items-center gap-2">
            <button
              onClick={save}
              disabled={update.isPending || dirtyFields.length === 0}
              className="flex items-center gap-1.5 rounded-full bg-primary px-3 py-1.5 text-xs font-semibold text-white hover:bg-primary/90 disabled:bg-input-strong"
            >
              {update.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              Lưu
            </button>
            {dirtyFields.length > 0 ? (
              <span className="text-xs text-muted-foreground">{dirtyFields.length} thay đổi chưa lưu</span>
            ) : null}
          </div>
        </>
      ) : null}

      {dialogOpen ? (
        <MeraFieldsDialog
          title={item.itemKey}
          subtitle={`Mera · item của ${order.orderId}`}
          fields={MERA_ITEM_ALL_FIELDS}
          values={item.values}
          editableKeys={MERA_EDITABLE_ITEM_FIELD_KEYS}
          buildRequest={(updates) => ({
            updates,
            itemKey: item.itemKey,
            itemVersion: item.version,
            orderId: order.orderId,
            orderVersion: order.version,
          })}
          statusOptions={statusOptions}
          onClose={() => setDialogOpen(false)}
          onSaved={onSaved}
        />
      ) : null}
    </div>
  );
}

/** Badge "ĐẨY LẠI #seq" — màu warning để tách khỏi badge "Mera" (primary). */
function ReshipBadge({ seq }: { seq: number }) {
  return (
    <span className="shrink-0 rounded-full bg-warning/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-warning-foreground">
      Đẩy lại #{seq}
    </span>
  );
}

/**
 * 1 ĐƠN ĐẨY LẠI (reship) của đơn gốc — header (badge + order_id + nút sửa field đơn), lý do,
 * rồi danh sách item. Item/dialog đều gửi `orderId`/`version` CỦA RESHIP (không phải đơn gốc)
 * để PATCH + auto-split đúng đơn. Tách component để mỗi reship có state dialog riêng.
 */
function MeraReshipBlock({
  reship,
  statusOptions,
  onSaved,
}: {
  reship: MeraReshipOrder;
  statusOptions: string[];
  onSaved: () => void;
}) {
  const { order, items } = reship;
  const [dialogOpen, setDialogOpen] = useState(false);

  return (
    <div className="flex flex-col gap-2 rounded-xl border border-dashed border-warning/50 p-2">
      <div className="flex items-center gap-2">
        <ReshipBadge seq={order.reshipSeq} />
        <CopyCode value={order.orderId} className="flex-1 break-all text-xs font-bold text-foreground" />
        <button
          onClick={() => setDialogOpen(true)}
          aria-label="Sửa toàn bộ field đơn đẩy lại"
          title="Sửa toàn bộ field đơn đẩy lại (customer, pricing, note…)"
          className="shrink-0 text-muted-foreground hover:text-primary"
        >
          <Maximize2 className="h-3.5 w-3.5" />
        </button>
      </div>
      {order.reshipReason ? (
        <p className="text-xs text-muted-foreground">Lý do: {order.reshipReason}</p>
      ) : null}

      {items.map((it) => (
        // order = đơn ĐẨY LẠI (không phải đơn gốc); key gồm version item → remount sau lưu/conflict.
        <MeraItemMatchEditor
          key={`${it.itemKey}-${it.version}`}
          item={it}
          order={order}
          statusOptions={statusOptions}
          onSaved={onSaved}
        />
      ))}
      {items.length === 0 ? (
        <p className="text-xs text-muted-foreground">Đơn đẩy lại không có item nào.</p>
      ) : null}

      {dialogOpen ? (
        <MeraFieldsDialog
          title={order.orderId}
          subtitle={`Mera · đơn đẩy lại #${order.reshipSeq}`}
          fields={MERA_ORDER_ALL_FIELDS}
          values={order.values}
          editableKeys={MERA_EDITABLE_ORDER_FIELD_KEYS}
          buildRequest={(updates) => ({
            updates,
            orderId: order.orderId,
            orderVersion: order.version,
          })}
          statusOptions={statusOptions}
          onClose={() => setDialogOpen(false)}
          onSaved={onSaved}
        />
      ) : null}
    </div>
  );
}

/** Card cập nhật Mera cho 1 ĐƠN (receipt) — liệt kê tất cả item của đơn, form như panel Sheet. */
export function MeraReceiptEditor({
  store,
  receiptId,
}: {
  store: string;
  receiptId: number;
}) {
  const [open, setOpen] = useState(true);

  const resolve = useResolveMeraOrder({ store, receiptId, enabled: open });
  const order = resolve.data?.order ?? null;
  const items = resolve.data?.items ?? [];
  const reason = resolve.data?.reason ?? null;
  // Đơn đẩy lại (reship) của đơn gốc — `?? []` phòng response cache cũ trong lúc deploy.
  const reships = resolve.data?.reships ?? [];

  // Status là CẤU HÌNH trên Mera (sửa được từ UI Mera) → fetch động, fallback hardcode.
  const statusesQuery = useMeraStatuses(open);
  const statusOptions = statusesQuery.data?.statuses?.length
    ? statusesQuery.data.statuses
    : [...MERA_STATUS_OPTIONS];

  const orderCode = order?.orderId || `#${receiptId}`;
  const busy = resolve.isFetching;
  const [orderDialogOpen, setOrderDialogOpen] = useState(false);
  // "N dòng" (chỉ đếm item đơn gốc, như cũ khi > 1) · "M đẩy lại".
  const countLabel = [
    items.length > 1 ? `${items.length} dòng` : null,
    reships.length > 0 ? `${reships.length} đẩy lại` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="rounded-2xl border border-border bg-card">
      <div className="flex items-center gap-2 p-2.5">
        <button
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-label={open ? "Thu gọn" : "Mở rộng"}
          className="shrink-0 text-muted-foreground hover:text-foreground"
        >
          <ChevronDown className={"h-4 w-4 transition-transform " + (open ? "" : "-rotate-90")} />
        </button>
        <span className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary">
          Mera
        </span>
        {/* Không thấy đơn gốc → `order` là reship seq nhỏ nhất: gắn badge để không nhầm là đơn gốc. */}
        {order && order.reshipSeq > 0 ? <ReshipBadge seq={order.reshipSeq} /> : null}
        <CopyCode value={orderCode} className="flex-1 break-all text-xs font-bold text-foreground" />
        {open && countLabel ? (
          <span className="shrink-0 text-[11px] text-muted-foreground">{countLabel}</span>
        ) : null}
        {order ? (
          <button
            onClick={() => setOrderDialogOpen(true)}
            aria-label="Sửa toàn bộ field đơn"
            title="Sửa toàn bộ field đơn (customer, pricing, note…)"
            className="shrink-0 text-muted-foreground hover:text-primary"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
        ) : null}
        <button
          onClick={() => resolve.refetch()}
          disabled={busy}
          aria-label="Làm mới"
          title="Tải lại từ Mera"
          className="shrink-0 text-muted-foreground hover:text-primary disabled:opacity-50"
        >
          <RefreshCw className={"h-3.5 w-3.5 " + (busy ? "animate-spin" : "")} />
        </button>
      </div>

      {open ? (
        <div className="border-t border-border p-2.5">
          {resolve.isLoading ? (
            <p className="text-xs text-muted-foreground">Đang tìm trên Mera…</p>
          ) : resolve.isError ? (
            (() => {
              const e = resolve.error;
              if (e instanceof ApiError && e.code === "mera_unavailable") {
                return <p className="text-xs text-destructive">Không kết nối được Mera.</p>;
              }
              return <p className="text-xs text-destructive">Lỗi tra cứu Mera.</p>;
            })()
          ) : !order ? (
            <p className="text-xs text-muted-foreground">
              {reason === "not_configured"
                ? "Chưa cấu hình Mera API (MERA_API_BASE_URL / MERA_INTERNAL_API_KEY)."
                : "Không tìm thấy đơn trên Mera."}
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              {items.map((it) => (
                // key gồm version item → remount fill dữ liệu mới sau khi lưu/conflict.
                <MeraItemMatchEditor
                  key={`${it.itemKey}-${it.version}`}
                  item={it}
                  order={order}
                  statusOptions={statusOptions}
                  onSaved={() => resolve.refetch()}
                />
              ))}
              {items.length === 0 ? (
                <p className="text-xs text-muted-foreground">Đơn không có item nào.</p>
              ) : null}
              {reships.map((r) => (
                <MeraReshipBlock
                  key={`reship:${r.order.orderId}`}
                  reship={r}
                  statusOptions={statusOptions}
                  onSaved={() => resolve.refetch()}
                />
              ))}
            </div>
          )}
        </div>
      ) : null}

      {orderDialogOpen && order ? (
        <MeraFieldsDialog
          title={order.orderId}
          subtitle="Mera · thông tin đơn"
          fields={MERA_ORDER_ALL_FIELDS}
          values={order.values}
          editableKeys={MERA_EDITABLE_ORDER_FIELD_KEYS}
          buildRequest={(updates) => ({
            updates,
            orderId: order.orderId,
            orderVersion: order.version,
          })}
          statusOptions={statusOptions}
          onClose={() => setOrderDialogOpen(false)}
          onSaved={() => resolve.refetch()}
        />
      ) : null}
    </div>
  );
}
