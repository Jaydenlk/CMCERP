// `GET /equipment` mock — 《接口》§3.5 行3。
import { NextRequest, NextResponse } from "next/server";
import { MockEquipmentError, listEquipment } from "../../../lib/mock-equipment-service";
import type { EquipmentStatus } from "../../../lib/mock-equipment-types";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const { searchParams } = new URL(request.url);
    const categoryId = searchParams.get("categoryId") ?? undefined;
    const status = (searchParams.get("status") as EquipmentStatus | null) ?? undefined;
    const data = listEquipment({ categoryId, status });
    return NextResponse.json({ data });
  } catch (err) {
    if (err instanceof MockEquipmentError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
