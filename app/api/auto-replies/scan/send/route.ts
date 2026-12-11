import { NextResponse, type NextRequest } from "next/server";
import { auth } from "@/auth";
import { resendMissedAutoReply } from "@/lib/services/auto-reply-scan";

// POST /api/auto-replies/scan/send  body: { conversationId: number }
// Kiểm tra lại 1 hội thoại rồi gửi bù auto reply. Cả 3 outcome (sent/failed/skipped) đều 200.
export async function POST(req: NextRequest) {
  try {
    const session = await auth();
    const email = session?.user?.email;
    if (!email) {
      return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
    }
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      body = null;
    }
    // Chỉ nhận số nguyên dương (không nhận chuỗi) — tránh gửi nhầm do ép kiểu lỏng.
    const conversationId =
      typeof body === "object" && body !== null
        ? (body as { conversationId?: unknown }).conversationId
        : undefined;
    if (
      typeof conversationId !== "number" ||
      !Number.isSafeInteger(conversationId) ||
      conversationId <= 0
    ) {
      return NextResponse.json({ error: "conversationId không hợp lệ" }, { status: 400 });
    }
    const result = await resendMissedAutoReply(conversationId, email);
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[POST /api/auto-replies/scan/send]", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
