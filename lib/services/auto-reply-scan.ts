import type { WithId } from "mongodb";
import {
  getConversationsCollection,
  getMessagesCollection,
} from "@/lib/db/collections";
import type { AutoReplyDoc } from "@/lib/types/etsy";
import {
  AUTO_REPLY_SCAN_MAX_ITEMS,
  AUTO_REPLY_SCAN_WINDOW_DAYS,
  type AutoReplyResendResult,
  type AutoReplyResendSkipReason,
  type AutoReplyScanItem,
  type AutoReplyScanResponse,
  type AutoReplyScanRuleGroup,
  type AutoReplyScanShopGroup,
} from "@/lib/types/auto-reply-scan";
import {
  asNumber,
  asString,
  decodeHtmlEntities,
  firstNumber,
  firstString,
  getPath,
  isObject,
} from "@/lib/services/etsy-utils";
import { loadEnabledTriggerIndex, normalizeText } from "@/lib/services/auto-reply";
import { createOutgoingMessage } from "@/lib/services/message-send";

/**
 * Scan auto reply — tìm & gửi bù tin tự động bị sót (port ý tưởng Go ProcessAutoReplyScan).
 * Contract: _workspace/01_architect_contract.md (S1–S10).
 *
 * Scan (xem trước) và Send (gửi 1 hội thoại) dùng CHUNG 2 helper thuần bên dưới
 * (`evaluateLastMessage` cho S1 a–c, `evaluateReplies` cho S3) + cùng query/projection
 * `messages` → 2 đường không thể lệch điều kiện.
 */

type TriggerIndex = Map<string, WithId<AutoReplyDoc>>;

const DAY_SECONDS = 86_400;

/** Trạng thái tin đi coi là "đã trả lời" (đã gửi / đang chờ extension gửi). */
const REPLIED_STATUSES = new Set(["DONE", "NEW", "SENDING"]);
/** Trạng thái tin đi thất bại — KHÔNG tính đã trả lời, chỉ đếm failedAttempts. */
const FAILED_STATUSES = new Set(["FAILED", "CANCELLED"]);

/** Chỉ field S3 cần — tránh kéo message/attachments/etsy đầy đủ. */
const REPLY_PROBE_PROJECTION = {
  conversation_id: 1,
  status: 1,
  created_at: 1,
  "etsy.sender_id": 1,
  "etsy.create_date": 1,
  "etsy.is_system_message": 1,
} as const;

/** Thông tin shop + tin cuối của 1 hội thoại (đọc từ doc conversations đã projection). */
interface ConversationSnapshot {
  conversationId: number;
  shopName: string;
  shopUserId: number;
  /** Phần tử cuối etsy.detail.messages, giữ nguyên dạng thô (chưa đảm bảo shape). */
  last: unknown;
}

/** Tin hệ thống cuối đã khớp rule (kết quả S1 a–c). */
interface SystemMatch {
  systemMessage: string;
  systemMessageDate: number;
  matchedTrigger: string;
  rule: WithId<AutoReplyDoc>;
}

type LastMessageEval =
  | { ok: false; reason: Exclude<AutoReplyResendSkipReason, "conversation_not_found" | "already_replied"> }
  | ({ ok: true } & SystemMatch);

interface ReplyEval {
  alreadyReplied: boolean;
  failedAttempts: number;
}

/** Đọc shop từ doc conversation. Ưu tiên user_data (bản đầy đủ) rồi tới etsy.user_data;
 * dùng firstString/firstNumber (bỏ qua chuỗi rỗng/null) giống createOutgoingMessage để
 * shopUserId dùng cho S3-ii trùng với sender_id mà tin gửi đi sẽ mang. */
function toSnapshot(doc: unknown, conversationId: number, last: unknown): ConversationSnapshot {
  return {
    conversationId,
    shopName: firstString(doc, ["user_data.shop_name", "etsy.user_data.shop_name"]),
    shopUserId: firstNumber(doc, ["user_data.user_id", "etsy.user_data.user_id"]) ?? 0,
    last,
  };
}

/**
 * HELPER DÙNG CHUNG #1 (S1 a–c): tin cuối có phải tin hệ thống, trong cửa sổ, khớp trigger?
 * Thứ tự lý do khớp thứ tự skip của contract: last_not_system → outside_window → no_rule_match.
 */
