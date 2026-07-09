// `GET /equipment` mock —— 《接口》§3.5 行3（全体可见）。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../lib/mock-session";
import { listEquipment } from "../../../lib/mock-equipment-service";
import type { EquipmentStatus } from "../../../lib/mock-equipment-types";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }

  const { searchParams } = new URL(request.url);
  const categoryId = searchParams.get("categoryId");
  const status = searchParams.get("status") as EquipmentStatus | null;
  const page = searchParams.get("page");
  const pageSize = searchParams.get("pageSize");

  const result = listEquipment({
    categoryId: categoryId ?? undefined,
    status: status ?? undefined,
    page: page ? Number(page) : undefined,
    pageSize: pageSize ? Number(pageSize) : undefined,
  });

  return NextResponse.json(result);
}
