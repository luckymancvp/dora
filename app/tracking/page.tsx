"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Loader2,
  Truck,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Search,
  Plus,
  X,
  Upload,
} from "lucide-react";
import { useShops } from "@/lib/hooks/useShops";
import { MobileMenuButton } from "@/components/sidebar";
// VerifyIssueCell dùng chung với tab Lịch sử: job đang chạy và lịch sử phải nói GIỐNG HỆT nhau.
import { HistorySection, VerifyIssueCell } from "@/components/tracking/HistorySection";
import { ImportPanel } from "@/components/tracking/ImportPanel";
import { ImportProfilesSection } from "@/components/tracking/ImportProfilesSection";
import { CarrierRulesSection } from "@/components/tracking/CarrierRulesSection";
import {
  carrierLabel,
  isVerifyFailure,
  isVerifyWarning,
  summarizeTrackingOrders,
  VERIFY_LABEL,
} from "@/lib/types/tracking";
import type {
  TrackingJobCounts,
  TrackingJobOrder,
  TrackingPhase,
  VerifyState,
} from "@/lib/types/tracking";
import type { TrackingJobDetail } from "@/lib/hooks/useTrackingHistory";
import {
  groupAddableByStore,
  normalizeOrderId,
  type ImportStoreGroup,
} from "@/lib/types/tracking-import";
import { useCheckImportRows } from "@/lib/hooks/useTrackingImport";

/**
 * Trang này TRƯỚC ĐÂY tự khai lại Precheck/AddStatus/VerifyState/Phase/JobOrder/Job.
 * Bản sao đó khiến compiler KHÔNG bắt được khi server đổi ngữ nghĩa: khi VerifyState
 * mọc thêm NOT_FOUND / CODE_MISMATCH / CARRIER_MISMATCH, page.tsx im lặng
 * rơi xuống nhánh "—" còn HistorySection (đã dùng type chung) thì không. Giờ cả hai
 * component đọc CÙNG document Mongo qua CÙNG một type:
 *   JobOrder → TrackingJobOrder, Phase → TrackingPhase,
 *   Job      → TrackingJobDetail (KHÔNG phải TrackingJob: qua JSON thì ngày là string,
 *              `_id` đã thành `id`).
 */

interface ParsedRow {
  /**
   * Order id NGUYÊN VĂN người dùng dán (vd "THS-4150423075-1"). PHẢI giữ lại: shop được
   * suy từ TIỀN TỐ mã (tab "Prefix" của Sheet) nên nút "Phân loại shop" cần bản có tiền tố.
   * Cắt tiền tố trước khi tra là mất luôn căn cứ phân loại.
   */
  raw_order_id: string;
  /** Số đơn Etsy đã tách khỏi tiền tố/hậu tố — đây là cái gửi lên Etsy. */
  order_id: string;
  tracking_number: string;
  carrier: string;
}

/** 1 khối nhập liệu cho 1 shop. */
interface ShopBlock {
  key: string;
  shopSelect: string;
  customShop: string;
  bulk: string;
}

const CUSTOM = "__custom__";

/** Tách 1 dòng → [order_id, tracking, carrier]. Ưu tiên tab/phẩy; fallback khoảng trắng. */
function parseLine(line: string): ParsedRow | null {
  const raw = line.trim();
  if (!raw) return null;
  let parts: string[];
  if (raw.includes("\t")) parts = raw.split("\t");
  else if (raw.includes(",")) parts = raw.split(",");
  else {
    // "orderId tracking Carrier Name" → 2 token đầu, phần còn lại là carrier (giữ khoảng trắng).
    const m = raw.match(/^(\S+)\s+(\S+)\s*(.*)$/);
    parts = m ? [m[1], m[2], m[3]] : [raw];
  }
  const raw_order_id = (parts[0] ?? "").trim();
  const tracking_number = (parts[1] ?? "").trim();
  const carrier = (parts.slice(2).join(parts.length > 3 ? " " : "") || parts[2] || "").trim();
  // Mã dán từ bên gia công hay có tiền tố/hậu tố ("THS-4150423075-1", "THS-4150423080R1").
  // normalizeOrderId lấy cụm số DÀI NHẤT → 4150423075 / 4150423080; KHÔNG lấy cụm cuối vì
  // hậu tố "R1"/"-1" sẽ làm mọi dòng đổ về cùng một id. Dùng chung hàm với luồng import CSV.
  const order_id = normalizeOrderId(raw_order_id);
  if (!order_id || !tracking_number) return null;
  return { raw_order_id, order_id, tracking_number, carrier };
}

function parseRows(text: string): ParsedRow[] {
  return text
    .split("\n")
    .map(parseLine)
    .filter((r): r is ParsedRow => r !== null);
}

/** Các trường bắt buộc còn thiếu của 1 đơn (để cảnh báo đỏ & chặn tick chọn). */
function missingFields(o: TrackingJobOrder): string[] {
  const missing: string[] = [];
  if (!o.order_id?.trim()) missing.push("Order ID");
  if (!o.tracking_number?.trim()) missing.push("Tracking");
  if (!carrierLabel(o.carrier, o.other_carrier).trim()) missing.push("Carrier");
  return missing;
}

