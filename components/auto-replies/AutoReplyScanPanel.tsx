"use client";

import { useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  CircleCheck,
  CircleMinus,
  CircleX,
  Clock,
  ExternalLink,
  Loader2,
  ScanSearch,
  Send,
  Square,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useAutoReplyScan } from "@/lib/hooks/useAutoReplyScan";
import { useAutoReplyResend } from "@/lib/hooks/useAutoReplyResend";
import type { AutoReplyResendRunState } from "@/lib/hooks/useAutoReplyResend";
import {
  AUTO_REPLY_RESEND_GAP_MS,
  AUTO_REPLY_RESEND_TIMEOUT_MS,
  AUTO_REPLY_SCAN_MAX_ITEMS,
  AUTO_REPLY_SCAN_WINDOW_DAYS,
} from "@/lib/types/auto-reply-scan";
import type {
  AutoReplyResendFailReason,
  AutoReplyResendSkipReason,
  AutoReplyScanItem,
} from "@/lib/types/auto-reply-scan";

// ── Câu tiếng Việt cho các mã lý do (switch exhaustive — thêm mã mới ở type thì TS báo ở đây) ──

function skipReasonLabel(reason: AutoReplyResendSkipReason): string {
  switch (reason) {
    case "conversation_not_found":
      return "Không tìm thấy hội thoại";
    case "last_not_system":
      return "Đã có tin mới sau tin hệ thống";
    case "outside_window":
      return `Tin hệ thống đã quá ${AUTO_REPLY_SCAN_WINDOW_DAYS} ngày`;
    case "no_rule_match":
      return "Không còn khớp quy tắc nào đang bật";
    case "already_replied":
      return "Đã được trả lời";
    default: {
      const never: never = reason;
      return String(never);
    }
  }
}

function failReasonLabel(reason: AutoReplyResendFailReason): string {
  switch (reason) {
    case "shop-unknown":
      return "hội thoại chưa xác định shop";
    case "no-browser":
      return "shop chưa mở tab Dora (không có extension online)";
    default: {
      const never: never = reason;
      return String(never);
    }
  }
}

/** Câu giải thích vì sao vòng gửi dừng. */
function stopReasonText(run: AutoReplyResendRunState): string {
  const reason = run.stopReason;
  if (!reason) return "";
  switch (reason) {
    case "user_stopped":
      return run.stoppedAt !== null
        ? "Đã dừng theo yêu cầu. Tin của hội thoại đang xử lý đã được tạo nhưng chưa xác nhận kết quả — kiểm tra trong hội thoại."
        : "Đã dừng theo yêu cầu.";
    case "send_failed": {
      const result = run.stoppedAt !== null ? run.results[run.stoppedAt] : undefined;
      const why =
        result?.outcome === "failed" ? failReasonLabel(result.reason) : run.stopDetail || "không rõ lý do";
      return `Không gửi được tin: ${why}.`;
    }
    case "message_failed":
      return run.stopDetail === "CANCELLED"
        ? "Tin vừa gửi bị huỷ (CANCELLED)."
        : "Extension báo gửi thất bại (FAILED).";
    case "timeout":
      return `Quá ${AUTO_REPLY_RESEND_TIMEOUT_MS / 1000} giây chưa nhận được kết quả (${run.stopDetail}). Tin có thể vẫn đang chờ gửi — kiểm tra trong hội thoại trước khi gửi lại.`;
    case "http_error":
      return `Lỗi gọi máy chủ: ${run.stopDetail || "không rõ"}.`;
    default: {
      const never: never = reason;
      return String(never);
    }
  }
}

