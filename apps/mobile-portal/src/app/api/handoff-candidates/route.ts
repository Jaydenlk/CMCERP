// [MOCK 辅助端点，非《接口设计》契约端点] `GET /api/handoff-candidates`。
// 发起交接表单"选接手人"下拉数据来源 —— 真实后端接入后应替换为《接口》§3.1
// 成员名录查询接口（`GET /members` 一类），骨架阶段先用固定 mock 名录跑通交互，
// 调用方（页面）只依赖 `listHandoffCandidates` 的返回形状，替换时页面代码不必改动。
import { NextResponse } from "next/server";
import { listHandoffCandidates } from "../../../lib/mock-task-data";

class BffContractError extends Error {
  readonly status = 502;
  constructor() { super("CONTRACT_INVALID"); }
}
const property = (value: unknown, key: string): unknown => typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
const requiredString = (value: unknown, _field?: string): string => { void _field; if (typeof value !== "string" || value.length === 0) throw new BffContractError(); return value; };
const requiredArray = (value: unknown): unknown[] => { if (!Array.isArray(value)) throw new BffContractError(); return value; };

export function assertHandoffCandidates(value: unknown): { data: { id: string; name: string; status: "active" | "departed" }[] } {
  return { data: requiredArray(property(value, "data")).map((item) => {
    if (typeof item !== "object" || item === null) throw new BffContractError();
    const status = requiredString(property(item, "status"), "candidate.status");
    if (status !== "active" && status !== "departed") throw new BffContractError();
    return { id: requiredString(property(item, "id"), "candidate.id"), name: requiredString(property(item, "name"), "candidate.name"), status };
  }) };
}

export async function GET(): Promise<NextResponse> {
  try {
    return NextResponse.json(assertHandoffCandidates({ data: listHandoffCandidates() }));
  } catch (err) {
    if (err instanceof BffContractError) return NextResponse.json({ error: { code: "CONTRACT_INVALID", message: "上游响应不符合契约" } }, { status: err.status });
    return NextResponse.json({ error: { code: "INTERNAL_ERROR", message: "请求处理失败，请稍后重试" } }, { status: 500 });
  }
}
