// `GET /tasks/:id` + `PATCH /tasks/:id` —— 《接口》§3.2 行3/行4。
//
// 【fanout/task 接线】route.ts 保留、改薄成代理层 + 聚合层（详情页需要
// task + assignments + approvals 三块，真实后端目前只有 task 单条 GET 与
// approvals 按 subjectType 查询两个真实端点，见下方 GET 实现说明）。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";

/**
 * 任务相关的审批 subjectType 集合（《数据模型》§13.1.1 `ApprovalRecord.subjectType`
 * 里与 task 相关的三种：立项审批 + 交付审核（普通/创意视频双审））。真实
 * `GET /approvals` 要求单个 subjectType 入参，没有"查某 subjectId 名下所有
 * subjectType"的聚合端点，这里逐个 subjectType 查询后合并，不发明后端没有
 * 的聚合端点。
 */
const TASK_APPROVAL_SUBJECT_TYPES = [
  "task_self_creation",
  "task_delivery_review",
  "creative_video_dual_review",
] as const;

interface ApprovalRecordView {
  id: string;
  subjectType: string;
  subjectId: string;
  reviewRound: string;
  decision: string;
  comment: string | null;
  approverMemberId: string;
}

async function fetchApprovalsForTask(taskId: string): Promise<ApprovalRecordView[]> {
  const results = await Promise.all(
    TASK_APPROVAL_SUBJECT_TYPES.map(async (subjectType) => {
      const response = await fetchRealApi(
        `/approvals?subjectType=${subjectType}&subjectId=${encodeURIComponent(taskId)}`,
      );
      if (!response.ok) {
        // 单个 subjectType 查询失败（例如调用者角色不足以看某类审批）不应该
        // 打断整个详情页渲染——详情页的审批区块是"锦上添花"展示，不是主链路。
        return [] as ApprovalRecordView[];
      }
      const body = await forwardRealApiResponseBody(response);
      return ((body as { data?: ApprovalRecordView[] })?.data ?? []) as ApprovalRecordView[];
    }),
  );
  return results.flat();
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;

  try {
    const taskResponse = await fetchRealApi(`/tasks/${id}`);
    const taskBody = await forwardRealApiResponseBody(taskResponse);
    if (!taskResponse.ok) {
      return NextResponse.json(taskBody, { status: taskResponse.status });
    }

    const { task } = taskBody as { task: unknown };
    const approvals = await fetchApprovalsForTask(id);

    // 已知后端缺口（登记，未擅自改后端）：真实 `task/` 模块没有"按 taskId 查
    // 该任务全部 TaskAssignment 历史"的独立端点——`GET /tasks` 列表接口会
    // join 出"最新一条" assignment（见 `task-view.util.ts` toTaskListItemView），
    // 但单任务详情 `GET /tasks/:id` 不带。详情页历史上展示的"派发记录"列表
    // 无法在不新增/不误用后端端点的前提下如实还原，这里诚实返回空数组
    // （不编造历史记录），并在响应 meta 里标注这是已知限制，供页面/后续
    // 任务卡决定是否需要向 leader 申请补一个 `GET /tasks/:id/assignments`
    // 或等价的 state-logs 聚合读法。
    const assignments: unknown[] = [];

    return NextResponse.json({
      data: { task, assignments, approvals },
      meta: {
        assignmentsGap:
          "真实后端无 GET /tasks/:id 级别的 assignment 历史列表端点，见 fanout/task 报告",
      },
    });
  } catch (err) {
    if (err instanceof RealApiError) {
      return NextResponse.json(
        { error: { code: err.code, message: err.message } },
        { status: err.status },
      );
    }
    throw err;
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  const body = await request.json().catch(() => ({}));

  try {
    const response = await fetchRealApi(`/tasks/${id}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
    const responseBody = await forwardRealApiResponseBody(response);
    return NextResponse.json(responseBody, { status: response.status });
  } catch (err) {
    if (err instanceof RealApiError) {
      return NextResponse.json(
        { error: { code: err.code, message: err.message } },
        { status: err.status },
      );
    }
    throw err;
  }
}
