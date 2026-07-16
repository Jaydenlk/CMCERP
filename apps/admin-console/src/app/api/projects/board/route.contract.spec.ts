/// <reference types="jest" />
// 【B-PROJECT 接线】docs/23-波B去mock分区作战图.md #12：契约随真实聚合口径
// 收紧——`memberCount` 已删除（真实后端无 List members 端点，见
// `lib/bff-contracts/projects-board.ts` 头注释缺口登记），`tasks`/`equipment`
// 从"只要有 id"收紧为真实 view 字段全集（`taskNo`/`title`/`status`、
// `assetNo`/`name`/`categoryId`），防止契约门形同虚设。
import { assertProjectBoard } from "../../../../lib/bff-contracts/projects-board";
describe("projects board BFF contract", () => {
  const project = { id: "project-1", name: "Board", goal: null, department: "joint", status: "active", startAt: "2026-07-01", endAt: "2026-08-01" };
  const task = { id: "task-1", taskNo: "T-0001", title: "拍摄", status: "pending_dispatch" };
  const equipment = { id: "equipment-1", assetNo: "EQ-0001", name: "相机", categoryId: "cat-1" };
  const progress = { totalTasks: 1, completedTasks: 0, inProgressTasks: 1, pendingTasks: 0, completionRate: 0 };
  it("accepts project, tasks, equipment, and progress", () => expect(assertProjectBoard({ data: [{ project, tasks: [task], equipment: [equipment], progress }] }).data).toHaveLength(1));
  it("does not require memberCount (真实后端无 List members 端点，字段已删除)", () =>
    expect(assertProjectBoard({ data: [{ project, tasks: [], equipment: [], progress }] }).data).toHaveLength(1));
  it("rejects a malformed project", () => expect(() => assertProjectBoard({ data: [{ project: { ...project, status: undefined }, tasks: [], equipment: [], progress }] })).toThrow("CONTRACT_INVALID"));
  it("rejects a task missing taskNo (real shape, not just id)", () =>
    expect(() => assertProjectBoard({ data: [{ project, tasks: [{ id: "task-1", title: "拍摄", status: "pending_dispatch" }], equipment: [], progress }] })).toThrow("CONTRACT_INVALID"));
  it("rejects equipment missing assetNo (real shape, not just id)", () =>
    expect(() => assertProjectBoard({ data: [{ project, tasks: [], equipment: [{ id: "equipment-1", name: "相机", categoryId: "cat-1" }], progress }] })).toThrow("CONTRACT_INVALID"));
  it("rejects equipment missing categoryId (real shape, not just id)", () =>
    expect(() => assertProjectBoard({ data: [{ project, tasks: [], equipment: [{ id: "equipment-1", assetNo: "EQ-0001", name: "相机" }], progress }] })).toThrow("CONTRACT_INVALID"));
});
