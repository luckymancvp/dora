import type { MessageStatus } from "@/lib/types/etsy";

/**
 * Hợp đồng kiểu cho "Scan auto reply" (trang /auto-replies) — gửi lại tin tự động bị sót.
 * Contract chi tiết: _workspace/01_architect_contract.md.
 *
 * Luồng: GET /api/auto-replies/scan (xem trước) → frontend lặp từng hội thoại:
 *   POST /api/auto-replies/scan/send { conversationId } → poll GET /v1/messages/status/:id
 *   tới DONE/FAILED → nghỉ ~3s → hội thoại kế tiếp. Vòng lặp chạy ở FE vì Vercel không
 *   cho 1 request chạy dài.
 */

/** Chỉ xét tin hệ thống Etsy có create_date trong N ngày gần đây. */
export const AUTO_REPLY_SCAN_WINDOW_DAYS = 7;
/** Trần số hội thoại trả về 1 lần scan (phòng đợt sót lớn bất thường) — vượt thì truncated=true. */
export const AUTO_REPLY_SCAN_MAX_ITEMS = 500;
/** Nghỉ giữa 2 lần gửi (tránh Etsy 403 do bắn dồn). */
export const AUTO_REPLY_RESEND_GAP_MS = 3_000;
/** Chu kỳ poll trạng thái tin vừa gửi. */
export const AUTO_REPLY_RESEND_POLL_MS = 3_000;
/** Treo quá mốc này (chưa DONE/FAILED) → dừng vòng lặp, báo "timeout". */
export const AUTO_REPLY_RESEND_TIMEOUT_MS = 90_000;

/**
 * Lý do 1 hội thoại KHÔNG (còn) đủ điều kiện gửi bù. Dùng ở POST send (kiểm tra lại ngay
 * trước khi gửi → outcome "skipped"). Scan chỉ trả hội thoại đủ điều kiện nên không cần lý do.
 */
export type AutoReplyResendSkipReason =
  /** Không tìm thấy hội thoại theo etsy.conversation_id. */
  | "conversation_not_found"
  /** Tin cuối etsy.detail.messages không phải tin hệ thống (khách/shop đã nhắn tiếp, hoặc mảng rỗng). */
  | "last_not_system"
  /** Tin hệ thống cũ hơn AUTO_REPLY_SCAN_WINDOW_DAYS ngày. */
  | "outside_window"
  /** Nội dung tin hệ thống (decode + normalizeText) không khớp trigger nào của rule enabled có reply. */
  | "no_rule_match"
  /** Đã có tin DONE/NEW/SENDING (hoặc tin thật của shop đã sync) sau tin hệ thống → không gửi trùng. */
  | "already_replied";

/** Lý do createOutgoingMessage đánh FAILED ngay lúc tạo (mirror CreatedMessage.reason). */
export type AutoReplyResendFailReason = "shop-unknown" | "no-browser";

/** 1 hội thoại ứng viên gửi bù (đã đủ mọi điều kiện tại thời điểm scan). */
export interface AutoReplyScanItem {
  /** etsy.conversation_id — cũng là id cho link /messages/{conversationId}. */
  conversationId: number;
  /** user_data.shop_name ?? etsy.user_data.shop_name; "" nếu không rõ (gửi sẽ FAILED shop-unknown nếu không dò được). */
  shopName: string;
  /** Nội dung tin hệ thống đã decodeHtmlEntities (chưa normalize) — để hiển thị. */
  systemMessage: string;
  /** create_date của tin hệ thống (epoch GIÂY). */
  systemMessageDate: number;
  /** _id rule (hex string). */
  ruleId: string;
  /** rule.trigger gốc (chuỗi người dùng nhập, có thể nhiều trigger ngăn ;). */
  ruleTrigger: string;
  /** Token chuẩn hoá đã khớp (1 phần tử của normalized_triggers). */
  matchedTrigger: string;
  /** rule.reply — nội dung sẽ gửi. */
  reply: string;
  /** Số tin FAILED/CANCELLED của hội thoại tạo sau tin hệ thống (0 = chưa từng gửi). */
  failedAttempts: number;
}