/** systemMessageDate là epoch GIÂY. */
function formatSystemDate(sec: number): string {
  return new Date(sec * 1000).toLocaleString("vi-VN", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatScannedAt(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
}

/** Ô trạng thái 1 hội thoại trong vòng gửi. */
function ItemStatus({ item, run }: { item: AutoReplyScanItem; run: AutoReplyResendRunState }) {
  const st = run.states[item.conversationId];
  if (!st) return null;
  const result = run.results[item.conversationId];
  switch (st) {
    case "pending":
      return (
        <span className="text-xs text-muted-foreground">{run.running ? "Chờ" : "Chưa gửi"}</span>
      );
    case "sending":
      return (
        <span className="flex items-center gap-1 text-xs text-primary">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Đang gửi
        </span>
      );
    case "waiting":
      // Đang chạy → còn đang poll; đã dừng (timeout / bấm Dừng) → tin đã tạo nhưng chưa rõ kết quả.
      return run.running ? (
        <span className="flex items-center gap-1 text-xs text-primary">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Chờ extension
        </span>
      ) : (
        <span className="flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400">
          <Clock className="h-3.5 w-3.5" /> Chưa xác nhận
        </span>
      );
    case "done":
      return (
        <span className="flex items-center gap-1 text-xs text-success">
          <CircleCheck className="h-3.5 w-3.5" /> Đã gửi
        </span>
      );
    case "skipped":
      return (
        <span className="flex items-center gap-1 text-xs text-muted-foreground" title="Bỏ qua">
          <CircleMinus className="h-3.5 w-3.5" />
          {result?.outcome === "skipped" ? `Bỏ qua: ${skipReasonLabel(result.reason)}` : "Bỏ qua"}
        </span>
      );
    case "failed":
      return (
        <span className="flex items-center gap-1 text-xs text-destructive">
          <CircleX className="h-3.5 w-3.5" /> Lỗi
        </span>
      );
    default: {
      const never: never = st;
      return <span>{String(never)}</span>;
    }
  }
}

/**
 * Scan auto reply: tìm hội thoại có tin hệ thống Etsy khớp trigger nhưng chưa được trả lời,
 * xem trước rồi gửi bù lần lượt (contract _workspace/01_architect_contract.md §5 F3).
 */
export function AutoReplyScanPanel() {
  const scan = useAutoReplyScan();
  const run = useAutoReplyResend();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [stopRequested, setStopRequested] = useState(false);

  const data = scan.data;
  const items = data?.items ?? [];
  const scanning = scan.isFetching;
  const hasRun = Object.keys(run.states).length > 0;
  const canSend = items.length > 0 && !run.running && !scanning;
  const progressPct = items.length > 0 ? Math.round((run.index / items.length) * 100) : 0;

  const onScan = () => {
    run.reset();
    void scan.refetch();
  };

  const onConfirmSend = async () => {
    setConfirmOpen(false);
    setStopRequested(false);
    const final = await run.start(items);
    setStopRequested(false);
    if (!final) return;
    if (final.finished) {
      toast.success(`Đã xử lý xong: gửi ${final.sent} tin, bỏ qua ${final.skipped}.`);
    } else if (final.stopReason === "user_stopped") {
      toast.info(`Đã dừng: gửi ${final.sent} tin, bỏ qua ${final.skipped}.`);
    } else {
      toast.error(`Vòng gửi đã dừng: ${stopReasonText(final)}`);
    }
  };

  const onStop = () => {
    setStopRequested(true);
    run.stop();
  };

  return (
    <div className="mb-6 rounded-2xl border border-border p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold text-foreground">Gửi bù tin tự động bị sót</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Tìm hội thoại có tin hệ thống Etsy trong {AUTO_REPLY_SCAN_WINDOW_DAYS} ngày gần đây khớp
            trigger nhưng chưa được trả lời, xem trước rồi gửi lại lần lượt.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={onScan} disabled={scanning || run.running}>
            {scanning ? <Loader2 className="animate-spin" /> : <ScanSearch />}
            Scan auto reply
          </Button>
          {run.running ? (
            <Button variant="destructive" onClick={onStop} disabled={stopRequested}>
              {stopRequested ? <Loader2 className="animate-spin" /> : <Square />}
              {stopRequested ? "Đang dừng…" : "Dừng"}
            </Button>
          ) : (
            <Button onClick={() => setConfirmOpen(true)} disabled={!canSend}>
              <Send />
              Gửi{items.length > 0 ? ` ${items.length} tin` : ""}
            </Button>
          )}
        </div>
      </div>

      {scan.isError && (
        <p className="mt-3 text-sm text-destructive">Scan lỗi: {scan.error.message}</p>
      )}

      {data && (
        <div className="mt-4 space-y-3">
          {/* Tổng quan */}
          <p className="text-sm text-foreground">
            {data.total === 0 ? (
              "Không có hội thoại nào bị sót."
            ) : (
              <>
                Tìm thấy <strong>{data.total}</strong> hội thoại chưa được trả lời tự động
              </>
            )}
            <span className="text-muted-foreground">
              {" "}
              · {data.windowDays} ngày gần đây
              {formatScannedAt(data.scannedAt) && ` · quét lúc ${formatScannedAt(data.scannedAt)}`}
            </span>
          </p>
          {data.truncated && (
            <p className="flex items-start gap-1.5 rounded-xl bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-400">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              Chỉ lấy {items.length}/{data.total} hội thoại cũ nhất (giới hạn {AUTO_REPLY_SCAN_MAX_ITEMS}{" "}
              mỗi lần). Gửi xong hãy Scan lại để xử lý phần còn lại.
            </p>
          )}

          {/* Nhóm theo shop / quy tắc */}
          {data.byShop.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-muted-foreground">Theo shop:</span>
              {data.byShop.map((g) => (
                <span key={g.shopName || "__unknown"} className="rounded-full bg-secondary px-2 py-0.5">
                  {g.shopName || "Không rõ shop"} · <strong>{g.count}</strong>
                </span>
              ))}
            </div>
          )}
          {data.byRule.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-muted-foreground">Theo quy tắc:</span>
              {data.byRule.map((g) => (
                <span
                  key={g.ruleId}
                  title={g.ruleTrigger}
                  className="max-w-[260px] truncate rounded-full bg-secondary px-2 py-0.5"
                >
                  {g.ruleTrigger} · <strong>{g.count}</strong>
                </span>
              ))}
            </div>
          )}

          {/* Tiến độ gửi */}
          {hasRun && (
            <div className="space-y-1.5">
              <div className="h-2 w-full overflow-hidden rounded-full bg-secondary">
                <div
                  className="h-full rounded-full bg-primary transition-all"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <p className="text-xs text-muted-foreground">
                {run.index}/{items.length} · đã gửi {run.sent} · bỏ qua {run.skipped}
                {run.running && " · đang chạy (giữ trang này mở)"}
              </p>
            </div>
          )}

          {/* Lý do dừng / hoàn tất */}
          {!run.running && run.stopReason && (
            <div
              className={
                "flex items-start gap-2 rounded-xl px-3 py-2 text-sm " +
                (run.stopReason === "user_stopped"
                  ? "bg-secondary text-foreground"
                  : "bg-destructive/10 text-destructive")
              }
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="min-w-0">
                <p>{stopReasonText(run)}</p>
                {run.stoppedAt !== null && (
                  <p className="mt-0.5 text-xs">
                    Hội thoại:{" "}
                    <Link
                      href={`/messages/${run.stoppedAt}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-mono underline underline-offset-2"
                    >
                      {run.stoppedAt}
                    </Link>
                  </p>
                )}
              </div>
            </div>
          )}
          {!run.running && run.finished && (
            <p className="flex items-center gap-1.5 rounded-xl bg-success/10 px-3 py-2 text-sm text-success">
              <CircleCheck className="h-4 w-4 shrink-0" />
              Đã xử lý hết {items.length} hội thoại: gửi {run.sent}, bỏ qua {run.skipped}. Scan lại để kiểm tra.
            </p>
          )}

          {/* Danh sách hội thoại. Link mở tab mới để không rời trang (rời trang = dừng vòng gửi). */}
          {items.length > 0 && (
            <ul className="max-h-[480px] divide-y divide-border overflow-y-auto rounded-xl border border-border">
              {items.map((it) => (
                <li
                  key={it.conversationId}
                  className={
                    "px-3 py-2 " +
                    (run.stoppedAt === it.conversationId && run.stopReason && run.stopReason !== "user_stopped"
                      ? "bg-destructive/5"
                      : "")
                  }
                >
                  <div className="flex items-center gap-2 text-xs">
                    <Link
                      href={`/messages/${it.conversationId}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center gap-0.5 font-mono text-primary hover:underline"
                    >
                      {it.conversationId}
                      <ExternalLink className="h-3 w-3" />
                    </Link>
                    <span className="truncate font-medium text-foreground">
                      {it.shopName || "Không rõ shop"}
                    </span>
                    <span className="shrink-0 text-muted-foreground">
                      {formatSystemDate(it.systemMessageDate)}
                    </span>
                    {it.failedAttempts > 0 && (
                      <span className="shrink-0 rounded-full bg-destructive/10 px-1.5 py-0.5 text-destructive">
                        đã FAILED {it.failedAttempts} lần
                      </span>
                    )}
                    <span className="ml-auto shrink-0">
                      <ItemStatus item={it} run={run} />
                    </span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-sm text-muted-foreground" title={it.systemMessage}>
                    {it.systemMessage}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground" title={it.ruleTrigger}>
                    Trigger: <span className="text-foreground">{it.matchedTrigger}</span> · quy tắc:{" "}
                    {it.ruleTrigger}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Xác nhận trước khi gửi (không dùng window.confirm) */}
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Gửi {items.length} tin tự động?</AlertDialogTitle>
            <AlertDialogDescription>
              Sẽ gửi lần lượt tối đa <strong>{items.length}</strong> tin, mỗi tin cách nhau khoảng{" "}
              {AUTO_REPLY_RESEND_GAP_MS / 1000} giây. Mỗi hội thoại được kiểm tra lại ngay trước khi
              gửi — hội thoại đã được trả lời sẽ bị bỏ qua. Vòng gửi dừng ngay khi có tin lỗi. Giữ
              trang này mở trong lúc gửi.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Huỷ</AlertDialogCancel>
            <AlertDialogAction onClick={() => void onConfirmSend()}>
              <Send />
              Gửi {items.length} tin
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
