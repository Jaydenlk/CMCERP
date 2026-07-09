// `GET /equipment/borrow-records` + `POST /equipment/borrow-records` mock ——
// 《接口》§3.5 行10/行5。GET 权限 SELF：干事只查自己的借还记录。
import { NextRequest, NextResponse } from "next/server";
import {
  MockEquipmentError,
  createBorrowRecord,
  listMyBorrowRecords,
} from "../../../../lib/mock-equipment-service";
import { memberIdFromRequest } from "../../../../lib/mock-request-identity";
import type { CreateBorrowRecordInput } from "../../../../lib/mock-equipment-service";

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const memberId = memberIdFromRequest(request);
    const data = listMyBorrowRecords(memberId);
    return NextResponse.json({ data });
  } catch (err) {
    if (err instanceof MockEquipmentError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const memberId = memberIdFromRequest(request);
    const body = (await request.json().catch(() => ({}))) as Partial<CreateBorrowRecordInput>;

    if (!body.equipmentId) {
      return NextResponse.json(
        { error: { code: "VALIDATION_FAILED", message: "先选一件设备再提交" } },
        { status: 400 },
      );
    }

    const record = createBorrowRecord(
      {
        equipmentId: body.equipmentId,
        requestedStartAt: body.requestedStartAt ?? "",
        requestedEndAt: body.requestedEndAt ?? "",
        relatedTaskId: body.relatedTaskId,
        conditionPhotoAttachment: body.conditionPhotoAttachment,
        signatureAttachment: body.signatureAttachment,
      },
      memberId,
    );
    return NextResponse.json({ data: record }, { status: 201 });
  } catch (err) {
    if (err instanceof MockEquipmentError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
