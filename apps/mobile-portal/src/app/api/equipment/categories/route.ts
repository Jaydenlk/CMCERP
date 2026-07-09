// `GET /equipment/categories` mock — 《接口》§3.5 行1，全体可见。
import { NextResponse } from "next/server";
import { listEquipmentCategories } from "../../../../lib/mock-equipment-service";

export async function GET(): Promise<NextResponse> {
  return NextResponse.json({ data: listEquipmentCategories() });
}
