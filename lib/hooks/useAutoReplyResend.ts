"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AUTO_REPLY_RESEND_GAP_MS,
  AUTO_REPLY_RESEND_POLL_MS,
  AUTO_REPLY_RESEND_TIMEOUT_MS,
} from "@/lib/types/auto-reply-scan";
import type {
  AutoReplyResendItemState,
  AutoReplyResendRequest,
  AutoReplyResendResult,
  AutoReplyResendStopReason,
  AutoReplyScanItem,
  MessageStatusSnapshot,
} from "@/lib/types/auto-reply-scan";

/** State vòng gửi bù (chỉ phía FE). */
export interface AutoReplyResendRunState {
  running: boolean;
  /** Số hội thoại đã có kết quả cuối (done / skipped / failed) — tử số thanh tiến độ. */
  index: number;
  /** Trạng thái từng hội thoại, key = conversationId. Rỗng khi chưa chạy lần nào. */
  states: Record<number, AutoReplyResendItemState>;
  /** Kết quả POST send từng hội thoại, key = conversationId. */
  results: Record<number, AutoReplyResendResult>;
  /** Số tin đã xác nhận DONE. */
  sent: number;
  /** Số hội thoại bỏ qua (kiểm tra lại thấy không còn đủ điều kiện). */
  skipped: number;
  stopReason: AutoReplyResendStopReason | null;
  /** Chi tiết kèm lý do dừng (mã reason / status / lỗi HTTP). */
  stopDetail: string;
  /** Hội thoại đang xử lý lúc dừng (null nếu dừng giữa 2 tin). */
  stoppedAt: number | null;
  /** true khi đi hết danh sách mà không dừng giữa chừng. */
  finished: boolean;
}

const INITIAL_STATE: AutoReplyResendRunState = {
  running: false,
  index: 0,
  states: {},
  results: {},
  sent: 0,
  skipped: 0,
  stopReason: null,
  stopDetail: "",
  stoppedAt: null,
  finished: false,
};

type PollOutcome =
  | { kind: "done" }
  | { kind: "failed"; status: string }
  | { kind: "timeout"; detail: string }
  | { kind: "stopped" };

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Đọc `{error}` từ response lỗi; không có thì trả mã HTTP. */
async function readHttpError(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string };
    if (data.error) return `HTTP ${res.status}: ${data.error}`;
  } catch {
    /* body không phải JSON */
  }
  return `HTTP ${res.status}`;
}

/**
 * Runner gửi bù auto reply TUẦN TỰ (contract S7): mỗi hội thoại POST /api/auto-replies/scan/send
 * → nếu "sent" thì poll /v1/messages/status/{messageId} tới DONE (hoặc 404 = đã gộp vào bản
 * auto-sync = DONE) → nghỉ AUTO_REPLY_RESEND_GAP_MS → hội thoại kế. "skipped" đi tiếp ngay (không
 * bắn tin nên không cần nghỉ). Dừng hẳn khi: outcome "failed", status FAILED/CANCELLED, quá
 * timeout, lỗi HTTP ở POST, hoặc user bấm Dừng. Vòng lặp chạy trong callback (không useEffect).
 */
