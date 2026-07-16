// `GET /recruitment/merge-target-members` —— 辅助端点，供报名列表页"合并到
// 已有成员"下拉框选择目标成员使用（真实后端契约见《接口》§3.11 行3
// `targetMemberId` 参数，真实后端本身不单独暴露该下拉数据源，改接真实
// `GET /org/members`，前端只取 `id`/`name` 两个字段）。
//
// 【接线】波B-RECRUIT：薄代理转发真实 apps/api `GET /org/members`（`org.
// controller.ts listMembers`，无 `department`/`status`/`skillTag` 过滤，
// 拿全量在职名单）。真实响应 `{ data, meta }` 的 `data` 项为
// `MemberFullView | MemberRosterListItem`（视调用者角色打码），两者均含
// `id`/`name`，BFF 契约校验器 `assertMergeTargetMembers` 只取这两个字段，
// 其余字段（如打码后的 `phone`）不透传，避免下拉框场景外泄多余信息。
import { NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";
import { BffContractError, contractErrorBody, isObject, property, requiredArray, requiredString } from "../../../../lib/bff-contracts/common";

export function assertMergeTargetMembers(value: unknown): { data: { id: string; name: string }[] } {
  return {
    data: requiredArray(property(value, "data")).map((item) => {
      if (!isObject(item)) throw new BffContractError();
      return { id: requiredString(property(item, "id"), "member.id"), name: requiredString(property(item, "name"), "member.name") };
    }),
  };
}

export async function GET(): Promise<NextResponse> {
  try {
    const response = await fetchRealApi("/org/members?status=active");
    if (!response.ok) {
      const body = await forwardRealApiResponseBody(response);
      return NextResponse.json(body, { status: response.status });
    }
    const body = await forwardRealApiResponseBody(response);
    return NextResponse.json(assertMergeTargetMembers(body));
  } catch (err) {
    if (err instanceof RealApiError) {
      return NextResponse.json(
        { error: { code: err.code, message: err.message } },
        { status: err.status },
      );
    }
    if (err instanceof BffContractError) return NextResponse.json(contractErrorBody(), { status: err.status });
    throw err;
  }
}
