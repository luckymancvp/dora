import type { ObjectId } from "mongodb";
import type { PresetKey } from "@/lib/dashboard/date-presets";

/**
 * Raw Etsy payload — giữ nguyên dạng tự do để đảm bảo chính xác.
 * Mirror field `etsy bson.M` trong dora-backend (models/conversation.go, models/message.go).
 */
export type EtsyRaw = Record<string, unknown>;

/**
 * Trạng thái gửi message — mirror models/message.go (MessageStatus).
 * CANCELLED: Mera huỷ tin còn NEW (route huỷ CAS) — với extension có cap `claim_v2` nghĩa là
 * chắc chắn chưa gửi Etsy.
 */
export type MessageStatus = "NEW" | "SENDING" | "DONE" | "FAILED" | "CANCELLED";

/**
 * Collection `conversations` — key upsert: etsy.conversation_id
 * Mirror dora-backend/models/conversation.go
 */
export interface ConversationDoc {
  _id?: ObjectId;
  etsy: EtsyRaw;
  user_data?: EtsyRaw | null;
  tags: string[];
  note: string;
  /** Ghi chú nhiều người dùng (thread). Mỗi note do 1 nhân viên tạo, tự sửa/xoá. */
  notes?: NoteEntry[];
  /** Gợi ý AI gần nhất (agree/neutral/apologize + tag). Mirror DORA suggested_messages. */
  suggested_messages?: AIResponse | null;
  /** Trạng thái đơn trên sheet (denormalized từ sheet_rows.values.Status). Dùng để lọc nhanh. */
  sheetStatuses?: string[];
  lastMessageDate: number;
  /**
   * Khoá ngắn hạn của "Scan auto reply" (lib/services/auto-reply-scan.ts): ai đang gửi bù cho
   * tin hệ thống nào. Chặn 2 tab/2 người cùng gửi trùng; tự hết hạn để lần gửi lỗi được thử lại.
   */
  auto_reply_scan_claim?: { sys_date: number; at: Date; by: string };
  created_at: Date;
  updated_at: Date;
}

/** 1 phương án trả lời do AI sinh — label (cho nhân viên chọn) + text (gửi cho khách). */
export interface AISuggestionOption {
  /** Nhãn ngắn mô tả hướng tiếp cận của đáp án (tiếng Việt, cho nhân viên). */
  label: string;
  /** Nội dung tin nhắn hoàn chỉnh, sẵn sàng gửi (đúng ngôn ngữ của khách). */
  text: string;
}

/**
 * Kết quả gợi ý AI cho 1 hội thoại.
 * 3 phương án trả lời (hướng tiếp cận khác nhau, không ép tông cứng) + tag phân loại.
 */
export interface AIResponse {
  options: AISuggestionOption[];
  suggested_tag?: string;
  tag_reason?: string;
}