export function useAutoReplyResend() {
  const [state, setState] = useState<AutoReplyResendRunState>(INITIAL_STATE);
  const mountedRef = useRef(true);
  const runningRef = useRef(false);
  const stopRef = useRef(false);
  // Đánh thức sleep đang chờ (gap/poll) khi bấm Dừng hoặc unmount → dừng ngay, không đợi hết 3s.
  const wakeRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopRef.current = true;
      wakeRef.current?.();
    };
  }, []);

  const sleep = useCallback(
    (ms: number) =>
      new Promise<void>((resolve) => {
        // Đã bấm Dừng trước khi bắt đầu nghỉ (vd lúc đang chờ POST) → không nghỉ nữa.
        if (stopRef.current) {
          resolve();
          return;
        }
        const finish = () => {
          clearTimeout(timer);
          if (wakeRef.current === finish) wakeRef.current = null;
          resolve();
        };
        const timer = setTimeout(finish, ms);
        wakeRef.current = finish;
      }),
    [],
  );

  /** Poll trạng thái tin vừa tạo tới khi có kết quả cuối / timeout / bị dừng. */
  const pollUntilSettled = useCallback(
    async (messageId: string): Promise<PollOutcome> => {
      const deadline = Date.now() + AUTO_REPLY_RESEND_TIMEOUT_MS;
      let lastStatus = "";
      let lastError = "";
      for (;;) {
        const wait = Math.min(AUTO_REPLY_RESEND_POLL_MS, deadline - Date.now());
        if (wait > 0) await sleep(wait);
        if (stopRef.current) return { kind: "stopped" };
        try {
          const res = await fetch(`/v1/messages/status/${encodeURIComponent(messageId)}`, {
            cache: "no-store",
          });
          // 404 sau khi đã tạo tin = doc tạm bị gộp vào bản auto-sync lúc DONE (contract S6).
          if (res.status === 404) return { kind: "done" };
          if (res.ok) {
            const snap = (await res.json()) as MessageStatusSnapshot;
            lastStatus = snap.status;
            lastError = "";
            if (snap.status === "DONE") return { kind: "done" };
            if (snap.status === "FAILED" || snap.status === "CANCELLED") {
              return { kind: "failed", status: snap.status };
            }
          } else {
            // Lỗi HTTP khác 404 KHÔNG coi là DONE — thử tiếp tới timeout.
            lastError = await readHttpError(res);
          }
        } catch (err) {
          lastError = errorText(err);
        }
        if (stopRef.current) return { kind: "stopped" };
        if (Date.now() >= deadline) {
          const parts = [`trạng thái cuối: ${lastStatus || "chưa đọc được"}`];
          if (lastError) parts.push(`lỗi poll gần nhất: ${lastError}`);
          return { kind: "timeout", detail: parts.join(" · ") };
        }
      }
    },
    [sleep],
  );

  const start = useCallback(
    async (items: AutoReplyScanItem[]): Promise<AutoReplyResendRunState | null> => {
      if (runningRef.current || items.length === 0) return null;
      runningRef.current = true;
      stopRef.current = false;

      const s: AutoReplyResendRunState = {
        ...INITIAL_STATE,
        running: true,
        states: Object.fromEntries(items.map((it) => [it.conversationId, "pending"])),
        results: {},
      };
      // Đẩy bản sao để React thấy thay đổi (s là bản làm việc của vòng lặp).
      const commit = () => {
        if (!mountedRef.current) return;
        setState({ ...s, states: { ...s.states }, results: { ...s.results } });
      };
      const setItem = (id: number, st: AutoReplyResendItemState) => {
        s.states[id] = st;
        commit();
      };
      const halt = (reason: AutoReplyResendStopReason, detail: string, at: number | null) => {
        s.stopReason = reason;
        s.stopDetail = detail;
        s.stoppedAt = at;
      };
      commit();

      try {
        for (let i = 0; i < items.length; i++) {
          if (stopRef.current) {
            halt("user_stopped", "", null);
            break;
          }
          const id = items[i].conversationId;
          setItem(id, "sending");

          let result: AutoReplyResendResult;
          try {
            const body: AutoReplyResendRequest = { conversationId: id };
            const res = await fetch("/api/auto-replies/scan/send", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            });
            if (!res.ok) {
              const detail = await readHttpError(res);
              s.index = i + 1;
              halt("http_error", detail, id);
              setItem(id, "failed");
              break;
            }
            result = (await res.json()) as AutoReplyResendResult;
          } catch (err) {
            s.index = i + 1;
            halt("http_error", errorText(err), id);
            setItem(id, "failed");
            break;
          }
          s.results[id] = result;

          if (result.outcome === "skipped") {
            s.skipped++;
            s.index = i + 1;
            setItem(id, "skipped");
            continue; // không bắn tin → sang hội thoại kế ngay, không nghỉ
          }
          if (result.outcome === "failed") {
            s.index = i + 1;
            halt("send_failed", result.reason, id);
            setItem(id, "failed");
            break;
          }

          // outcome "sent": chờ extension báo kết quả.
          setItem(id, "waiting");
          const polled = await pollUntilSettled(result.messageId);
          if (polled.kind === "stopped") {
            // Tin đã tạo nhưng chưa xác nhận — giữ "waiting" để UI báo "chưa rõ".
            halt("user_stopped", "", id);
            break;
          }
          if (polled.kind === "timeout") {
            halt("timeout", polled.detail, id);
            commit();
            break;
          }
          if (polled.kind === "failed") {
            s.index = i + 1;
            halt("message_failed", polled.status, id);
            setItem(id, "failed");
            break;
          }
          s.sent++;
          s.index = i + 1;
          setItem(id, "done");

          // Nghỉ giữa 2 lần bắn tin (tránh Etsy 403); bấm Dừng sẽ cắt ngang lúc nghỉ.
          if (i < items.length - 1) await sleep(AUTO_REPLY_RESEND_GAP_MS);
        }
        if (!s.stopReason) s.finished = true;
      } finally {
        s.running = false;
        runningRef.current = false;
        commit();
      }
      return { ...s, states: { ...s.states }, results: { ...s.results } };
    },
    [pollUntilSettled, sleep],
  );

  /** Dừng sau bước hiện tại; nếu đang nghỉ/poll thì dừng ngay (không huỷ tin đã tạo). */
  const stop = useCallback(() => {
    if (!runningRef.current) return;
    stopRef.current = true;
    wakeRef.current?.();
  }, []);

  /** Xoá kết quả lần chạy trước (vd khi scan lại). Bỏ qua nếu đang chạy. */
  const reset = useCallback(() => {
    if (runningRef.current) return;
    setState(INITIAL_STATE);
  }, []);

  return { ...state, start, stop, reset };
}
