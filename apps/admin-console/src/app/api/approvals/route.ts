// `GET /approvals` —— 待审批看板聚合视图（波B B-APPROVAL 接线真后端）。
//
// 真实后端未提供聚合端点（`ApprovalController_listBySubject` 只接受单一
// `subjectType`+`subjectId` 查询，见 `apps/api/src/modules/approval/
// approval.controller.ts` 头部注释："立项审批/交付终审……均在各自模块内部
// 调用 ApprovalService，不经本控制器……本控制器只落地一个安全、无副作用……
// 只读查询端点"）。本路由在 BFF 层复刻 mock 版 `listPendingApprovals()` 原有
// 的聚合逻辑（docs/23 §2："批量... 前端 BFF 编排"同一原则）：
//   1. `GET /tasks?status=pending_review` 取待审队列；
//   2. 对每条任务并行查 `GET /approvals?subjectType=task_delivery_review|
//      creative_video_dual_review&subjectId=taskId`，用返回记录算
//      `deptApproved`/`instructorApproved`（判据与
//      `task.service.ts` `reviewTask()` 的 `final_by_department_head`/
//      `final_by_instructor_or_chair_deputy` 判据一致）。
//
// 【已知缺口，登记 leader（docs/14 §4 台账）】`isDualReview`（该任务是否为
// 创意视频双审模式）在 mock 层来自 `taskType.deliveryReviewMode`
// （`TaskType` 实体字段），但真实后端未暴露任何 `GET /task-types` 或
// 等价端点（`task.controller.ts`/openapi.json 逐一核对，14 个 task 端点
// 均不返回 `taskType` 详情，只有 `taskTypeId` 外键）——BFF 层没有可信数据源
// 直接判断某任务类型是否双审。降级策略（诚实非造假，符合 docs/15 §8 case3
// "真端点不存在→优雅降级+登记缺口，不准保留 mock 兜底数据"）：若该任务在
// `creative_video_dual_review` 主题下已有审批记录（哪怕只有一条），即可
// 确定 `isDualReview=true`（真实数据强信号）；若两个主题下都还没有任何
// 记录（任务刚进入 pending_review、尚无人审批过），无法从现有真实数据反推
// 任务类型，此时保守判定 `isDualReview=false`（单审文案，不显示双审进度条），
// 详情页/后续审核动作仍由真实后端 `reviewTask()` 按其自身权威判断双审与否，
// 本路由的 `isDualReview` 只影响看板卡片的展示文案，不影响审批动作本身的
// 正确性。
import { NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../lib/real-session";
import { assertApprovalBoard, type ApprovalBoardItem } from "../../../lib/bff-contracts/approvals";
import { BffContractError, contractErrorBody, errorEnvelope, internalErrorBody, isObject, property, requiredArray } from "../../../lib/bff-contracts/common";

interface ApprovalRecordLike {
  subjectType: string;
  reviewRound: string;
  decision: string;
}

function isApprovalRecord(value: unknown): value is ApprovalRecordLike {
  return (
    isObject(value) &&
    typeof Reflect.get(value, "subjectType") === "string" &&
    typeof Reflect.get(value, "reviewRound") === "string" &&
    typeof Reflect.get(value, "decision") === "string"
  );
}

async function fetchApprovalsBySubject(subjectType: string, subjectId: string): Promise<ApprovalRecordLike[]> {
  const query = new URLSearchParams({ subjectType, subjectId });
  const response = await fetchRealApi(`/approvals?${query.toString()}`);
  if (!response.ok) {
    const body = errorEnvelope(await forwardRealApiResponseBody(response));
    throw new RealApiError(response.status, body.error.code, body.error.message);
  }
  const body = await forwardRealApiResponseBody(response);
  return requiredArray(property(body, "data")).filter(isApprovalRecord);
}

/**
 * 纯函数抽出——聚合逻辑本体（`isDualReview`/`deptApproved`/
 * `instructorApproved` 判据），供 `route.contract.spec.ts` 直接单测，不依赖
 * `fetchRealApi`/网络（mutation 自证见 docs/15 §2 第④步：本函数任一分支被
 * 掏空/反转都必须有对应测试变红，不能只测"能跑通"）。
 */
export function computeApprovalItem(
  task: ApprovalBoardItem["task"],
  deliveryRecords: ApprovalRecordLike[],
  dualRecords: ApprovalRecordLike[],
): ApprovalBoardItem {
  const isDualReview = dualRecords.length > 0;
  const relevantRecords = isDualReview ? dualRecords : deliveryRecords;
  const approved = relevantRecords.filter((r) => r.decision === "approved");

  return {
    task,
    isDualReview,
    deptApproved: approved.some((r) => r.reviewRound === "final_by_department_head"),
    instructorApproved: approved.some((r) => r.reviewRound === "final_by_instructor_or_chair_deputy"),
  };
}

export async function GET(): Promise<NextResponse> {
  try {
    const tasksQuery = new URLSearchParams({ status: "pending_review" });
    const tasksRes = await fetchRealApi(`/tasks?${tasksQuery.toString()}`);
    if (!tasksRes.ok) {
      const body = errorEnvelope(await forwardRealApiResponseBody(tasksRes));
      return NextResponse.json(body, { status: tasksRes.status });
    }
    const tasksBody = await forwardRealApiResponseBody(tasksRes);
    const tasks = requiredArray(property(tasksBody, "data"));

    const items: ApprovalBoardItem[] = await Promise.all(
      tasks.map(async (task) => {
        if (!isObject(task)) throw new BffContractError();
        const taskId = Reflect.get(task, "id");
        if (typeof taskId !== "string") throw new BffContractError();

        const [deliveryRecords, dualRecords] = await Promise.all([
          fetchApprovalsBySubject("task_delivery_review", taskId),
          fetchApprovalsBySubject("creative_video_dual_review", taskId),
        ]);
        return computeApprovalItem(task as ApprovalBoardItem["task"], deliveryRecords, dualRecords);
      }),
    );

    return NextResponse.json(assertApprovalBoard({ data: items }));
  } catch (err) {
    if (err instanceof BffContractError) return NextResponse.json(contractErrorBody(), { status: err.status });
    if (err instanceof RealApiError) return NextResponse.json({ error: { code: err.code, message: err.message } }, { status: err.status });
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
