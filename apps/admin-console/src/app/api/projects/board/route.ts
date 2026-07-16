// `GET /projects/board` —— 项目看板聚合视图（非《接口》§3.4 表内逐字端点，
// 前端聚合口径）。
//
// 【B-PROJECT 接线】docs/23-波B去mock分区作战图.md #12 + §2："board：聚合
// 视图，无单一端点，前端并行调 projects+tasks 自拼（docs/11 §3.4）"。真实
// 后端没有专用聚合端点，本路由服务端并行调用真实只读端点后 reduce（同
// `equipment/approvals/route.ts` 的既定模式：`Promise.all` 并行 + 服务端
// join，不下沉到浏览器直调多次，避免暴露编排细节/多次瀑布请求）。
//
// 编排步骤：
//   1. `GET /projects{department,status透传}` 拿到项目列表（真实分页，见下方
//      PAGE_SIZE_CAP 说明）。
//   2. 对每个项目并行 `GET /tasks?projectId=<id>&pageSize=100` 拿任务集
//      （`ListTasksQueryDto.projectId` 真实支持，见
//      `apps/api/src/modules/task/dto/list-tasks-query.dto.ts`）。
//   3. 收集全部任务的 `requiredEquipmentIds`（真实 `Task` 实体字段，
//      `task-view.util.ts` `toTaskView()` 已暴露）去重后，一次
//      `GET /equipment?pageSize=100` 取全量设备表按 id 过滤——真实后端
//      `Equipment`/`BorrowRecord` 均无 `projectId` 字段（已核实 `equipment.entity.ts`/
//      `borrow-record.entity.ts`），"项目预留设备"在真实数据模型里不存在，
//      改用"项目任务集所需设备"这一真实可推导的口径（task.requiredEquipmentIds），
//      语义比旧 mock 收窄但是真实字段，非伪造聚合。
//   4. 进度总览按真实 `Task.status`（11 个真实枚举值，非 mock 的简化集合）
//      与 `project.service.ts` `closeProject()` 同一终态判据计算：
//      `completed`=已完成，`pending_dispatch`=待派发，其余全部计入进行中
//      （与旧 mock `getProjectProgress()` 算法逐字一致，只是输入的任务状态
//      集合从 mock 简化集合换成真实 11 态集合）。
//
// 已知缺口（登记 DELIVERY-B-PROJECT.md，不在本层伪造兜底）：
//   - `memberCount`：真实后端无 `GET /projects/:id/members`（仅 POST 加入/
//     DELETE 移出，无 List）也无 `GET /org/members?projectId=` 过滤，无法
//     真实取得项目成员数——本响应不返回该字段，页面隐藏对应展示区块
//     （docs/15 §8 决策树第3条：真端点不存在→前端优雅空态/隐藏区块+登记
//     缺口，不准保留 mock/伪造计数）。
//   - 任务/设备均用 `pageSize=100` 单页上限（`MAX_PAGE_SIZE` 真实后端硬顶，
//     同 `equipment/approvals/route.ts` 既有精度），单项目任务数或设备总量
//     超过 100 时后续页不纳入聚合——现有测试数据量级下不会触发，登记为已知
//     限制而非本卡新增缺口（沿用既有精度）。
import { NextRequest, NextResponse } from "next/server";
import { RealApiError, fetchRealApi, forwardRealApiResponseBody } from "../../../../lib/real-session";
import { assertProjectBoard, type RealBoardEquipment, type RealBoardTask, type RealProject } from "../../../../lib/bff-contracts/projects-board";
import { BffContractError, contractErrorBody, errorEnvelope, internalErrorBody, isObject, property, requiredArray } from "../../../../lib/bff-contracts/common";

const PAGE_SIZE_CAP = "100";
const COMPLETED_STATUS = "completed";
const PENDING_STATUS = "pending_dispatch";

interface ProgressSummary {
  totalTasks: number;
  completedTasks: number;
  inProgressTasks: number;
  pendingTasks: number;
  completionRate: number;
}

