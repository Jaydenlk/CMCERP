// `GET /recruitment/merge-target-members` mock —— 辅助端点，供报名列表页"合并
// 到已有成员"下拉框选择目标成员使用（真实后端契约见《接口》§3.11 行3
// `targetMemberId` 参数，本端点不在该表格逐行列出，属于纯前端下拉数据源）。
import { NextResponse } from "next/server";
import { readMockSession } from "../../../../lib/mock-session";
import { computeMockRoleCodes } from "../../../../lib/mock-role";
import { listMergeTargetMembers, MockRecruitmentError } from "../../../../lib/mock-recruitment-service";
import { BffContractError, contractErrorBody, internalErrorBody, isObject, property, requiredArray, requiredString } from "../../../../lib/bff-contracts/common";

export function assertMergeTargetMembers(value: unknown): { data: { id: string; name: string }[] } {
  return { data: requiredArray(property(value, "data")).map((item) => {
    if (!isObject(item)) throw new BffContractError();
    return { id: requiredString(property(item, "id"), "member.id"), name: requiredString(property(item, "name"), "member.name") };
  }) };
}

export async function GET(): Promise<NextResponse> {
  const session = await readMockSession();
  if (!session) {
    return NextResponse.json(
      { error: { code: "UNAUTHENTICATED", message: "登录状态过期了，重新登录一下" } },
      { status: 401 },
    );
  }
  const caller = { memberId: session.memberId, roleCodes: computeMockRoleCodes(session) };
  try {
    return NextResponse.json(assertMergeTargetMembers(listMergeTargetMembers(caller)));
  } catch (err) {
    if (err instanceof MockRecruitmentError) {
      return NextResponse.json(err.toBody(), { status: err.status });
    }
    if (err instanceof BffContractError) return NextResponse.json(contractErrorBody(), { status: err.status });
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
