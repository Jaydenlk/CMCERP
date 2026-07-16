/// <reference types="jest" />
import { assertProjectBoard } from "../../../../lib/bff-contracts/projects-board";
describe("projects board BFF contract", () => {
  const project = { id: "project-1", name: "Board", department: "joint", status: "active", startAt: "2026-07-01", endAt: "2026-08-01" };
  const progress = { totalTasks: 1, completedTasks: 0, inProgressTasks: 1, pendingTasks: 0, completionRate: 0 };
  it("accepts project, tasks, equipment, and progress", () => expect(assertProjectBoard({ data: [{ project, memberCount: 2, tasks: [{ id: "task-1" }], equipment: [{ id: "equipment-1" }], progress }] }).data).toHaveLength(1));
  it("rejects a malformed project", () => expect(() => assertProjectBoard({ data: [{ project: { ...project, status: undefined }, memberCount: 2, tasks: [], equipment: [], progress }] })).toThrow("CONTRACT_INVALID"));
});
