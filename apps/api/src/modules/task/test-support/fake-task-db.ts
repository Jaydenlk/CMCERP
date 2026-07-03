// `task.spec.ts` 专用测试替身 — 不接入真实 Postgres，覆盖 `task.service.ts`/
// `VisibilityGuard` 实际调用到的仓储方法面（`find`/`findOne`/`findOneBy`/
// `create`/`save`/`delete`），与 `../../org/test-support/fake-org-db.ts` 同一
// 设计思路。由于本模块涉及实体数量较多（十张表），改用通用工厂函数
// `makeFakeRepo()` 生成各表的 Fake Repository，避免逐表重复样板代码。
import { randomUUID } from "node:crypto";
import { FindOperator } from "typeorm";
import { Member } from "../../org/entities/member.entity";
import { RoleAssignment } from "../../org/entities/role-assignment.entity";
import { TimetableSlot } from "../../org/timetable/entities/timetable-slot.entity";
import { TimetableSubmission } from "../../org/timetable/entities/timetable-submission.entity";
import { AvailabilityOverride } from "../../org/timetable/entities/availability-override.entity";
import { Task } from "../entities/task.entity";
import { TaskType } from "../entities/task-type.entity";
import { TaskAssignment } from "../entities/task-assignment.entity";
import { TaskStateLog } from "../entities/task-state-log.entity";
import { TaskChecklistItem } from "../entities/task-checklist-item.entity";

function matchesPartial<T extends object>(row: T, where: Partial<T>): boolean {
  return (Object.keys(where) as (keyof T)[]).every((key) => {
    const expected = where[key];
    if (expected instanceof FindOperator) {
      if (expected.type === "isNull") {
        return row[key] === null;
      }
      throw new Error(`FakeTaskDb: 未支持的 FindOperator 类型 ${expected.type}`);
    }
    return row[key] === expected;
  });
}

export class FakeTaskDb {
  members: Member[] = [];
  roleAssignments: RoleAssignment[] = [];
  taskTypes: TaskType[] = [];
  tasks: Task[] = [];
  taskAssignments: TaskAssignment[] = [];
  taskStateLogs: TaskStateLog[] = [];
  taskChecklistItems: TaskChecklistItem[] = [];
  timetableSlots: TimetableSlot[] = [];
  timetableSubmissions: TimetableSubmission[] = [];
  availabilityOverrides: AvailabilityOverride[] = [];
}

export interface FakeRepo<T> {
  find(opts?: { where?: Partial<T> }): Promise<T[]>;
  findOne(opts: { where: Partial<T> }): Promise<T | null>;
  findOneBy(where: Partial<T>): Promise<T | null>;
  create(data: Partial<T>): T;
  save(entity: T): Promise<T>;
  delete(criteria: Partial<T>): Promise<{ affected: number }>;
}

/** 通用 Fake Repository 工厂——`store` 必须是持久保存在 `FakeTaskDb` 实例上的数组引用 */
export function makeFakeRepo<T extends { id: string }>(store: T[]): FakeRepo<T> {
  return {
    async find(opts = {}) {
      return store.filter((row) => matchesPartial(row, opts.where ?? ({} as Partial<T>)));
    },
    async findOne(opts) {
      return store.find((row) => matchesPartial(row, opts.where)) ?? null;
    },
    async findOneBy(where) {
      return store.find((row) => matchesPartial(row, where)) ?? null;
    },
    create(data) {
      return {
        id: randomUUID(),
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      } as unknown as T;
    },
    async save(entity) {
      const idx = store.findIndex((row) => row.id === entity.id);
      if (idx >= 0) {
        store[idx] = entity;
      } else {
        store.push(entity);
      }
      return entity;
    },
    async delete(criteria) {
      const before = store.length;
      for (let i = store.length - 1; i >= 0; i -= 1) {
        const row = store[i];
        if (row && matchesPartial(row, criteria)) store.splice(i, 1);
      }
      return { affected: before - store.length };
    },
  };
}