function evaluateLastMessage(last: unknown, since: number, index: TriggerIndex): LastMessageEval {
  if (!isObject(last) || last["is_system_message"] !== true) {
    return { ok: false, reason: "last_not_system" };
  }
  // create_date thiếu/sai kiểu → coi như ngoài cửa sổ (không dám gửi cho tin không rõ ngày).
  const systemMessageDate = asNumber(last["create_date"]) ?? 0;
  if (systemMessageDate < since) {
    return { ok: false, reason: "outside_window" };
  }
  const systemMessage = decodeHtmlEntities(asString(last["message"]));
  const normalized = normalizeText(systemMessage);
  const rule = normalized ? index.get(normalized) : undefined;
  if (!rule) {
    return { ok: false, reason: "no_rule_match" };
  }
  return { ok: true, systemMessage, systemMessageDate, matchedTrigger: normalized, rule };
}

/** created_at của doc messages → epoch ms (thường là Date; phòng thủ chuỗi/số). */
function toMillis(v: unknown): number | undefined {
  if (v instanceof Date) {
    const t = v.getTime();
    return Number.isFinite(t) ? t : undefined;
  }
  if (typeof v === "string" || typeof v === "number") {
    const t = new Date(v).getTime();
    return Number.isFinite(t) ? t : undefined;
  }
  return undefined;
}

/**
 * HELPER DÙNG CHUNG #2 (S3): shop đã trả lời sau tin hệ thống chưa + đếm lần gửi thất bại.
 * `probes` = doc messages của ĐÚNG hội thoại này (projection REPLY_PROBE_PROJECTION).
 * Chỉ xét doc có created_at ≥ thời điểm tin hệ thống (query đã lọc, lọc lại ở đây để
 * scan gộp nhiều hội thoại — mốc chung là min — vẫn so đúng mốc của TỪNG hội thoại).
 */
function evaluateReplies(probes: unknown[], sysDateSec: number, shopUserId: number): ReplyEval {
  const sysMs = sysDateSec * 1000;
  let alreadyReplied = false;
  let failedAttempts = 0;
  for (const p of probes) {
    if (!isObject(p)) continue;
    const createdMs = toMillis(p["created_at"]);
    if (createdMs === undefined || createdMs < sysMs) continue;
    const status = asString(p["status"]);

    // (i) tin của ta đã gửi / đang chờ gửi → không gửi trùng.
    if (REPLIED_STATUSES.has(status)) {
      alreadyReplied = true;
      continue;
    }
    if (FAILED_STATUSES.has(status)) {
      failedAttempts += 1;
      continue;
    }
    // (ii) Giả định bổ sung an toàn: doc auto-sync (status rỗng/vắng) là tin THẬT của shop
    // (không phải hệ thống) tạo sau tin hệ thống → shop đã tự trả lời trên Etsy mà
    // etsy.detail.messages của conversation chưa cập nhật. Chỉ làm GIẢM số tin gửi.
    if (status === "" && shopUserId !== 0) {
      if (getPath(p, "etsy.is_system_message") === true) continue;
      const senderId = asNumber(getPath(p, "etsy.sender_id"));
      const createDate = asNumber(getPath(p, "etsy.create_date")) ?? 0;
      if (senderId === shopUserId && createDate > sysDateSec) alreadyReplied = true;
    }
  }
  return { alreadyReplied, failedAttempts };
}

/** Query messages dùng chung cho scan (nhiều hội thoại) và send (1 hội thoại). idx_conversation_id. */
async function loadReplyProbes(conversationIds: number[], minSysDateSec: number) {
  const msgColl = await getMessagesCollection();
  return msgColl
    .find(
      {
        conversation_id: { $in: conversationIds },
        created_at: { $gte: new Date(minSysDateSec * 1000) },
      },
      { projection: REPLY_PROBE_PROJECTION },
    )
    .toArray();
}

function windowStart(nowSec: number): number {
  return nowSec - AUTO_REPLY_SCAN_WINDOW_DAYS * DAY_SECONDS;
}

/** Dòng trả về từ aggregate conversations (shape chưa đảm bảo → parse phòng thủ). */
interface ScanRow {
  etsy?: unknown;
  user_data?: unknown;
  last?: unknown;
}

/**
 * GET /api/auto-replies/scan — liệt kê hội thoại có tin hệ thống Etsy cuối cùng khớp rule
 * auto reply nhưng chưa được trả lời, trong AUTO_REPLY_SCAN_WINDOW_DAYS ngày.
 */
