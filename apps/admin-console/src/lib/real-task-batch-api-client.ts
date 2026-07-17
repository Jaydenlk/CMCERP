// 批量派发深链页（`(dashboard)/tasks/batch/[action]/page.tsx`）真接线用的
// task 详情 hydrate 辅助——波B 批次8（B-TASK-BFF #19/#20）。
//
// 背景：G48 真实 `GET /tasks/batch-token`（`BatchTokenValidationDto`，见
// `apps/api/openapi.json`）只回 `{valid, taskIds, method?, inviteeMemberId?,
// role?}`，不像旧 mock 层 `validateBatchToken()` 那样一次性吐出
// `tasks: MockTask[]` 完整任务对象——批量派发页要展示任务编号/标题/状态表格，
// 这部分详情真实后端没有聚合端点直接给，只能拿到 `taskIds` 后逐条调真实
// `GET /tasks/:id`（`apps/admin-console/src/app/api/tasks/[id]/route.ts`
// 同一模式，`{task: toTaskView(task)}`）补齐，不发明后端没有的批量详情端点。
//
// 单条失败处理：某个 taskId 对应任务已被删除/调用者无可见权限时，
// `GET /tasks/:id` 会返回 404/403——诚实丢弃该条（不让整页因为一条脏数据
// 4xx），但不伪造占位任务对象，页面表格自然只显示能真实取到的任务，
// 与"发现真缺口诚实登记，不编假数"红线一致。
import { fetchRealApi, forwardRealApiResponseBody } from "./real-session";
import type { MockTask } from "./mock-task-data";

/** 真实 `GET /tasks/:id` 响应体 `{task: TaskView}` 里 `task` 字段的最小可用形状
 * ——`toTaskView()`（`apps/api/src/modules/task/task-view.util.ts`）字段全集，
 * 批量派发页表格只用 `id`/`taskNo`/`title`/`status` 三列，其余字段透传备用，
 * 不裁剪（与 `MockTask` 字段名/含义一致，零转换直接复用既有 `TableColumn<MockTask>`
 * 渲染逻辑）。 */
export type RealTaskView = MockTask;

/**
 * 按 taskId 并发拉取真实任务详情，跳过单条 404/403/其它非 2xx（记录但不
 * 抛出，调用方决定如何提示"部分任务不可见"），不为拿不到的任务编造占位数据。
 */
export async function fetchTasksByIds(taskIds: string[]): Promise<{ tasks: RealTaskView[]; missingTaskIds: string[] }> {
  const results = await Promise.all(
    taskIds.map(async (taskId) => {
      try {
        const response = await fetchRealApi(`/tasks/${taskId}`);
        if (!response.ok) return { taskId, task: null };
        const body = (await forwardRealApiResponseBody(response)) as { task?: unknown };
        return { taskId, task: (body.task ?? null) as RealTaskView | null };
      } catch {
        return { taskId, task: null };
      }
    }),
  );

  const tasks: RealTaskView[] = [];
  const missingTaskIds: string[] = [];
  for (const result of results) {
    if (result.task) tasks.push(result.task);
    else missingTaskIds.push(result.taskId);
  }
  return { tasks, missingTaskIds };
}
