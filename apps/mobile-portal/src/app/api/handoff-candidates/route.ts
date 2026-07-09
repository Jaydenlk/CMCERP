// [MOCK 辅助端点，非《接口设计》契约端点] `GET /api/handoff-candidates`。
// 发起交接表单"选接手人"下拉数据来源 —— 真实后端接入后应替换为《接口》§3.1
// 成员名录查询接口（`GET /members` 一类），骨架阶段先用固定 mock 名录跑通交互，
// 调用方（页面）只依赖 `listHandoffCandidates` 的返回形状，替换时页面代码不必改动。
import { NextResponse } from "next/server";
import { listHandoffCandidates } from "../../../lib/mock-task-data";

export async function GET(): Promise<NextResponse> {
  return NextResponse.json({ data: listHandoffCandidates() });
}
