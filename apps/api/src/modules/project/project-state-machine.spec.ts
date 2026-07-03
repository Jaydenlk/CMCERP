// `project-state-machine.spec.ts` — 危险区锚定命令
// `--testPathPattern="modules/project/project-state-machine\.spec\.ts$"`，
// 独立覆盖 `./project-state-machine.ts` 纯函数本体（不经 HTTP 层），与
// `../task/task-state-machine.spec.ts`/
// `../org/timetable/timetable-state-machine.spec.ts` 同一分工原则：本文件
// 只测"结构上是否是一条已定义的合法弧"，业务规则（结项前置任务终态校验）
// 由 `project.spec.ts` 经 HTTP 层覆盖。
import {
  assertProjectStatusTransition,
  IllegalProjectStatusTransitionError,
} from "./project-state-machine";

describe("Project.status 状态机（《数据模型》§6.1.1）", () => {
  it("[合法] active -> closed", () => {
    expect(() => assertProjectStatusTransition("active", "closed")).not.toThrow();
  });

  it("[合法] closed -> archived", () => {
    expect(() => assertProjectStatusTransition("closed", "archived")).not.toThrow();
  });

  it("[非法] active -> archived（不得跳过 closed）", () => {
    expect(() => assertProjectStatusTransition("active", "archived")).toThrow(
      IllegalProjectStatusTransitionError,
    );
  });

  it("[非法] closed -> active（结项后不可回退重开）", () => {
    expect(() => assertProjectStatusTransition("closed", "active")).toThrow(
      IllegalProjectStatusTransitionError,
    );
  });

  it("[非法] archived 是终态，不可再迁出", () => {
    expect(() => assertProjectStatusTransition("archived", "active")).toThrow(
      IllegalProjectStatusTransitionError,
    );
    expect(() => assertProjectStatusTransition("archived", "closed")).toThrow(
      IllegalProjectStatusTransitionError,
    );
  });
});