export async function scanMissedAutoReplies(
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<AutoReplyScanResponse> {
  const since = windowStart(nowSec);
  const convColl = await getConversationsCollection();

  const [index, rows] = await Promise.all([
    loadEnabledTriggerIndex(),
    convColl
      .aggregate<ScanRow>([
        // lastMessageDate = create_date của phần tử cuối detail.messages
        // (extractLastMessageDate) → thu hẹp điều kiện (b) bằng idx_lastMessageDate_id.
        { $match: { lastMessageDate: { $gte: since } } },
        {
          $project: {
            _id: 0,
            "etsy.conversation_id": 1,
            "etsy.user_data.user_id": 1,
            "etsy.user_data.shop_name": 1,
            "user_data.user_id": 1,
            "user_data.shop_name": 1,
            // $arrayElemAt lỗi nếu field không phải mảng → guard $isArray (payload không đảm bảo).
            last: {
              $cond: [
                { $isArray: "$etsy.detail.messages" },
                { $arrayElemAt: ["$etsy.detail.messages", -1] },
                null,
              ],
            },
          },
        },
        // Lọc thô ở DB cho nhẹ; điều kiện đầy đủ (ngày, trigger) vẫn chạy ở evaluateLastMessage.
        { $match: { "last.is_system_message": true } },
        {
          $project: {
            etsy: 1,
            user_data: 1,
            "last.is_system_message": 1,
            "last.message": 1,
            "last.create_date": 1,
          },
        },
      ])
      .toArray(),
  ]);

  // Bước 1: S1 a–c trên từng hội thoại.
  const matched: { snap: ConversationSnapshot; match: SystemMatch }[] = [];
  for (const row of rows) {
    const conversationId = asNumber(getPath(row, "etsy.conversation_id")) ?? 0;
    if (!Number.isSafeInteger(conversationId) || conversationId <= 0) continue;
    const snap = toSnapshot(row, conversationId, row.last);
    const ev = evaluateLastMessage(snap.last, since, index);
    if (!ev.ok) continue;
    matched.push({ snap, match: ev });
  }

  // Bước 2: S3 — 1 query messages cho mọi hội thoại còn lại (không N+1).
  const probesByConv = new Map<number, unknown[]>();
  if (matched.length > 0) {
    const minSysDate = Math.min(...matched.map((m) => m.match.systemMessageDate));
    const probes = await loadReplyProbes(
      matched.map((m) => m.snap.conversationId),
      minSysDate,
    );
    for (const p of probes) {
      const id = asNumber(p.conversation_id);
      if (id === undefined) continue;
      const list = probesByConv.get(id);
      if (list) list.push(p);
      else probesByConv.set(id, [p]);
    }
  }

  const all: AutoReplyScanItem[] = [];
  for (const { snap, match } of matched) {
    const rep = evaluateReplies(
      probesByConv.get(snap.conversationId) ?? [],
      match.systemMessageDate,
      snap.shopUserId,
    );
    if (rep.alreadyReplied) continue;
    all.push({
      conversationId: snap.conversationId,
      shopName: snap.shopName,
      systemMessage: match.systemMessage,
      systemMessageDate: match.systemMessageDate,
      ruleId: match.rule._id.toHexString(),
      ruleTrigger: match.rule.trigger ?? "",
      matchedTrigger: match.matchedTrigger,
      reply: match.rule.reply,
      failedAttempts: rep.failedAttempts,
    });
  }

  // Cũ nhất gửi trước (S8); tie-break theo id cho thứ tự ổn định giữa các lần scan.
  all.sort(
    (a, b) => a.systemMessageDate - b.systemMessageDate || a.conversationId - b.conversationId,
  );

  // Nhóm tính trên TOÀN BỘ ứng viên (trước khi cắt).
  const shopCounts = new Map<string, number>();
  const ruleCounts = new Map<string, AutoReplyScanRuleGroup>();
  for (const it of all) {
    shopCounts.set(it.shopName, (shopCounts.get(it.shopName) ?? 0) + 1);
    const g = ruleCounts.get(it.ruleId);
    if (g) g.count += 1;
    else ruleCounts.set(it.ruleId, { ruleId: it.ruleId, ruleTrigger: it.ruleTrigger, count: 1 });
  }
  const byShop: AutoReplyScanShopGroup[] = [...shopCounts.entries()]
    .map(([shopName, count]) => ({ shopName, count }))
    .sort((a, b) => b.count - a.count || a.shopName.localeCompare(b.shopName));
  const byRule: AutoReplyScanRuleGroup[] = [...ruleCounts.values()].sort(
    (a, b) => b.count - a.count || a.ruleTrigger.localeCompare(b.ruleTrigger),
  );

  return {
    scannedAt: new Date(nowSec * 1000).toISOString(),
    since,
    windowDays: AUTO_REPLY_SCAN_WINDOW_DAYS,
    total: all.length,
    truncated: all.length > AUTO_REPLY_SCAN_MAX_ITEMS,
    byShop,
    byRule,
    items: all.slice(0, AUTO_REPLY_SCAN_MAX_ITEMS),
  };
}

/**
 * POST /api/auto-replies/scan/send — kiểm tra lại ĐÚNG 1 hội thoại ngay trước khi gửi
 * (dữ liệu có thể đã đổi từ lúc scan: khách nhắn tiếp, tin vừa gửi xong…) rồi gửi bù.
 * actorEmail chỉ để log audit; tin gửi đi mang sender_email "" như Go cũ (S4).
 */
/**
 * Thời hạn khoá gửi bù. Chỉ cần phủ khoảng hở giữa "kiểm tra đã trả lời" và lúc doc NEW được
 * insert (createOutgoingMessage); sau đó chính doc NEW/SENDING/DONE chặn gửi trùng. Hết hạn
 * để tin bị FAILED (vd Etsy 403) vẫn gửi bù lại được ở lần scan sau.
 */
const CLAIM_TTL_MS = 2 * 60 * 1000;

export async function resendMissedAutoReply(
  conversationId: number,
  actorEmail: string,
): Promise<AutoReplyResendResult> {
  const result = await evaluateAndSend(conversationId, actorEmail);
  const reason = result.outcome === "sent" ? "-" : result.reason;
  console.log(
    `[auto-reply-scan] actor=${actorEmail} conv=${conversationId} outcome=${result.outcome} reason=${reason}`,
  );
  return result;
}

async function evaluateAndSend(
  conversationId: number,
  actorEmail: string,
): Promise<AutoReplyResendResult> {
  const since = windowStart(Math.floor(Date.now() / 1000));
  const convColl = await getConversationsCollection();

  const [index, conv] = await Promise.all([
    loadEnabledTriggerIndex(),
    convColl.findOne(
      { "etsy.conversation_id": conversationId },
      {
        projection: {
          "etsy.detail.messages": { $slice: -1 },
          "user_data.user_id": 1,
          "user_data.shop_name": 1,
          "etsy.user_data.user_id": 1,
          "etsy.user_data.shop_name": 1,
        },
      },
    ),
  ]);
  if (!conv) return { outcome: "skipped", conversationId, reason: "conversation_not_found" };

  const msgs = getPath(conv, "etsy.detail.messages");
  const last = Array.isArray(msgs) && msgs.length > 0 ? msgs[msgs.length - 1] : undefined;
  const snap = toSnapshot(conv, conversationId, last);

  const ev = evaluateLastMessage(snap.last, since, index);
  if (!ev.ok) return { outcome: "skipped", conversationId, reason: ev.reason };

  const probes = await loadReplyProbes([conversationId], ev.systemMessageDate);
  const rep = evaluateReplies(probes, ev.systemMessageDate, snap.shopUserId);
  if (rep.alreadyReplied) return { outcome: "skipped", conversationId, reason: "already_replied" };

  // Giành quyền gửi nguyên tử: 2 tab/2 người chạy cùng danh sách thì chỉ 1 bên qua được.
  const now = new Date();
  const claim = await convColl.updateOne(
    {
      "etsy.conversation_id": conversationId,
      $or: [
        { "auto_reply_scan_claim.sys_date": { $ne: ev.systemMessageDate } },
        { "auto_reply_scan_claim.at": { $lt: new Date(now.getTime() - CLAIM_TTL_MS) } },
      ],
    },
    { $set: { auto_reply_scan_claim: { sys_date: ev.systemMessageDate, at: now, by: actorEmail } } },
  );
  if (claim.matchedCount === 0) {
    return { outcome: "skipped", conversationId, reason: "already_replied" };
  }

  const ruleId = ev.rule._id.toHexString();
  // skipLearning: tin tự động không phải câu trả lời của nhân viên → không nạp AI learning.
  const created = await createOutgoingMessage(conversationId, ev.rule.reply, "", [], {
    skipLearning: true,
  });
  if (created.status === "FAILED") {
    return {
      outcome: "failed",
      conversationId,
      messageId: created.id,
      status: "FAILED",
      // reason luôn có khi FAILED; mặc định "no-browser" phòng trường hợp vắng.
      reason: created.reason ?? "no-browser",
      ruleId,
    };
  }
  return {
    outcome: "sent",
    conversationId,
    messageId: created.id,
    status: "NEW",
    ruleId,
    reply: ev.rule.reply,
  };
}
