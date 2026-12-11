import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { scanMissedAutoReplies } from "@/lib/services/auto-reply-scan";

// Luôn đọc dữ liệu mới nhất (danh sách ứng viên đổi theo từng phút).
export const dynamic = "force-dynamic";

// GET /api/auto-replies/scan — xem trước các hội thoại sót auto reply (không gửi gì).
export async function GET() {
  try {
    const session = await auth();
    if (!session?.user?.email) {
      return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
    }
    const result = await scanMissedAutoReplies();
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[GET /api/auto-replies/scan]", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
