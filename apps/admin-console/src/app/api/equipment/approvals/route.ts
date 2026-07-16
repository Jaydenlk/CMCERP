import { NextResponse } from "next/server";
import type { operations } from "@mediahub/dto";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";
import { assertEquipmentApprovalResponse, assertRolesBody, type BorrowRecordsQuery, type EquipmentQuery } from "../../../../lib/bff-contracts/equipment-approvals";
import { BffContractError, contractErrorBody, errorEnvelope, internalErrorBody, property, requiredArray } from "../../../../lib/bff-contracts/common";

const MANAGER_ROLE_CODES = new Set(["DH", "IC", "+EM"]);
const BORROW_QUERY = { status: "pending_approval" } satisfies BorrowRecordsQuery;
const EQUIPMENT_QUERY = { pageSize: 100 } satisfies EquipmentQuery;
type AuthMeOperation = operations["AuthController_me"];

async function callerIsDHOrEquipmentManager(): Promise<boolean> {
  const meRes = await fetchRealApi("/auth/me");
  if (!meRes.ok) {
    const body = errorEnvelope(await forwardRealApiResponseBody(meRes));
    throw new RealApiError(meRes.status, body.error.code, body.error.message);
  }
  return assertRolesBody(await forwardRealApiResponseBody(meRes)).some((code) => MANAGER_ROLE_CODES.has(code));
}

export async function GET(): Promise<NextResponse> {
  try {
    void (undefined as AuthMeOperation | undefined);
    if (!(await callerIsDHOrEquipmentManager())) {
      return NextResponse.json({ error: { code: "FORBIDDEN", message: "只有部长或器材管理员可以查看借还审批队列" } }, { status: 403 });
    }

    const borrowQuery = new URLSearchParams({ status: BORROW_QUERY.status });
    const equipmentQuery = new URLSearchParams({ pageSize: String(EQUIPMENT_QUERY.pageSize) });
    const [recordsRes, equipmentRes, categoriesRes] = await Promise.all([
      fetchRealApi(`/equipment/borrow-records?${borrowQuery.toString()}`),
      fetchRealApi(`/equipment?${equipmentQuery.toString()}`),
      fetchRealApi("/equipment/categories"),
    ]);
    for (const response of [recordsRes, equipmentRes, categoriesRes]) {
      if (!response.ok) return NextResponse.json(errorEnvelope(await forwardRealApiResponseBody(response)), { status: response.status });
    }

    const recordsBody = await forwardRealApiResponseBody(recordsRes);
    const equipmentBody = await forwardRealApiResponseBody(equipmentRes);
    const categoriesBody = await forwardRealApiResponseBody(categoriesRes);
    const records = requiredArray(property(recordsBody, "data"));
    const equipment = requiredArray(property(equipmentBody, "data"));
    const categories = requiredArray(property(categoriesBody, "data"));
    const equipmentById = new Map(equipment.map((item) => [typeof item === "object" && item !== null ? Reflect.get(item, "id") : undefined, item]));
    const categoryById = new Map(categories.map((item) => [typeof item === "object" && item !== null ? Reflect.get(item, "id") : undefined, item]));
    const data = records.map((record) => {
      const linkedEquipment = typeof record === "object" && record !== null ? equipmentById.get(Reflect.get(record, "equipmentId")) ?? null : null;
      const linkedCategory = linkedEquipment && typeof linkedEquipment === "object" ? categoryById.get(Reflect.get(linkedEquipment, "categoryId")) ?? null : null;
      return { record, equipment: linkedEquipment, category: linkedCategory };
    });
    return NextResponse.json(assertEquipmentApprovalResponse({ data }));
  } catch (err) {
    if (err instanceof BffContractError) return NextResponse.json(contractErrorBody(), { status: err.status });
    if (err instanceof RealApiError) return NextResponse.json({ error: { code: err.code, message: err.message } }, { status: err.status });
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