/** 1 ghi chú lưu trong conversation doc (top-level field `notes`). */
export interface NoteEntry {
  id: string;
  authorEmail: string;
  body: string;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Collection `messages` — dedup theo etsy.conversation_message_id
 * Mirror dora-backend/models/message.go
 */
export interface MessageDoc {
  _id?: ObjectId;
  etsy: EtsyRaw;
  conversation_id: number;
  message: string;
  attachments: string[];
  sender_email: string;
  status: MessageStatus | "";
  /** Browser extension được đẩy tin (presence lúc publish) — Mera đọc target_caps để biết có huỷ an toàn không. */
  target_client_id?: string;
  /** Cap của extension đó; [] = extension cũ (claim lỗi vẫn có thể gửi). */
  target_caps?: string[];
  created_at: Date;
  updated_at: Date;
}

/**
 * Collection `auto_reply_messages` — quy tắc tự trả lời.
 * Mirror dora-backend/models/auto_reply_message.go.
 * Khớp khi normalized incoming === 1 trong normalized_triggers (so khớp token tuyệt đối).
 */
export interface AutoReplyDoc {
  _id?: ObjectId;
  email: string;
  trigger: string;
  normalized_triggers: string[];
  reply: string;
  enabled: boolean;
  created_at: Date;
  updated_at: Date;
}

/** Body của POST /v1/extension/conversations/sync (Etsy message-list-data). */
export interface ConversationSyncBody {
  conversations?: EtsyRaw[];
  user_data?: EtsyRaw | null;
  [key: string]: unknown;
}

/** Body của POST /v1/extension/messages/sync. */
export interface MessageSyncBody {
  messages?: EtsyRaw[];
}

/**
 * Collection `order_messages` — 1 doc / 1 lần bấm "Nhắn khách" ở trang Orders.
 * Trước đây luồng này fire-and-forget: extension báo DONE/FAILED về một endpoint
 * KHÔNG tồn tại ở repo nào, nên gửi hỏng (ảnh lỗi, Etsy từ chối) mà UI vẫn báo
 * thành công. Doc này là nơi trạng thái thật được ghi để UI đọc lại.
 */
export interface OrderMessageDoc {
  _id?: ObjectId;
  /** randomUUID do POST /api/orders/message sinh — khoá tra trạng thái. */
  id: string;
  shop_name: string;
  order_id: string;
  message: string;
  attachments: string[];
  /** Email nhân viên bấm gửi; rỗng khi gọi bằng x-api-key (Apps Script). */
  sender_email: string;
  status: MessageStatus;
  /** convo_id Etsy mà extension đã gửi vào (0 nếu chưa biết). */
  convo_id?: number;
  /** Lý do thất bại do extension báo về. */
  error?: string;
  /** id tin đứng trước cùng đơn (Mera tách nhiều lô): lô trước hỏng/huỷ thì extension không gửi lô này. */
  after_id?: string;
  /** Browser extension được đẩy tin + cap của nó ([] = extension cũ). Ghi ngay sau publish. */
  target_client_id?: string;
  target_caps?: string[];
  /** Claim NEW→SENDING của extension (claimed_by = client_id trong body claim). */
  claimed_at?: Date;
  claimed_by?: string;
  /** Mera huỷ khi còn NEW (POST /api/machine/order-messages/:id/cancel). */
  cancelled_at?: Date;
  cancelled_by?: string;
  /** Trạng thái ngay trước DONE; late_done = DONE tới sau FAILED/CANCELLED (đã gửi Etsy thật). */
  done_from?: MessageStatus;
  late_done?: boolean;
  created_at: Date;
  updated_at: Date;
}

/**
 * Body của POST /v1/extension/order-conversations/sync.
 * `convo` là payload RAW của Etsy mission-control (orders/convos/{orderId}) — KHÔNG map
 * ở extension vì shape chưa chốt; parse ở server để sửa được mà không phải build lại extension.
 */
export interface OrderConversationSyncBody {
  shop_name?: string;
  shop_id?: number;
  orders?: { order_id?: number | string; convo?: unknown }[];
}

// ---- DTO gọn cho frontend (KHÔNG trả nguyên blob etsy) ----

/** 1 dòng hội thoại trong sidebar. */
export interface ConversationListItem {
  conversationId: number;
  name: string;
  avatar: string;
  excerpt: string;
  lastMessageDate: number;
  messageCount: number;
  hasReplied: boolean;
  shopUserId: number;
  /** Tag cấp hội thoại (ConversationDoc.tags) — hiển thị pill ở dòng danh sách. */
  tags: string[];
}

/** 1 tin nhắn trong khung chat. */
export interface MessageItem {
  id: string;
  message: string;
  senderId: number;
  fromMe: boolean;
  createDate: number;
  messageOrder: number;
  isSystem: boolean;
  images: string[];
  /** Email nhân viên đã gửi (tin đi); rỗng với tin từ Etsy. */
  senderEmail: string;
  /** Tên/avatar nhân viên gửi (join từ users). */
  senderName: string;
  senderAvatar: string;
}

/** Shop kèm trạng thái online (filter theo shop). */
export interface ShopItem {
  userId: number;
  shopName: string;
  avatar: string;
  online: boolean;
}

/** Bộ lọc danh sách hội thoại. */
export interface ConversationFilters {
  search: string;
  notReplied: boolean;
  hasOrder: boolean;
  orderHelp: boolean;
  hasNote: boolean;
  shopIds: number[];
  /** Lọc theo tag (khớp bất kỳ tag nào trong danh sách). */
  tags: string[];
  /** Lọc theo trạng thái đơn trên sheet (khớp bất kỳ status nào). */
  sheetStatuses: string[];
  /** Thứ tự sắp xếp theo thời gian tin nhắn cuối. "asc" = cũ nhất trước. */
  sort: "asc" | "desc";
  /**
   * Preset thời gian đang chọn — CHỈ phục vụ UI (highlight nút, nhãn lịch).
   * KHÔNG serialize thành query param: from/to đã quyết định hoàn toàn kết quả.
   */
  datePreset: PresetKey;
  /**
   * Mốc đầu khoảng lọc `lastMessageDate` (unix giây). null = không giới hạn.
   * BẮT BUỘC là giá trị đã SNAPSHOT (tính 1 lần trong event handler / initializer
   * của useState), KHÔNG được tính lại trong thân render: rangeForPreset() đọc
   * Date.now() nên nếu tính mỗi lần render thì queryKey đổi liên tục → refetch vô hạn.
   */
  from: number | null;
  /** Mốc cuối khoảng lọc `lastMessageDate` (unix giây). null = không giới hạn. Cùng quy tắc snapshot như `from`. */
  to: number | null;
  /**
   * Chỉ lấy hội thoại có `etsy.message_count` < giá trị này. null = không lọc.
   * Lọc ở SERVER (không phải client) để `total` khớp đúng tập người dùng thấy.
   */
  maxMessages: number | null;
  /**
   * Chỉ lấy hội thoại đã chờ ≥ N giờ (lastMessageDate <= now - N*3600). null = không lọc.
   * Gửi nguyên N (số nguyên, ổn định) — server tự tính mốc cutoff theo giờ server,
   * nhờ vậy KHÔNG có giá trị phụ thuộc Date.now() nằm trong queryKey.
   */
  waitingHours: number | null;
}

/**
 * Baseline bộ lọc hội thoại: rỗng + All Time. Dùng để spread rồi override, nhờ đó
 * thêm field mới vào ConversationFilters không làm hỏng các nơi dựng filter.
 * KHÔNG chứa giá trị phụ thuộc thời gian → an toàn khi đặt ở module scope.
 */
export const DEFAULT_CONVERSATION_FILTERS: ConversationFilters = {
  search: "",
  notReplied: false,
  hasOrder: false,
  orderHelp: false,
  hasNote: false,
  shopIds: [],
  tags: [],
  sheetStatuses: [],
  sort: "desc",
  datePreset: "all",
  from: null,
  to: null,
  maxMessages: null,
  waitingHours: null,
};

/** 1 ghi chú trả về client (đã join tên/avatar tác giả). */
export interface NoteItem {
  id: string;
  body: string;
  authorEmail: string;
  authorName: string;
  authorAvatar: string;
  /** unix seconds (để tái dùng timeAgo). */
  createdAt: number;
  updatedAt: number;
  /** true nếu note thuộc về user đang đăng nhập (được phép sửa/xoá). */
  mine: boolean;
}

/** Phản hồi danh sách ghi chú của 1 hội thoại. */
export interface NotesResponse {
  conversationId: number;
  items: NoteItem[];
}

/** Phản hồi danh sách tag của 1 hội thoại. */
export interface TagsResponse {
  conversationId: number;
  tags: string[];
}

/** Số lượng hội thoại gắn 1 tag (dùng cho dropdown lọc). */
export interface TagStat {
  tag: string;
  count: number;
}

/** Phản hồi thống kê tag. */
export interface TagStatsResponse {
  stats: TagStat[];
}

/** Phản hồi list có cursor để load tiếp. */
export interface ConversationListResponse {
  items: ConversationListItem[];
  nextCursor: string | null;
  /**
   * Tổng số hội thoại khớp BỘ LỌC (không gồm clause cursor) — mẫu số thật cho UI.
   * CHỈ được tính ở trang ĐẦU (request không có `cursor`); các trang sau trả `null`
   * để không đánh countDocuments lặp lại với cùng một filter.
   * → Consumer PHẢI đọc total ở trang đầu: `data.pages[0]?.total`.
   */
  total: number | null;
}

/** 1 ảnh khách upload ("Your Photo") cho 1 transaction (etsy personalization file). */
export interface PersonalizationFile {
  url: string;
  thumbnailUrl: string;
  filename: string;
}

/**
 * Document collection `personalization_files` — 1 doc / 1 receipt (order).
 * Mirror dora-backend/models/personalization_file.go. Lưu tách khỏi conversation
 * để không bị shallow-merge của conversation sync ghi đè (GET 1 lần).
 */
export interface PersonalizationFileDoc {
  _id?: ObjectId;
  receipt_id: number;
  shop_name?: string;
  transactions: { transaction_id: number; files: { url: string; thumbnail_url: string; filename: string }[] }[];
  fetched_at?: Date;
  updated_at?: Date;
}

/** 1 dòng sản phẩm trong đơn (receipt_history[].transactions). */
export interface ReceiptTransaction {
  transactionId: number;
  title: string;
  image: string;
  quantity: number;
  value: string;
  /** Ảnh khách upload trực tiếp (enrich từ extension qua endpoint personalization-files). */
  personalizationFiles: PersonalizationFile[];
}

/** 1 đơn hàng trong lịch sử mua của khách (etsy.buyer_info.receipt_history). */
export interface ReceiptHistoryItem {
  receiptId: number;
  date: string;
  value: string;
  state: string;
  isShipped: boolean;
  isDigitalDelivery: boolean;
  totalQty: number;
  transactions: ReceiptTransaction[];
  /** Đơn được nhân viên gắn tay với hội thoại ở Mera Fulfill (không có trong receipt_history). */
  linkedFromMera?: boolean;
}

/** Phản hồi chi tiết hội thoại cho sidebar phải (receipt_history + store để map sheet). */
export interface ConversationDetailResponse {
  conversationId: number;
  /** Tên shop/store (user_data.shop_name) — dùng để ưu tiên dò sheet đúng store. */
  storeName: string;
  receiptHistory: ReceiptHistoryItem[];
}

// ---- Orders (collection dora-master.etsy_orders) ----

/**
 * Collection `dora-master.etsy_orders` — 1 doc / 1 đơn Etsy.
 * Mirror dora-backend/models/etsy_order.go: `data` là raw order (đã enrich
 * `buyer` + `order_state_name`); key upsert là data.order_id.
 */
export interface EtsyOrderDoc {
  _id?: ObjectId;
  data: EtsyRaw;
  created_at: Date;
  updated_at: Date;
}

/** Tab trên trang Orders (mirror Etsy: New / Completed). */
export type OrderTab = "New" | "Completed";

/** 1 dòng personalization của khách — label = câu hỏi Etsy, value = câu trả lời. */
export interface OrderPersonalization {
  /** Nhãn câu hỏi (vd "Personalization", "Back Side", "Your Photo"). */
  label: string;
  /** Câu trả lời của khách (giữ xuống dòng để render multi-line). */
  value: string;
}

/** 1 dòng sản phẩm trong đơn (data.transactions[]). */
export interface OrderTransaction {
  transactionId: number;
  listingId: number;
  title: string;
  /** Ảnh sản phẩm (product.image_url_75x75). */
  image: string;
  quantity: number;
  /** Các variation thường (Size/Color/Style…), KHÔNG gồm Personalization. */
  variations: { property: string; value: string }[];
  /**
   * TẤT CẢ dòng personalization của khách (1 đơn có thể nhiều: "Personalization",
   * "Back Side", "Your Photo"…). Giữ nguyên thứ tự & nhãn — KHÔNG gộp/ghi đè.
   */
  personalizations: OrderPersonalization[];
  /** Ảnh khách upload ("Your Photo") — enrich từ personalization_files theo transaction_id. */
  personalizationFiles: PersonalizationFile[];
}

/** 1 mã tracking của 1 shipment (1 đơn có thể có NHIỀU shipment/tracking). */
export interface TrackingEntry {
  tracking_code: string;
  carrier_name: string;
  tracking_url: string;
  is_shipped: boolean;
  is_delivered: boolean;
}

/**
 * Document collection `dora-master.order_tracking` — 1 doc / 1 đơn, NHIỀU tracking.
 * Lưu tracking thật mà extension GET qua /shipments/by-order khi fetch đơn — vì
 * payload list order của Etsy KHÔNG nhúng số tracking. Mỗi đơn có thể nhiều shipment.
 */
export interface OrderTrackingDoc {
  _id?: ObjectId;
  order_id: number;
  trackings: TrackingEntry[];
  updated_at: Date;
}

/**
 * Document collection `dora-master.order_conversations` — 1 doc / 1 đơn.
 * Hội thoại LẤY TỪ TRANG ĐƠN (mission-control), khác hẳn `conversations`:
 * thread khách guest / khách chưa trả lời KHÔNG nằm trong inbox nên vòng sync
 * conversation không bao giờ thấy. Lưu nguyên `etsy` để parse lại được khi cần.
 */
export interface OrderConversationDoc {
  _id?: ObjectId;
  order_id: number;
  shop_id?: number;
  shop_name?: string;
  /** convo_id Etsy; null khi đơn chưa có hội thoại nào. */
  conversation_id: number | null;
  /** Payload RAW từ Etsy (đã bóc lớp bọc `convo` nếu có). */
  etsy: EtsyRaw;
  /** Số tin parse được ở lần ghi gần nhất (để soi nhanh khi parser lệch shape). */
  message_count: number;
  fetched_at: Date;
  created_at: Date;
  updated_at: Date;
}

/** 1 tracking đã resolve cho frontend. */
export interface OrderTracking {
  code: string;
  carrier: string;
  url: string;
  isDelivered: boolean;
}

/** Trạng thái giao của đơn (từ data.fulfillment, không cần fetch thêm). */
export interface OrderShipping {
  /** Tóm tắt tracking_status của Etsy: "Delivered" / "In transit"… ("" nếu chưa ship). */
  statusSummary: string;
  wasShipped: boolean;
  /** unix giây ship thật (0 nếu chưa). */
  shipDate: number;
}

/** Địa chỉ giao hàng (data.fulfillment.to_address). */
export interface OrderAddress {
  name: string;
  line1: string;
  line2: string;
  city: string;
  state: string;
  zip: string;
  country: string;
}

/** 1 đơn hàng trên trang Orders (DTO gọn cho frontend). */
export interface OrderListItem {
  id: string;
  orderId: number;
  /** unix giây (data.order_date) — dùng group theo ngày + format. */
  orderDate: number;
  /** Tên shop đã resolve (có thể rỗng nếu không xác định được). */
  shopName: string;
  /** Trạng thái thô từ Etsy (data.order_state_name) — hiển thị pill. */
  stateName: string;
  tab: OrderTab;
  buyerName: string;
  /** Tổng tiền đã format (vd "AU$35.39"). */
  total: string;
  /** Mã/coupon đã áp (rỗng nếu không có). */
  coupon: string;
  /** unix giây dự kiến dispatch (0 nếu không có). */
  dispatchBy: number;
  /** Phương thức giao (vd "Standard Delivery"). */
  shippingMethod: string;
  /** Trạng thái giao từ data order (Delivered/Shipped + ngày). */
  shipping: OrderShipping;
  /** unix giây Etsy đánh dấu đơn hoàn tất (fulfillment.completed_date; 0 nếu chưa). */
  completedDate: number;
  /** Đơn đã bị huỷ (data.is_canceled). */
  isCanceled: boolean;
  /** Đơn thuần digital/download (fulfillment.is_fully_digital hoặc data.is_download_only). */
  isDigital: boolean;
  /** Đơn đã hoàn tiền toàn phần hoặc một phần (payment.is_*_refunded). */
  isRefunded: boolean;
  /** Ghi chú khách để lại lúc đặt (data.notes.note_from_buyer; "" nếu không có). */
  noteFromBuyer: string;
  /** Khách đánh dấu đơn là quà (data.is_gift). */
  isGift: boolean;
  /** Lời nhắn quà tặng (data.gift_message; "" nếu không có). */
  giftMessage: string;
  /** Danh sách tracking thật (1 đơn có thể nhiều mã); rỗng nếu chưa GET. */
  trackings: OrderTracking[];
  toAddress: OrderAddress;
  transactions: OrderTransaction[];
}

/**
 * Cách sắp xếp danh sách đơn (mirror dropdown "Sort by" của Etsy).
 * "completed" = theo ngày hoàn tất, "destination" = theo nước nhận.
 */
export type OrderSort = "newest" | "oldest" | "completed" | "destination";

/** Khoảng thời gian lọc (tính lùi từ hiện tại). "all" = không lọc. */
export type OrderDateRange = "all" | "30d" | "90d" | "365d";

/**
 * Nhóm "Delivery" của Etsy vốn là trạng thái shipping LABEL, nằm trong
 * fulfillment.shipments[] — mảng này LUÔN RỖNG trong data ta sync về nên không
 * lọc được. Ở đây map sang trạng thái HOÀN TIỀN của đơn (payment.is_*_refunded):
 * dữ liệu có thật và sát nhu cầu vận hành hơn.
 */
export type OrderDelivery = "all" | "refund" | "purchased";

/** Trạng thái hoàn tất (mirror nhóm "Completed status" của Etsy). */
export type OrderCompletedStatus =
  | "all"
  | "pre-transit"
  | "in-transit"
  | "delivered"
  | "no-tracking"
  | "cancelled"
  | "digital";

/**
 * Lọc theo hạn dispatch (mirror "Dispatch by date" của Etsy), trên
 * fulfillment.expected_ship_date — cùng field card hiện "Dispatches by".
 * "overdue" = đã quá hạn mà CHƯA ship; "none" = đơn không có hạn dispatch.
 */
export type OrderDispatchBy = "all" | "overdue" | "today" | "tomorrow" | "week" | "none";

/** Giá trị đặc biệt cho filter Destination: "mọi nước còn lại" (ngoài danh sách facet). */
export const DESTINATION_OTHER = "__other";

/** Bộ lọc danh sách đơn. */
export interface OrderFilters {
  search: string;
  shopName: string;
  tab: OrderTab;
  page: number;
  sort: OrderSort;
  dateRange: OrderDateRange;
  dispatchBy: OrderDispatchBy;
  delivery: OrderDelivery;
  status: OrderCompletedStatus;
  /** "" = tất cả nước | tên nước chính xác | DESTINATION_OTHER. */
  destination: string;
  hasNote: boolean;
  isGift: boolean;
  isPersonalized: boolean;
}

/**
 * Giá trị mặc định của bộ lọc — dùng chung cho state khởi tạo, nút "Reset filters",
 * và để hook bỏ qua param còn ở mặc định khi build URL.
 */
export const DEFAULT_ORDER_FILTERS: OrderFilters = {
  search: "",
  shopName: "",
  tab: "New",
  page: 1,
  sort: "newest",
  dateRange: "all",
  dispatchBy: "all",
  delivery: "all",
  status: "all",
  destination: "",
  hasNote: false,
  isGift: false,
  isPersonalized: false,
};

/** 1 dòng facet nước nhận — dựng từ dữ liệu thật thay vì hardcode 3 dòng như Etsy. */
export interface OrderCountryFacet {
  country: string;
  count: number;
}

/** Phản hồi GET /api/orders (phân trang offset/page). */
export interface OrdersResponse {
  items: OrderListItem[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  /** Số đơn theo từng tab (tính trên cùng filter search/shop) để hiện badge. */
  tabCounts: { New: number; Completed: number };
  /**
   * Nước nhận có thật trong tập đã lọc (KHÔNG áp chính filter destination, để
   * người dùng còn thấy đường đổi sang nước khác), kèm số đơn.
   */
  facets: { countries: OrderCountryFacet[] };
}

/** Tin nhắn đang gửi (chưa được Etsy xác nhận) — hiển thị tách khỏi list đã fetch. */
export interface PendingMessage {
  localId: string;
  serverId: string | null;
  text: string;
  status: "sending" | "failed";
  /** Lý do gửi hỏng (nếu server báo): chưa xác định shop / không có browser online. */
  reason?: "shop-unknown" | "no-browser";
}

/** Phản hồi messages có cursor (load tin cũ hơn). */
export interface MessageListResponse {
  conversationId: number;
  shopUserId: number;
  name: string;
  avatar: string;
  items: MessageItem[];
  nextCursor: string | null;
}

// ---- DTO Dashboard / Analytics ----

/** Bộ lọc chung cho các API analytics (from/to là unix giây; rỗng = All Time). */
export interface AnalyticsFilters {
  from: number | null;
  to: number | null;
  shopIds: number[];
}

/** 1 hội thoại chưa trả lời (rút gọn) — dùng cho dropdown + nút mở nhiều tab. */
export interface UnreadConvItem {
  conversationId: number;
  name: string;
  avatar: string;
  lastMessageDate: number;
  /** Tên shop — để bảng "mở nhiều" phân biệt hội thoại của shop nào (nhất là khi gộp theo tag). */
  shop?: string;
}

/** Tổng quan 3 thẻ (Total/Unread/Completed). */
export interface OverviewTotals {
  total: number;
  unread: number;
  completed: number;
}

/** 1 dòng shop trong Message Overview. */
export interface ShopOverviewRow {
  shopId: number;
  shopName: string;
  online: boolean;
  total: number;
  unread: number;
  completed: number;
  unreadConversations: UnreadConvItem[];
}

/** Phản hồi GET /api/analytics/overview. */
export interface MessageOverviewResponse {
  totals: OverviewTotals;
  shopBreakdown: ShopOverviewRow[];
}

/** 1 dòng chỉ số shop (Phân tích shop). */
export interface ShopMetricRow {
  shopId: number;
  shopName: string;
  /** Số hội thoại trong khoảng. */
  conversations: number;
  /** Số đơn (distinct transaction_id trong receipt_history của khách). */
  orders: number;
}

/** Chỉ số có thể vẽ biểu đồ trong panel Phân tích shop. */
export type ShopMetricKey = "conversations" | "orders";

/** Phản hồi GET /api/analytics/shops. */
export interface ShopAnalyticsResponse {
  items: ShopMetricRow[];
}

/** 1 dòng nhân viên trong Agent Performance. */
export interface AgentPerfRow {
  senderEmail: string;
  messageCount: number;
  conversationCount: number;
}

/** Phản hồi GET /api/analytics/agent-performance. */
export interface AgentPerformanceResponse {
  items: AgentPerfRow[];
}

/** 1 dòng nhân viên trong panel "Hiệu quả gợi ý AI". */
export interface AiAgentMetricRow {
  senderEmail: string;
  withSuggestion: number; // số lần gửi khi CÓ gợi ý
  used: number; // số lần dùng gợi ý (gửi y hệt + có sửa)
  usageRate: number; // % dùng gợi ý (0..100)
}

/** Chỉ số hiển thị trên panel Hiệu quả gợi ý AI (nút chuyển giống Phân tích shop). */
export type AiMetricKey = "used" | "usageRate";

/** Phản hồi GET /api/analytics/ai-effectiveness. */
export interface AiEffectivenessResponse {
  items: AiAgentMetricRow[];
}

/** 1 dòng tag trong Tags Overview. `untagged=true` là bucket "No Tag". */
export interface TagOverviewRow {
  tag: string;
  untagged: boolean;
  total: number;
  unread: number;
  /** = max(total - unread, 0), tính ở server (giống ShopOverviewRow.completed). */
  completed: number;
  unreadConversations: UnreadConvItem[];
}

/** Phản hồi GET /api/analytics/tags-overview. */
export interface TagsOverviewResponse {
  totals: OverviewTotals;
  tags: TagOverviewRow[];
}

/**
 * Phạm vi 1 danh sách "tin đã xong" — khớp đúng 1 dòng trong bảng Tag hoặc bảng Shop.
 * Query string tương ứng (đúng 1 trong 3): `tag=<tên>` | `untagged=1` | `shopId=<số>`.
 * shopId=0 = dòng "Chưa xác định shop" (user_data.user_id thiếu/không phải số dương).
 */
export type CompletedScope =
  | { kind: "tag"; tag: string }
  | { kind: "untagged" }
  | { kind: "shop"; shopId: number };

/** Phản hồi GET /api/analytics/completed-conversations (lazy, chỉ gọi khi bấm mở). */
export interface CompletedConversationsResponse {
  /** Mới nhất trước, tối đa COMPLETED_LIST_LIMIT phần tử. `shop` có khi quy được về shop. */
  items: UnreadConvItem[];
  /** Tổng số hội thoại đã xong khớp phạm vi (KHÔNG bị cắt) — cùng điều kiện với cột "Đã xong". */
  total: number;
  /** true khi total > items.length (bị cắt theo giới hạn). */
  truncated: boolean;
}

/** Giới hạn số hội thoại đã xong trả về cho 1 lần mở (server cắt, UI báo khi truncated). */
export const COMPLETED_LIST_LIMIT = 500;

/** Collection `message_templates` — mẫu câu sẵn do nhân viên tạo. */
export interface MessageTemplateDoc {
  _id?: ObjectId;
  email: string;
  title: string;
  content: string;
  created_at: Date;
  updated_at: Date;
}

/** DTO mẫu câu sẵn trả về client. */
export interface MessageTemplate {
  _id: string;
  email: string;
  title: string;
  content: string;
  created_at: string;
  updated_at: string;
}

/**
 * Collection `reply_examples` — ví dụ trả lời THẬT của nhân viên, dùng few-shot
 * động (GĐ2). embedding là vector của customerSnippet để truy xuất case tương tự.
 */
export interface ReplyExampleDoc {
  _id?: ObjectId;
  shopId: number; // = shopUserId của hội thoại (định danh shop)
  shopName?: string;
  intentTag: string; // tag phân loại (có thể "")
  customerSnippet: string; // tin khách kích hoạt (nguồn để embed)
  staffReply: string; // tin nhân viên đã gửi
  embedding: number[]; // vector của customerSnippet
  source: "seed" | "sent"; // seed = backfill lịch sử; sent = học từ tin gửi (GĐ3)
  dedupKey: string; // sha1(shopId|customer|reply) — chống trùng, seed idempotent
  created_at: Date;
}

/** Kết quả sử dụng gợi ý khi nhân viên gửi tin (đo lường GĐ3). */
export type SuggestionOutcome = "sent_asis" | "edited" | "custom" | "no_suggestion";

/**
 * Collection `ai_suggestion_events` — mỗi lần nhân viên gửi tin, ghi 1 event để
 * đo tỉ lệ gợi ý được dùng (acceptance rate) theo thời gian & theo intent.
 */
export interface AiSuggestionEventDoc {
  _id?: ObjectId;
  conversationId: number;
  shopId: number;
  shopName?: string;
  intentTag: string;
  outcome: SuggestionOutcome;
  hadSuggestion: boolean; // có gợi ý AI tại thời điểm gửi không
  similarity: number; // độ giống tin gửi vs gợi ý gần nhất (0..1)
  createdBy: string; // email nhân viên gửi
  created_at: Date;
}
