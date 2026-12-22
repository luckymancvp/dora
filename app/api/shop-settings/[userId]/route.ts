import { NextResponse, type NextRequest } from "next/server";
import { requireEmail, errorResponse } from "@/lib/http/api-helpers";
import { setShopActive } from "@/lib/services/shop-settings";
import type { ShopSettingPatchResponse } from "@/lib/types/shop-settings";

// PATCH /api/shop-settings/:userId  body: { active: boolean }
// Áp dụng chung cả team; repo chưa có phân quyền nên mọi user đăng nhập đều sửa được (như order-statuses).
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ userId: string }> }) {
  try {
    const gate = await requireEmail();
    if (gate instanceof NextResponse) return gate;

    // Chỉ nhận chuỗi số nguyên dương thuần — chặn "1e3", "-1", "0x10"… mà Number() vẫn ép được.
    const { userId: raw } = await ctx.params;
    const userId = /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isSafeInteger(userId) || userId <= 0) {
      return NextResponse.json({ error: "userId không hợp lệ" }, { status: 400 });
    }

    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: "Body JSON không hợp lệ" }, { status: 400 });
    }
    if (!body || typeof body !== "object" || typeof body.active !== "boolean") {
      return NextResponse.json({ error: "active phải là boolean" }, { status: 400 });
    }

    const res: ShopSettingPatchResponse = { shop: await setShopActive(userId, body.active, gate.email) };
    return NextResponse.json(res);
  } catch (err) {
    return errorResponse(err, "PATCH /api/shop-settings/:userId");
  }
}
