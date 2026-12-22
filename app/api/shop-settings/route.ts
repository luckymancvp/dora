import { NextResponse } from "next/server";
import { requireEmail, errorResponse } from "@/lib/http/api-helpers";
import { listShopSettings } from "@/lib/services/shop-settings";
import type { ShopSettingsListResponse } from "@/lib/types/shop-settings";

// GET /api/shop-settings — mọi shop (gồm cả shop inactive để bật lại) + trạng thái active.
export async function GET() {
  try {
    const gate = await requireEmail();
    if (gate instanceof NextResponse) return gate;
    const body: ShopSettingsListResponse = { shops: await listShopSettings() };
    return NextResponse.json(body);
  } catch (err) {
    return errorResponse(err, "GET /api/shop-settings");
  }
}