function computeProgress(tasks: RealBoardTask[]): ProgressSummary {
  const totalTasks = tasks.length;
  const completedTasks = tasks.filter((t) => t.status === COMPLETED_STATUS).length;
  const pendingTasks = tasks.filter((t) => t.status === PENDING_STATUS).length;
  const inProgressTasks = totalTasks - completedTasks - pendingTasks;
  return {
    totalTasks,
    completedTasks,
    inProgressTasks,
    pendingTasks,
    completionRate: totalTasks === 0 ? 0 : Math.round((completedTasks / totalTasks) * 100),
  };
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { searchParams } = new URL(request.url);
  const forwardedQuery = new URLSearchParams();
  const department = searchParams.get("department");
  const status = searchParams.get("status");
  if (department) forwardedQuery.set("department", department);
  if (status) forwardedQuery.set("status", status);

  try {
    const projectsRes = await fetchRealApi(`/projects${forwardedQuery.size > 0 ? `?${forwardedQuery.toString()}` : ""}`);
    if (!projectsRes.ok) {
      const body = errorEnvelope(await forwardRealApiResponseBody(projectsRes));
      return NextResponse.json(body, { status: projectsRes.status });
    }
    const projectsBody = await forwardRealApiResponseBody(projectsRes);
    const projects = requiredArray(property(projectsBody, "data")).map((p) => {
      if (!isObject(p)) throw new BffContractError();
      return p as unknown as RealProject;
    });

    // 每个项目并行拉任务集（真实 `projectId` query 支持，非客户端猜测）。
    const taskResponses = await Promise.all(
      projects.map((p) => fetchRealApi(`/tasks?projectId=${encodeURIComponent(p.id)}&pageSize=${PAGE_SIZE_CAP}`)),
    );
    for (const res of taskResponses) {
      if (!res.ok) {
        const body = errorEnvelope(await forwardRealApiResponseBody(res));
        return NextResponse.json(body, { status: res.status });
      }
    }
    const taskBodies = await Promise.all(taskResponses.map((res) => forwardRealApiResponseBody(res)));
    const tasksByProjectId = new Map<string, RealBoardTask[]>();
    const equipmentIdsByProjectId = new Map<string, Set<string>>();
    const allEquipmentIds = new Set<string>();
    projects.forEach((p, idx) => {
      const projectEquipmentIds = new Set<string>();
      const tasks = requiredArray(property(taskBodies[idx], "data")).map((t) => {
        if (!isObject(t)) throw new BffContractError();
        const requiredEquipmentIds = property(t, "requiredEquipmentIds");
        if (Array.isArray(requiredEquipmentIds)) {
          for (const eqId of requiredEquipmentIds) {
            if (typeof eqId === "string") {
              allEquipmentIds.add(eqId);
              projectEquipmentIds.add(eqId);
            }
          }
        }
        return t as unknown as RealBoardTask;
      });
      tasksByProjectId.set(p.id, tasks);
      equipmentIdsByProjectId.set(p.id, projectEquipmentIds);
    });

    // 一次拉全量设备表按收集到的 id 过滤（真实后端无 project↔equipment 关联
    // 字段，见文件头注释）。无任务引用任何设备时跳过这次调用。
    const equipmentById = new Map<string, RealBoardEquipment>();
    if (allEquipmentIds.size > 0) {
      const equipmentRes = await fetchRealApi(`/equipment?pageSize=${PAGE_SIZE_CAP}`);
      if (!equipmentRes.ok) {
        const body = errorEnvelope(await forwardRealApiResponseBody(equipmentRes));
        return NextResponse.json(body, { status: equipmentRes.status });
      }
      const equipmentBody = await forwardRealApiResponseBody(equipmentRes);
      const equipmentList = requiredArray(property(equipmentBody, "data")).map((e) => {
        if (!isObject(e)) throw new BffContractError();
        return e as unknown as RealBoardEquipment;
      });
      for (const eq of equipmentList) {
        if (allEquipmentIds.has(eq.id)) equipmentById.set(eq.id, eq);
      }
    }

    const data = projects.map((p) => {
      const tasks = tasksByProjectId.get(p.id) ?? [];
      const taskEquipmentIds = equipmentIdsByProjectId.get(p.id) ?? new Set<string>();
      const equipment = Array.from(taskEquipmentIds)
        .map((id) => equipmentById.get(id))
        .filter((e): e is RealBoardEquipment => Boolean(e));
      return {
        project: p,
        tasks,
        equipment,
        progress: computeProgress(tasks),
      };
    });

    return NextResponse.json(assertProjectBoard({ data }));
  } catch (err) {
    if (err instanceof BffContractError) return NextResponse.json(contractErrorBody(), { status: err.status });
    if (err instanceof RealApiError) {
      return NextResponse.json(
        { error: { code: err.code, message: err.message } },
        { status: err.status },
      );
    }
    return NextResponse.json(internalErrorBody(), { status: 500 });
  }
}