/**
 * Chi tiết "vì sao THẤT BẠI" cho khối tóm tắt cuối job. CHỈ gồm ca lỗi thật — carrier
 * lệch KHÔNG nằm đây vì đó là add thành công (đã đếm vào `verified`), báo riêng ở dòng
 * cảnh báo vàng. Nhãn lấy từ VERIFY_LABEL (nguồn duy nhất).
 * Phần dư giữa `mismatch` và tổng 2 ca là đơn legacy "MISMATCH" của lượt add cũ.
 */
function failureBreakdown(c: TrackingJobCounts): string {
  const rows: [VerifyState, number][] = [
    ["NOT_FOUND", c.not_found],
    ["CODE_MISMATCH", c.code_mismatch],
  ];
  const parts = rows.filter(([, n]) => n > 0).map(([s, n]) => `${VERIFY_LABEL[s]}: ${n}`);
  const legacy = c.mismatch - c.not_found - c.code_mismatch;
  if (legacy > 0) parts.push(`${VERIFY_LABEL.MISMATCH}: ${legacy}`);
  return parts.join(" · ");
}

type Tab = "add" | "history" | "config";

export default function TrackingPage() {
  const { data: shops } = useShops();

  // Tab đầu trang: "Add tracking" (luồng hiện có) | "Lịch sử".
  const [tab, setTab] = useState<Tab>("add");

  const blockSeq = useRef(1);
  const newBlock = useCallback(
    (): ShopBlock => ({ key: `b${blockSeq.current++}`, shopSelect: "", customShop: "", bulk: "" }),
    [],
  );

  const [blocks, setBlocks] = useState<ShopBlock[]>(() => [
    { key: "b0", shopSelect: "", customShop: "", bulk: "" },
  ]);
  const [jobs, setJobs] = useState<TrackingJobDetail[]>([]);
  const [createErrors, setCreateErrors] = useState<{ shop: string; error: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  // Nút "Phân loại shop" của từng khối: key khối đang chạy + tóm tắt kết quả lần gần nhất.
  const [classifyingKey, setClassifyingKey] = useState<string | null>(null);
  const [classifyNote, setClassifyNote] = useState<string | null>(null);
  const checkMut = useCheckImportRows();

  // Theo dõi phase của từng card để bật nút "xác nhận tất cả".
  const [phases, setPhases] = useState<Record<string, TrackingPhase>>({});
  const cardRefs = useRef<Map<string, JobCardHandle>>(new Map());
  const [confirmingAll, setConfirmingAll] = useState(false);
  const onPhase = useCallback((id: string, phase: TrackingPhase) => {
    setPhases((p) => (p[id] === phase ? p : { ...p, [id]: phase }));
  }, []);
  const awaitingCount = Object.values(phases).filter((p) => p === "AWAIT_CONFIRM").length;

  const confirmAll = async () => {
    setConfirmingAll(true);
    try {
      await Promise.all(Array.from(cardRefs.current.values()).map((h) => h.confirm()));
    } finally {
      setConfirmingAll(false);
    }
  };

  const shopNameOf = (b: ShopBlock) =>
    b.shopSelect === CUSTOM ? b.customShop.trim() : b.shopSelect.trim();

  const updateBlock = (key: string, patch: Partial<ShopBlock>) =>
    setBlocks((bs) => bs.map((b) => (b.key === key ? { ...b, ...patch } : b)));
  const addBlock = () => setBlocks((bs) => [...bs, newBlock()]);

  /**
   * Nhận kết quả import ĐÃ GOM THEO SHOP → dựng/điền khối cho từng shop.
   * Shop suy từ tiền tố order id nên không cần chọn shop trước khi import.
   * Khối đã có sẵn của đúng shop thì nối thêm đơn; chưa có thì tạo mới. Khối rỗng mặc định
   * được tái dùng cho nhóm đầu tiên để không để lại 1 khối trống vô nghĩa.
   */
  const applyImportedGroups = useCallback(
    (groups: ImportStoreGroup[]) => {
      setBlocks((bs) => {
        const next = [...bs];
        for (const g of groups) {
          const text = g.rows
            .map((r) => [r.order_id, r.tracking_number, r.carrier].join("\t"))
            .join("\n");

          // Tên store trên Sheet có thể lệch hoa/thường với tên shop trong danh sách Ably.
          const known = (shops ?? []).find(
            (sh) => sh.shopName.trim().toLowerCase() === g.store.trim().toLowerCase(),
          );
          const select = known ? known.shopName : g.store ? CUSTOM : "";
          const custom = known || !g.store ? "" : g.store;

          const existing = next.findIndex(
            (b) => !!g.store && shopNameOf(b).toLowerCase() === g.store.toLowerCase(),
          );
          if (existing >= 0) {
            const cur = next[existing].bulk.trimEnd();
            next[existing] = { ...next[existing], bulk: cur ? `${cur}\n${text}` : text };
            continue;
          }

          const empty = next.findIndex((b) => !shopNameOf(b) && !b.bulk.trim());
          if (empty >= 0) {
            next[empty] = { ...next[empty], shopSelect: select, customShop: custom, bulk: text };
          } else {
            next.push({ ...newBlock(), shopSelect: select, customShop: custom, bulk: text });
          }
        }
        return next;
      });
      setImporting(false);
    },
    [shops, newBlock],
  );
  const removeBlock = (key: string) =>
    setBlocks((bs) => (bs.length > 1 ? bs.filter((b) => b.key !== key) : bs));

  /**
   * "Phân loại shop": dán lẫn lộn đơn của nhiều shop vào MỘT khối rồi tách ra.
   * Dùng lại đường tra của Import CSV (POST /api/tracking/import/check) NHƯNG chỉ lấy
   * phần suy shop: gom bằng groupAddableByStore nên KHÔNG lọc theo trạng thái PROCESSING.
   * Đơn khác trạng thái vẫn về đúng khối shop, người dùng tự quyết add hay không.
   *
   * QUAN TRỌNG: gửi `raw_order_id` (còn tiền tố) chứ KHÔNG gửi order_id đã tách số.
   * Shop được suy từ tiền tố (tab "Prefix"), cắt tiền tố đi là hết đường phân loại.
   */
  const classifyBlock = useCallback(
    async (key: string, bulk: string) => {
      const parsed = parseRows(bulk);
      if (parsed.length === 0) return;

      setClassifyingKey(key);
      setClassifyNote(null);
      setError(null);
      try {
        const res = await checkMut.mutateAsync({
          rows: parsed.map((p, i) => ({
            rowNumber: i + 1,
            order_id: p.raw_order_id,
            tracking_number: p.tracking_number,
            carrier: p.carrier,
          })),
        });

        const groups = groupAddableByStore(res.rows);
        if (groups.length === 0) {
          setClassifyNote(
            `Không tách được đơn nào: cả ${res.counts.total} dòng đều thiếu dữ liệu (order id / tracking / carrier) hoặc trùng đơn. Khối được giữ nguyên.`,
          );
          return;
        }

        // Dọn khối nguồn TRƯỚC khi đổ kết quả: applyImportedGroups tái dùng khối rỗng, nếu
        // để nguyên text cũ thì đơn bị nhân đôi (vừa ở khối nguồn vừa ở khối shop mới).
        setBlocks((bs) =>
          bs.map((b) => (b.key === key ? { ...b, shopSelect: "", customShop: "", bulk: "" } : b)),
        );
        applyImportedGroups(groups);

        const unknown = groups.find((g) => !g.store.trim());
        const sorted = groups.reduce((n, g) => n + g.rows.length, 0);
        setClassifyNote(
          `Đã tách ${sorted} đơn thành ${groups.length} shop (không lọc theo trạng thái đơn).` +
            (res.counts.invalid > 0
              ? ` Bỏ ${res.counts.invalid} dòng thiếu dữ liệu hoặc trùng đơn.`
              : "") +
            (unknown ? ` ${unknown.rows.length} đơn CHƯA RÕ SHOP — tự chọn shop cho khối đó.` : "") +
            (res.meraUnavailable ? " (Chưa cấu hình Mera — chỉ tra được Google Sheet.)" : ""),
        );
      } catch (e) {
        setError(e instanceof Error ? e.message : "Phân loại shop thất bại");
      } finally {
        setClassifyingKey(null);
      }
    },
    [checkMut, applyImportedGroups],
  );

  const startJobs = async () => {
    setError(null);
    setCreateErrors([]);

    const valid = blocks
      .map((b) => ({ shopName: shopNameOf(b), parsed: parseRows(b.bulk) }))
      .filter((x) => x.shopName && x.parsed.length > 0);

    if (valid.length === 0) {
      setError("Cần ít nhất 1 shop có tên và đơn hợp lệ (order_id + tracking).");
      return;
    }
    const names = valid.map((v) => v.shopName.toLowerCase());
    if (new Set(names).size !== names.length) {
      setError("Có shop bị trùng. Gộp các đơn của cùng 1 shop vào một khối.");
      return;
    }

    setCreating(true);
    try {
      const settled = await Promise.all(
        valid.map(async (v) => {
          try {
            // KHÔNG gửi shopId: userId trong dora-1 là Etsy user_id, KHÔNG phải shop_id.
            // Để null → extension tự lấy shop_id đúng qua getShopId() từ tab đang login.
            const res = await fetch("/api/tracking/jobs", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              // Gửi order_id ĐÃ tách số; raw_order_id chỉ phục vụ phân loại shop, Etsy không hiểu.
              body: JSON.stringify({
                shopName: v.shopName,
                shopId: null,
                orders: v.parsed.map(({ order_id, tracking_number, carrier }) => ({
                  order_id,
                  tracking_number,
                  carrier,
                })),
              }),
            });
            const data = (await res.json()) as { job?: TrackingJobDetail; error?: string };
            if (!res.ok || !data.job) {
              return { error: { shop: v.shopName, error: data.error ?? `Lỗi ${res.status}` } };
            }
            return { job: data.job };
          } catch (e) {
            return { error: { shop: v.shopName, error: e instanceof Error ? e.message : "Lỗi mạng" } };
          }
        }),
      );
      setJobs(settled.flatMap((s) => (s.job ? [s.job] : [])));
      setCreateErrors(settled.flatMap((s) => (s.error ? [s.error] : [])));
    } finally {
      setCreating(false);
    }
  };

  const reset = () => {
    setJobs([]);
    setCreateErrors([]);
    setError(null);
    setPhases({});
    cardRefs.current.clear();
  };

  const inputMode = jobs.length === 0;
  const validBlockCount = blocks.filter(
    (b) => shopNameOf(b) && parseRows(b.bulk).length > 0,
  ).length;

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl px-6 py-8">
      <div className="mb-6 flex items-center gap-3">
        <MobileMenuButton className="-ml-1" />
        <Truck className="h-6 w-6 text-primary" />
        <h1 className="text-2xl font-medium tracking-tight text-foreground">Add Tracking lên Etsy</h1>
      </div>

      {/* Tab đầu trang: Add tracking | Lịch sử */}
      <div className="mb-5 flex items-center gap-1 rounded-full bg-secondary p-1 text-sm">
        <button
          onClick={() => setTab("add")}
          className={`flex-1 rounded-full px-4 py-1.5 font-medium transition-colors ${
            tab === "add"
              ? "bg-background text-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          Add tracking
        </button>
        <button
          onClick={() => setTab("history")}
          className={`flex-1 rounded-full px-4 py-1.5 font-medium transition-colors ${
            tab === "history"
              ? "bg-background text-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          Lịch sử
        </button>
        <button
          onClick={() => setTab("config")}
          className={`flex-1 rounded-full px-4 py-1.5 font-medium transition-colors ${
            tab === "config"
              ? "bg-background text-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          Cấu hình import
        </button>
      </div>

      {tab === "history" && <HistorySection />}
      {tab === "config" && <ConfigTab />}

      {/* Tab add giữ mounted (hidden) để không mất job đang poll / đơn đã tick khi xem Lịch sử */}
      <div hidden={tab !== "add"}>
      <p className="mb-4 text-sm text-muted-foreground">
        Mỗi shop một khối: chọn shop, dán danh sách đơn (mỗi dòng: <code>order_id</code>{" "}
        &nbsp;tab/phẩy&nbsp; <code>tracking</code> &nbsp;tab/phẩy&nbsp; <code>carrier</code>). Hệ thống
        kiểm tra tracking hiện có, cảnh báo đơn đã có, add lần lượt rồi xác minh lại — các shop chạy song
        song. Có sẵn file của bên gia công? Bấm <strong>Import CSV/XLSX</strong> — hệ thống map cột
        theo nguồn đã cấu hình, đối chiếu Google Sheet rồi Mera, chỉ lấy đơn đang{" "}
        <code>PROCESSING</code> và <strong>tự tách theo shop</strong> (suy từ tiền tố order id).
      </p>

      {/* Chế độ nhập liệu nhiều shop */}
      {inputMode && (
        <div className="space-y-4">
          {blocks.map((b, idx) => (
            <ShopBlockEditor
              key={b.key}
              block={b}
              index={idx}
              shops={shops ?? []}
              canRemove={blocks.length > 1}
              onChange={(patch) => updateBlock(b.key, patch)}
              onRemove={() => removeBlock(b.key)}
              onClassify={() => classifyBlock(b.key, b.bulk)}
              classifying={classifyingKey === b.key}
            />
          ))}

          {classifyNote && (
            <div className="flex items-start gap-2 rounded-xl border border-border bg-secondary px-4 py-3 text-sm">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
              <span>{classifyNote}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={addBlock}
              className="flex items-center gap-1.5 rounded-full border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-secondary"
            >
              <Plus className="h-4 w-4" /> Thêm shop
            </button>
            <button
              onClick={() => setImporting((v) => !v)}
              className="flex items-center gap-1.5 rounded-full border border-border px-4 py-2 text-sm font-medium text-foreground hover:bg-secondary"
            >
              <Upload className="h-4 w-4" /> Import CSV/XLSX
            </button>
          </div>

          {importing && (
            <ImportPanel onApply={applyImportedGroups} onClose={() => setImporting(false)} />
          )}

          {error && <p className="text-sm text-destructive">{error}</p>}

          <div>
            <button
              onClick={startJobs}
              disabled={creating || validBlockCount === 0}
              className="flex items-center gap-1.5 rounded-full bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-primary/90 disabled:bg-input-strong"
            >
              {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
              Kiểm tra & Add ({validBlockCount} shop)
            </button>
          </div>
        </div>
      )}

      {/* Chế độ chạy job: 1 card / shop */}
      {!inputMode && (
        <div className="space-y-6">
          <div className="flex items-center justify-between gap-3">
            <div className="text-sm text-muted-foreground">{jobs.length} shop đang xử lý</div>
            <div className="flex items-center gap-3">
              {awaitingCount > 0 && (
                <button
                  onClick={confirmAll}
                  disabled={confirmingAll}
                  className="flex items-center gap-1.5 rounded-full bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-primary/90 disabled:bg-input-strong"
                >
                  {confirmingAll ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Truck className="h-4 w-4" />
                  )}
                  Xác nhận add tất cả ({awaitingCount} shop)
                </button>
              )}
              <button onClick={reset} className="text-sm text-muted-foreground hover:text-foreground">
                ← Tạo lượt mới
              </button>
            </div>
          </div>

          {createErrors.length > 0 && (
            <div className="space-y-1 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm">
              {createErrors.map((e) => (
                <div key={e.shop} className="flex items-start gap-2">
                  <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                  <span>
                    <strong>{e.shop}</strong>: {e.error}
                  </span>
                </div>
              ))}
            </div>
          )}

          {jobs.map((j) => (
            <JobCard
              key={j.id}
              initial={j}
              onPhase={onPhase}
              ref={(h) => {
                if (h) cardRefs.current.set(j.id, h);
                else cardRefs.current.delete(j.id);
              }}
            />
          ))}
        </div>
      )}
      </div>
      </div>
    </div>
  );
}

/** Tab cấu hình: nguồn file (map cột) và quy tắc suy carrier — 2 việc khác nhau, tách mục con. */
function ConfigTab() {
  const [section, setSection] = useState<"profiles" | "carriers">("profiles");
  return (
    <div className="space-y-5">
      <div className="flex items-center gap-1 rounded-full bg-secondary p-1 text-sm">
        <button
          onClick={() => setSection("profiles")}
          className={`flex-1 rounded-full px-4 py-1.5 font-medium transition-colors ${
            section === "profiles"
              ? "bg-background text-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          Nguồn file
        </button>
        <button
          onClick={() => setSection("carriers")}
          className={`flex-1 rounded-full px-4 py-1.5 font-medium transition-colors ${
            section === "carriers"
              ? "bg-background text-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          Quy tắc carrier
        </button>
      </div>
      {section === "profiles" ? <ImportProfilesSection /> : <CarrierRulesSection />}
    </div>
  );
}

function ShopBlockEditor({
  block,
  index,
  shops,
  canRemove,
  onChange,
  onRemove,
  onClassify,
  classifying,
}: {
  block: ShopBlock;
  index: number;
  shops: { userId: number; shopName: string; online: boolean }[];
  canRemove: boolean;
  onChange: (patch: Partial<ShopBlock>) => void;
  onRemove: () => void;
  onClassify: () => void;
  classifying: boolean;
}) {
  const parsed = useMemo(() => parseRows(block.bulk), [block.bulk]);
  // Mã có tiền tố ("THS-…") đã được tách số khi parse — hiện lại để người dùng thấy cái
  // THỰC SỰ gửi lên Etsy, tránh nghi ngờ hệ thống gửi nhầm cả tiền tố.
  const stripped = useMemo(
    () => parsed.filter((p) => p.raw_order_id !== p.order_id).slice(0, 3),
    [parsed],
  );

  return (
    <div className="space-y-4 rounded-2xl border border-border p-4">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium text-foreground">Shop #{index + 1}</span>
        {canRemove && (
          <button
            onClick={onRemove}
            className="flex items-center gap-1 rounded-full px-2 py-1 text-xs text-muted-foreground hover:bg-secondary hover:text-foreground"
          >
            <X className="h-3.5 w-3.5" /> Xoá
          </button>
        )}
      </div>

      <div>
        <select
          value={block.shopSelect}
          onChange={(e) => onChange({ shopSelect: e.target.value })}
          className="w-full rounded-xl border-0 bg-secondary px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
        >
          <option value="">— Chọn shop —</option>
          {shops.map((s) => (
            <option key={s.userId} value={s.shopName}>
              {s.online ? "🟢" : "⚪"} {s.shopName}
            </option>
          ))}
          <option value={CUSTOM}>✏️ Tự nhập tên shop…</option>
        </select>
        {block.shopSelect === CUSTOM && (
          <input
            value={block.customShop}
            onChange={(e) => onChange({ customShop: e.target.value })}
            placeholder="Tên shop (đúng tên channel Ably)"
            className="mt-2 w-full rounded-xl border-0 bg-secondary px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
          />
        )}
      </div>

      <div>
        <label className="mb-1 block text-sm font-medium text-foreground">
          Đơn hàng ({parsed.length} dòng hợp lệ)
        </label>
        <textarea
          value={block.bulk}
          onChange={(e) => onChange({ bulk: e.target.value })}
          rows={6}
          placeholder={"THS-4150423075-1\t9214490411375404908890\tUSPS\n4078744074\tLT401168242GB\tRoyal Mail"}
          className="w-full resize-y rounded-xl border-0 bg-secondary px-3 py-2 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-ring"
        />

        {stripped.length > 0 && (
          <p className="mt-1.5 text-xs text-muted-foreground">
            Đã tách số đơn khỏi tiền tố:{" "}
            {stripped.map((p, i) => (
              <span key={p.raw_order_id + i}>
                {i > 0 && ", "}
                <code>{p.raw_order_id}</code> → <code>{p.order_id}</code>
              </span>
            ))}
            {parsed.filter((p) => p.raw_order_id !== p.order_id).length > stripped.length && " …"}
          </p>
        )}

        {/* Dán lẫn đơn của nhiều shop vào đây rồi bấm nút này để tách ra từng khối shop.
            Dùng chung đường tra của Import CSV (tiền tố mã → Sheet → Mera). */}
        <button
          onClick={onClassify}
          disabled={classifying || parsed.length === 0}
          className="mt-2 flex items-center gap-1.5 rounded-full border border-border px-3 py-1.5 text-xs font-medium text-foreground hover:bg-secondary disabled:opacity-40"
        >
          {classifying ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Search className="h-3.5 w-3.5" />
          )}
          Phân loại shop ({parsed.length} đơn)
        </button>
      </div>
    </div>
  );
}

interface JobCardHandle {
  /** Xác nhận add các đơn đã chọn nếu đang ở AWAIT_CONFIRM (no-op nếu chưa chọn gì). */
  confirm: () => Promise<void>;
}

const JobCard = forwardRef<
  JobCardHandle,
  { initial: TrackingJobDetail; onPhase: (id: string, phase: TrackingPhase) => void }
>(
  function JobCard({ initial, onPhase }, ref) {
  const [job, setJob] = useState<TrackingJobDetail>(initial);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const initializedSelection = useRef<string | null>(null);

  const pollJob = useCallback(async (id: string) => {
    const res = await fetch(`/api/tracking/jobs/${id}`);
    if (!res.ok) return;
    const data = (await res.json()) as { job?: TrackingJobDetail };
    if (data.job) setJob(data.job);
  }, []);

  // Poll khi job đang chạy (PRECHECK / ADDING / VERIFY).
  useEffect(() => {
    if (job.phase === "AWAIT_CONFIRM" || job.phase === "COMPLETED") return;
    const t = setInterval(() => void pollJob(job.id), 2000);
    return () => clearInterval(t);
  }, [job, pollJob]);

  // Khi sang AWAIT_CONFIRM: khởi tạo lựa chọn theo precheck (CLEAR = chọn sẵn).
  useEffect(() => {
    if (job.phase === "AWAIT_CONFIRM" && initializedSelection.current !== job.id) {
      const init: Record<string, boolean> = {};
      for (const o of job.orders)
        init[o.order_id] = o.precheck === "CLEAR" && missingFields(o).length === 0;
      setSelected(init);
      initializedSelection.current = job.id;
    }
  }, [job]);

  // Báo phase lên cha (cho nút "xác nhận tất cả").
  useEffect(() => {
    onPhase(job.id, job.phase);
  }, [job.id, job.phase, onPhase]);

  const submitAdd = useCallback(
    async (orderIds: string[]) => {
      setError(null);
      setConfirming(true);
      try {
        const res = await fetch(`/api/tracking/jobs/${job.id}/add`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ orderIds }),
        });
        const data = (await res.json()) as { job?: TrackingJobDetail; error?: string };
        if (!res.ok) {
          setError(data.error ?? `Lỗi ${res.status}`);
          return;
        }
        if (data.job) setJob(data.job);
      } finally {
        setConfirming(false);
      }
    },
    [job.id],
  );

  const confirmAdd = useCallback(async () => {
    const orderIds = Object.entries(selected)
      .filter(([, v]) => v)
      .map(([k]) => k);
    if (orderIds.length === 0) {
      setError("Chưa chọn đơn nào để add.");
      return;
    }
    await submitAdd(orderIds);
  }, [selected, submitAdd]);

  const existsCount = job.orders.filter((o) => o.precheck === "EXISTS").length;
  const selectedCount = Object.values(selected).filter(Boolean).length;

  // Cho cha gọi để xác nhận hàng loạt (bỏ qua nếu chưa ở AWAIT_CONFIRM hoặc chưa chọn đơn nào).
  useImperativeHandle(
    ref,
    () => ({
      confirm: async () => {
        if (job.phase !== "AWAIT_CONFIRM") return;
        const orderIds = Object.entries(selected)
          .filter(([, v]) => v)
          .map(([k]) => k);
        if (orderIds.length === 0) return;
        await submitAdd(orderIds);
      },
    }),
    [job.phase, selected, submitAdd],
  );

  /**
   * Counts của job đang chạy — KHÔNG tự đếm lại: dùng chung `summarizeTrackingOrders`
   * với `summarizeJob` của service (nguồn của counts trong tab Lịch sử). Trước đây hai
   * bên là hai đoạn code song song chỉ được ràng buộc bằng comment nên dễ trôi lệch.
   */
  const summary = useMemo(() => {
    if (job.phase !== "COMPLETED" || job.error) return null;
    return summarizeTrackingOrders(job.orders);
  }, [job]);

  const q = query.trim().toLowerCase();
  const ordersFiltered = useMemo(
    () =>
      !q
        ? job.orders
        : job.orders.filter((o) =>
            `${o.order_id} ${o.tracking_number} ${carrierLabel(o.carrier, o.other_carrier)} ${o.existing?.carrier_name ?? ""}`
              .toLowerCase()
              .includes(q),
          ),
    [job.orders, q],
  );

  // Tích / bỏ tích hàng loạt — áp dụng cho các đơn đang hiển thị (theo ô tìm kiếm),
  // bỏ qua đơn thiếu field (không thể add).
  const setAllVisible = useCallback(
    (checked: boolean) => {
      setSelected((p) => {
        const next = { ...p };
        for (const o of ordersFiltered) {
          if (missingFields(o).length === 0) next[o.order_id] = checked;
        }
        return next;
      });
    },
    [ordersFiltered],
  );

  return (
    <div className="space-y-3 rounded-2xl border border-border p-4">
      <div className="flex items-center justify-between">
        <div className="text-sm text-muted-foreground">
          Shop: <strong className="text-foreground">{job.shop_name}</strong> · {job.orders.length} đơn
        </div>
        {job.error ? (
          <span className="rounded-full bg-destructive/15 px-2.5 py-1 text-xs font-medium text-destructive">
            Lỗi
          </span>
        ) : (
          <PhaseBadge phase={job.phase} />
        )}
      </div>

      {job.error && (
        <div className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm">
          <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
          <span>
            Không lấy được tracking từ Etsy: <strong>{job.error}</strong>. Chưa thay đổi gì trên Etsy — hãy
            kiểm tra shop/đăng nhập rồi tạo lượt mới.
          </span>
        </div>
      )}

      {!job.error && (job.phase === "PRECHECK" || job.phase === "ADDING" || job.phase === "VERIFY") && (
        <div className="flex items-center gap-2 rounded-xl bg-secondary px-4 py-3 text-sm">
          <Loader2 className="h-4 w-4 animate-spin text-primary" />
          {job.phase === "PRECHECK" && "Đang kiểm tra tracking hiện có trên Etsy…"}
          {job.phase === "ADDING" && "Đang gửi tracking lần lượt lên Etsy…"}
          {job.phase === "VERIFY" && "Đang xác minh lại tracking trên Etsy…"}
        </div>
      )}

      {summary && (
        <div
          className={`flex items-start gap-2 rounded-xl border px-4 py-3 text-sm ${
            summary.mismatch || summary.failed
              ? "border-warning/40 bg-warning/10"
              : "border-success/40 bg-success/10"
          }`}
        >
          {summary.mismatch || summary.failed ? (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          ) : (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />
          )}
          <div className="space-y-1">
            <span>
              {/* N = số đơn ĐÃ GỬI add (selected), không phải orders.length. */}
              Hoàn tất {summary.selected} đơn:{" "}
              <strong className="text-success">{summary.verified} đã xác minh</strong>
              {summary.mismatch > 0 && (
                <>
                  {" · "}
                  <strong className="text-destructive">{summary.mismatch} chưa đạt xác minh</strong>
                </>
              )}
              {summary.failed > 0 && (
                <>
                  {" · "}
                  <strong className="text-destructive">{summary.failed} thất bại</strong>
                </>
              )}
              {summary.skipped > 0 && <> · {summary.skipped} bỏ qua xác minh</>}.
            </span>
            {/* Breakdown lý do: không gộp mọi ca lỗi thành một chữ "lệch tracking". */}
            {summary.mismatch > 0 && (
              <p className="text-xs text-muted-foreground">{failureBreakdown(summary)}</p>
            )}
            {/* Cảnh báo, KHÔNG phải lỗi: các đơn này đã nằm trong "{verified} đã xác minh"
                ở trên. Etsy tự đổi tên carrier về danh mục của nó khi nhận tracking. */}
            {summary.carrier_mismatch > 0 && (
              <p className="text-xs text-warning">
                {summary.carrier_mismatch} đơn Etsy ghi tên carrier khác tên đã gửi — tracking vẫn
                vào bình thường, chỉ là Etsy dùng tên trong danh mục của nó.
              </p>
            )}
          </div>
        </div>
      )}

      {job.phase === "AWAIT_CONFIRM" && existsCount > 0 && (
        <div className="flex items-start gap-2 rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <span>
            {existsCount} đơn <strong>đã có tracking</strong> trên Etsy. Tick chọn nếu vẫn muốn add đè.
          </span>
        </div>
      )}

      <SearchBox value={query} onChange={setQuery} count={ordersFiltered.length} total={job.orders.length} />

      <div className="max-h-[28rem] overflow-auto rounded-xl border border-border">
        <table className="w-full text-sm">
          <thead className="sticky top-0 z-10 bg-secondary text-xs text-muted-foreground">
            <tr>
              {job.phase === "AWAIT_CONFIRM" && <th className="w-10 px-3 py-2"></th>}
              <th className="px-3 py-2 text-left">Order ID</th>
              <th className="px-3 py-2 text-left">Tracking</th>
              <th className="px-3 py-2 text-left">Carrier</th>
              <th className="px-3 py-2 text-left">Trạng thái</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {ordersFiltered.map((o) => {
              const missing = missingFields(o);
              const incomplete = missing.length > 0;
              const carrierText = carrierLabel(o.carrier, o.other_carrier);
              return (
              <tr key={o.order_id} className={incomplete ? "bg-destructive/10" : undefined}>
                {job.phase === "AWAIT_CONFIRM" && (
                  <td className="px-3 py-2 align-top">
                    <input
                      type="checkbox"
                      checked={!incomplete && !!selected[o.order_id]}
                      disabled={incomplete}
                      title={incomplete ? `Thiếu ${missing.join(", ")} — không thể add` : undefined}
                      onChange={(e) =>
                        setSelected((p) => ({ ...p, [o.order_id]: e.target.checked }))
                      }
                      className="h-4 w-4 accent-primary disabled:cursor-not-allowed disabled:opacity-40"
                    />
                  </td>
                )}
                <td className="px-3 py-2 font-mono align-top">
                  {o.order_id || <span className="text-destructive">Thiếu Order ID</span>}
                </td>
                <td className="px-3 py-2 font-mono align-top">
                  {o.tracking_number || <span className="text-destructive">Thiếu Tracking</span>}
                </td>
                <td className="px-3 py-2 align-top">
                  {carrierText ? (
                    carrierText
                  ) : (
                    <span className="inline-flex items-center gap-1 font-medium text-destructive">
                      <AlertTriangle className="h-3.5 w-3.5" /> Thiếu Carrier
                    </span>
                  )}
                </td>
                <td className="px-3 py-2 align-top">
                  {incomplete ? (
                    <span className="inline-flex items-center gap-1 text-destructive">
                      <XCircle className="h-3.5 w-3.5" /> Thiếu {missing.join(", ")} — không thể add
                    </span>
                  ) : (
                    <OrderStatusCell order={o} phase={job.phase} />
                  )}
                </td>
              </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}

      {job.phase === "AWAIT_CONFIRM" && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={confirmAdd}
            disabled={confirming || selectedCount === 0}
            className="flex items-center gap-1.5 rounded-full bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-primary/90 disabled:bg-input-strong"
          >
            {confirming ? <Loader2 className="h-4 w-4 animate-spin" /> : <Truck className="h-4 w-4" />}
            Xác nhận add ({selectedCount} đơn)
          </button>
          <button
            type="button"
            onClick={() => setAllVisible(true)}
            disabled={confirming}
            className="rounded-full border border-border px-4 py-2 text-sm font-medium hover:bg-secondary disabled:opacity-50"
          >
            {q ? "Tích tất cả đang lọc" : "Tích tất cả"}
          </button>
          <button
            type="button"
            onClick={() => setAllVisible(false)}
            disabled={confirming || selectedCount === 0}
            className="rounded-full border border-border px-4 py-2 text-sm font-medium hover:bg-secondary disabled:opacity-50"
          >
            {q ? "Bỏ tích đang lọc" : "Clear"}
          </button>
        </div>
      )}
    </div>
  );
});

function PhaseBadge({ phase }: { phase: TrackingPhase }) {
  const label: Record<TrackingPhase, string> = {
    PRECHECK: "Đang kiểm tra",
    AWAIT_CONFIRM: "Chờ xác nhận",
    ADDING: "Đang gửi",
    VERIFY: "Đang xác minh",
    COMPLETED: "Hoàn tất",
  };
  return (
    <span className="rounded-full bg-secondary px-2.5 py-1 text-xs text-muted-foreground">
      {label[phase]}
    </span>
  );
}

function SearchBox({
  value,
  onChange,
  count,
  total,
}: {
  value: string;
  onChange: (v: string) => void;
  count: number;
  total: number;
}) {
  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Tìm theo Order ID, tracking, carrier…"
        className="w-full rounded-xl border-0 bg-secondary py-2 pl-9 pr-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
      />
      {value.trim() && (
        <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
          {count}/{total}
        </span>
      )}
    </div>
  );
}

function OrderStatusCell({ order: o, phase }: { order: TrackingJobOrder; phase: TrackingPhase }) {
  if (phase === "PRECHECK") {
    return <span className="text-muted-foreground">Đang kiểm tra…</span>;
  }
  if (phase === "AWAIT_CONFIRM") {
    if (o.precheck === "EXISTS") {
      return (
        <span className="inline-flex items-center gap-1 text-warning">
          <AlertTriangle className="h-3.5 w-3.5" />
          Đã có: {o.existing?.code} ({o.existing?.carrier_name || "?"})
        </span>
      );
    }
    return <span className="text-success">Chưa có tracking — sẵn sàng add</span>;
  }
  // ADDING / VERIFY / COMPLETED
  if (o.verify === "VERIFIED") {
    return (
      <span className="inline-flex items-start gap-1 text-success">
        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        {VERIFY_LABEL.VERIFIED}
      </span>
    );
  }
  // Lỗi thật (đỏ: NOT_FOUND / CODE_MISMATCH / legacy MISMATCH), cảnh báo carrier lệch
  // (vàng) và ca add lỗi đều đi qua cùng một cell với tab Lịch sử.
  if (isVerifyFailure(o.verify) || isVerifyWarning(o.verify) || o.add_status === "FAILED") {
    return <VerifyIssueCell order={o} />;
  }
  // Đã add nhưng bước verify không chạy được (GET shipments lỗi / shop offline lúc verify).
  // PHẢI đứng trước nhánh add_status === "DONE": job đã COMPLETED nên poll đã dừng, nếu rơi
  // xuống đó thì đơn đứng vĩnh viễn ở "đang xác minh…" và o.message không bao giờ hiện ra.
  if (o.verify === "SKIPPED" && o.selected) {
    return (
      <span className="inline-flex items-start gap-1 text-warning">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>
          {/* KHÔNG dùng VERIFY_LABEL.SKIPPED ("Bỏ qua") ở đây: state SKIPPED gánh 2 tình
              huống khác hẳn nhau — đơn không được chọn (đúng là bỏ qua) và đơn ĐÃ add
              nhưng verify không chạy được. Gọi ca này là "bỏ qua" sẽ khiến người vận hành
              tưởng chưa add, trong khi tracking đã lên Etsy rồi. Đơn `unreported` (extension
              dừng lô trước khi báo) thì CHƯA biết đã add hay chưa → không được nói "Đã add". */}
          {o.unreported ? "CHƯA xác nhận đã tới Etsy" : "Đã add nhưng CHƯA xác minh được"}
          {o.message && <span className="block text-xs text-muted-foreground">{o.message}</span>}
        </span>
      </span>
    );
  }
  if (o.add_status === "DONE") {
    return <span className="text-muted-foreground">Đã gửi, đang xác minh…</span>;
  }
  if (o.add_status === "SENDING") {
    return <span className="text-muted-foreground">Đang gửi…</span>;
  }
  if (o.verify === "SKIPPED" && !o.selected) {
    return <span className="text-muted-foreground">Bỏ qua</span>;
  }
  return <span className="text-muted-foreground">—</span>;
}
