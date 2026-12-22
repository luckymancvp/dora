import { NextResponse, type NextRequest } from "next/server";
import { getShops } from "@/lib/services/shop-read";
import { getInactiveShopUserIds } from "@/lib/services/shop-settings";

// GET /api/shops — danh sách shop + trạng thái online (Ably presence all-shops).
// ?activeOnly=1 — bỏ shop inactive (chỉ bộ lọc Shop của Inbox dùng). Không param ⇒ hành vi cũ:
// Orders/Tracking/cron và map tên shop vẫn cần đủ mọi shop.
export async function GET(req: NextRequest) {
  try {
    const activeOnly = req.nextUrl.searchParams.get("activeOnly") === "1";
    if (!activeOnly) {
      const shops = await getShops();
      return NextResponse.json({ shops });
    }
    const [shops, inactive] = await Promise.all([getShops(), getInactiveShopUserIds()]);
    const inactiveSet = new Set(inactive);
    return NextResponse.json({ shops: shops.filter((s) => !inactiveSet.has(s.userId)) });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("[GET /api/shops]", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