export interface AutoReplyScanShopGroup {
  /** "" = không rõ shop. */
  shopName: string;
  count: number;
}

export interface AutoReplyScanRuleGroup {
  ruleId: string;
  ruleTrigger: string;
  count: number;
}

/** Response 200 của GET /api/auto-replies/scan. */
export interface AutoReplyScanResponse {
  /** ISO thời điểm scan. */
  scannedAt: string;
  /** Mốc dưới create_date đã dùng (epoch giây) = now - windowDays*86400. */
  since: number;
  windowDays: number;
  /** Tổng ứng viên tìm được (TRƯỚC khi cắt theo AUTO_REPLY_SCAN_MAX_ITEMS). */
  total: number;
  /** true nếu items bị cắt ở AUTO_REPLY_SCAN_MAX_ITEMS. */
  truncated: boolean;
  /** Sắp count giảm dần. Tính trên toàn bộ total (không chỉ phần đã cắt). */
  byShop: AutoReplyScanShopGroup[];
  /** Sắp count giảm dần. Tính trên toàn bộ total. */
  byRule: AutoReplyScanRuleGroup[];
  /** Sắp systemMessageDate TĂNG dần (cũ nhất gửi trước). */
  items: AutoReplyScanItem[];
}

/** Body của POST /api/auto-replies/scan/send. */
export interface AutoReplyResendRequest {
  conversationId: number;
}

/** Đã tạo tin + đẩy tới extension (status NEW) → FE poll /v1/messages/status/{messageId}. */
export interface AutoReplyResendSent {
  outcome: "sent";
  conversationId: number;
  /** _id hex của doc messages vừa tạo. */
  messageId: string;
  status: "NEW";
  ruleId: string;
  reply: string;
}

/** Tạo được doc nhưng không đẩy được tới extension → doc đã FAILED. FE dừng vòng lặp. */
export interface AutoReplyResendFailed {
  outcome: "failed";
  conversationId: number;
  messageId: string;
  status: "FAILED";
  reason: AutoReplyResendFailReason;
  ruleId: string;
}

/** Kiểm tra lại thấy không còn đủ điều kiện → KHÔNG gửi. FE ghi nhận rồi sang hội thoại kế (không dừng). */
export interface AutoReplyResendSkipped {
  outcome: "skipped";
  conversationId: number;
  reason: AutoReplyResendSkipReason;
}

/** Response 200 của POST /api/auto-replies/scan/send (cả 3 outcome đều HTTP 200). */
export type AutoReplyResendResult =
  | AutoReplyResendSent
  | AutoReplyResendFailed
  | AutoReplyResendSkipped;

/**
 * Tập con field FE đọc từ GET /v1/messages/status/:id (route có sẵn, trả nguyên MessageDoc
 * đã serialize). 404 sau khi đã tạo tin = doc tạm bị gộp vào bản auto-sync lúc DONE
 * (updateMessageStatus nhánh dedup xoá doc tạm) → FE coi là DONE.
 */
export interface MessageStatusSnapshot {
  _id: string;
  conversation_id: number;
  status: MessageStatus | "";
}

/** Vì sao vòng lặp gửi DỪNG (state phía FE). */
export type AutoReplyResendStopReason =
  /** User bấm Dừng. */
  | "user_stopped"
  /** POST send trả outcome "failed" (shop-unknown / no-browser). */
  | "send_failed"
  /** Poll thấy status FAILED hoặc CANCELLED. */
  | "message_failed"
  /** Quá AUTO_REPLY_RESEND_TIMEOUT_MS chưa DONE/FAILED. */
  | "timeout"
  /** POST send / poll trả HTTP lỗi (401/400/500) hoặc lỗi mạng. */
  | "http_error";

/** Trạng thái từng hội thoại trong vòng gửi (state phía FE). */
export type AutoReplyResendItemState =
  | "pending"
  | "sending"
  | "waiting"
  | "done"
  | "skipped"
  | "failed";
