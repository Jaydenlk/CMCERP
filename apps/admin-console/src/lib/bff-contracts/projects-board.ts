// 项目看板聚合响应契约 —— docs/23-波B去mock分区作战图.md #12 `projects/board`。
//
// 【B-PROJECT 接线】真实后端无单一聚合端点（docs/11 §3.4、docs/23 §2 已确认），
// route.ts 服务端并行调用真实 `GET /projects` + `GET /tasks?projectId=` +
// `GET /equipment` 后 reduce（同 `equipment/approvals/route.ts` 既定的
// "Promise.all 并行真调用 + 服务端 join" 模式，非客户端 reduce——聚合编排
// 细节留在服务端，页面组件消费成品）。
//
// 与旧 mock 版本 `ProjectBoardItem` 的差异（真实 shape 核实见 route.ts 头注释）：
// - `memberCount` 字段已删除：真实后端无 `GET /projects/:id/members`（仅有
//   POST 加入/DELETE 移出，无 List），也没有 `GET /org/members?projectId=`
//   过滤参数——真端点不存在，按 docs/15 §8 决策树第3条"前端优雅空态/隐藏
//   区块 + 登记缺口"处理，不伪造成员数（禁止用 `POST/DELETE` 副作用推算
//   计数、禁止 hardcode 0）。缺口登记见 DELIVERY-B-PROJECT.md。
// - `equipment` 字段语义收窄：真实后端设备与项目无直接关联字段（`Equipment`/
//   `BorrowRecord` 均无 `projectId`），本聚合改为"项目任务集所需设备"
//   （task.requiredEquipmentIds 去重后查 `GET /equipment`），语义从旧 mock
//   的"预留设备"变为"任务所需设备"，页面文案需同步更新（route.ts 同一
//   头注释、page.tsx 一并调整），不是伪造数据，是真实字段的诚实映射。
import { BffContractError, isObject, property, requiredArray, requiredNumber, requiredString } from "./common";

export interface RealProject {
  id: string;
  name: string;
  goal: string | null;
  department: "photo" | "video" | "joint";
  status: "active" | "closed" | "archived";
  startAt: string;
  endAt: string;
}
export interface RealBoardTask {
  id: string;
  taskNo: string;
  title: string;
  status: string;
}
export interface RealBoardEquipment {
  id: string;
  assetNo: string;
  name: string;
  categoryId: string;
}
export interface ProjectProgressSummary {
  totalTasks: number;
  completedTasks: number;
  inProgressTasks: number;
  pendingTasks: number;
  completionRate: number;
}
export interface ProjectBoardItem {
  project: RealProject;
  tasks: RealBoardTask[];
  equipment: RealBoardEquipment[];
  progress: ProjectProgressSummary;
}
export interface ProjectBoardResponse {
  data: ProjectBoardItem[];
}

function assertProject(value: unknown): RealProject {
  if (!isObject(value)) throw new BffContractError();
  requiredString(property(value, "id"), "project.id");
  requiredString(property(value, "name"), "project.name");
  requiredString(property(value, "department"), "project.department");
  requiredString(property(value, "status"), "project.status");
  requiredString(property(value, "startAt"), "project.startAt");
  requiredString(property(value, "endAt"), "project.endAt");
  const goal = property(value, "goal");
  if (goal !== null && typeof goal !== "string") throw new BffContractError();
  return value as RealProject;
}
function assertTask(value: unknown): RealBoardTask {
  if (!isObject(value)) throw new BffContractError();
  requiredString(property(value, "id"), "task.id");
  requiredString(property(value, "taskNo"), "task.taskNo");
  requiredString(property(value, "title"), "task.title");
  requiredString(property(value, "status"), "task.status");
  return value as RealBoardTask;
}
function assertEquipment(value: unknown): RealBoardEquipment {
  if (!isObject(value)) throw new BffContractError();
  requiredString(property(value, "id"), "equipment.id");
  requiredString(property(value, "assetNo"), "equipment.assetNo");
  requiredString(property(value, "name"), "equipment.name");
  requiredString(property(value, "categoryId"), "equipment.categoryId");
  return value as RealBoardEquipment;
}
function assertProgress(value: unknown): ProjectProgressSummary {
  if (!isObject(value)) throw new BffContractError();
  return {
    totalTasks: requiredNumber(property(value, "totalTasks")),
    completedTasks: requiredNumber(property(value, "completedTasks")),
    inProgressTasks: requiredNumber(property(value, "inProgressTasks")),
    pendingTasks: requiredNumber(property(value, "pendingTasks")),
    completionRate: requiredNumber(property(value, "completionRate")),
  };
}
export function assertProjectBoard(value: unknown): ProjectBoardResponse {
  return {
    data: requiredArray(property(value, "data")).map((item) => {
      if (!isObject(item)) throw new BffContractError();
      return {
        project: assertProject(property(item, "project")),
        tasks: requiredArray(property(item, "tasks")).map(assertTask),
        equipment: requiredArray(property(item, "equipment")).map(assertEquipment),
        progress: assertProgress(property(item, "progress")),
      };
    }),
  };
}
