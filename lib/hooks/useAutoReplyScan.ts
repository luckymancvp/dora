"use client";

import { useQuery } from "@tanstack/react-query";
import type { AutoReplyScanResponse } from "@/lib/types/auto-reply-scan";

export const AUTO_REPLY_SCAN_QUERY_KEY = ["auto-replies", "scan"] as const;

async function fetchAutoReplyScan(): Promise<AutoReplyScanResponse> {
  const res = await fetch("/api/auto-replies/scan");
  if (!res.ok) {
    // Route trả { error } khi 401/500 — hiện đúng câu lỗi server, không có thì dùng mã HTTP.
    let message = `Lỗi ${res.status}`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) message = data.error;
    } catch {
      /* body không phải JSON */
    }
    throw new Error(message);
  }
  return (await res.json()) as AutoReplyScanResponse;
}

/**
 * Xem trước danh sách hội thoại sót auto reply. Không tự chạy (enabled: false) — nút
 * "Scan auto reply" gọi refetch(). staleTime 0 + retry false: mỗi lần bấm là quét mới, lỗi thì
 * báo ngay chứ không thử lại ngầm.
 */
export function useAutoReplyScan() {
  return useQuery({
    queryKey: AUTO_REPLY_SCAN_QUERY_KEY,
    queryFn: fetchAutoReplyScan,
    enabled: false,
    staleTime: 0,
    retry: false,
  });
}
