// `GET /equipment/categories` mock —— 《接口》§3.5 行1（全体可见）。
import { NextResponse } from "next/server";
import { readMockSession } from "../../../../lib/mock-session";
import { listEquipmentCategories } from "../../../../lib/mock-equipment-service";

export async function GET(): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  return NextResponse.json({ data: listEquipmentCategories() });
}
