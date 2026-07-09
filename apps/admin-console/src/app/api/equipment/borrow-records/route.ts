// `GET /equipment/borrow-records` + `POST /equipment/borrow-records` mock ——
// 《接口》§3.5 行5/10。GET：`SELF`（自己）|`DH+`|`+EM`（全部，仅限设备模块内，
// 骨架阶段暂不含叠加角色数据，本 mock 简化为 `department_head` 视为可查全部，
// 与 `mock-role.ts` 现有"骨架阶段暂不含叠加角色"注释一致，见 TASKLOG 偏离记录）。
import { NextRequest, NextResponse } from "next/server";
import { readMockSession } from "../../../../lib/mock-session";
import { MockEquipmentError, createBorrowRecord, listBorrowRecords } from "../../../../lib/mock-equipment-service";
import type { BorrowRecordStatus } from "../../../../lib/mock-equipment-types";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }

  const { searchParams } = new URL(request.url);
  const status = searchParams.get("status") as BorrowRecordStatus | null;
  const equipmentId = searchParams.get("equipmentId");
  const queriedBorrowerId = searchParams.get("borrowerId");

  // 权限判据（《接口》§3.5 行10）：`department_head` 可查全部借还记录（mock 简化
  // 承担 `DH+`/`+EM`），其余角色只能查自己的（`SELF`）——干事查他人借还记录 → 403。
  const isPrivileged = session.baseRole === "department_head" || session.baseRole === "chair";
  let borrowerId = queriedBorrowerId ?? undefined;
  if (!isPrivileged) {
    if (queriedBorrowerId && queriedBorrowerId !== session.memberId) {
      return NextResponse.json(
        { error: { code: "FORBIDDEN", message: "只能查看自己的借还记录" } },
        { status: 403 },
      );
    }
    borrowerId = session.memberId;
  }

  const data = listBorrowRecords({ borrowerId, status: status ?? undefined, equipmentId: equipmentId ?? undefined });
  return NextResponse.json({ data });
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  const body = await request.json().catch(() => ({}));
  try {
    const record = createBorrowRecord(body, session.memberId);
    return NextResponse.json({ data: record }, { status: 201 });
  } catch (err) {
    if (err instanceof MockEquipmentError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    throw err;
  }
}
