// `dashboard.spec.ts` 专用测试替身 — 不接入真实 Postgres，覆盖
// `dashboard.service.ts`/`VisibilityGuard` 实际调用到的仓储方法面（`find`/
// `findOneBy`），与 `../../contribution/test-support/fake-contribution-db.ts`
// 同一设计思路（本模块无写操作，比 task/equipment 的替身更简单，不需要
// `delete`/`createQueryBuilder`）。
import { randomUUID } from "node:crypto";
import { FindOperator } from "typeorm";
import { Member } from "../../org/entities/member.entity";
import { RoleAssignment } from "../../org/entities/role-assignment.entity";
import { TimetableSlot } from "../../org/timetable/entities/timetable-slot.entity";
import { Task } from "../../task/entities/task.entity";
import { TaskAssignment } from "../../task/entities/task-assignment.entity";
import { Project } from "../../project/entities/project.entity";
import { ProjectMember } from "../../project/entities/project-member.entity";
import { Equipment } from "../../equipment/entities/equipment.entity";
import { BorrowRecord } from "../../equipment/entities/borrow-record.entity";
import { ContributionLedgerEntry } from "../../contribution/entities/contribution-ledger-entry.entity";

function matchesPartial<T extends object>(row: T, where: Partial<T>): boolean {
  return (Object.keys(where) as (keyof T)[]).every((key) => {
    const expected = where[key];
    if (expected instanceof FindOperator) {
      if (expected.type === "isNull") {
        return row[key] === null;
      }
      throw new Error(`FakeDashboardDb: 未支持的 FindOperator 类型 ${expected.type}`);
    }
    return row[key] === expected;
  });
}

export class FakeDashboardDb {
  members: Member[] = [];
  roleAssignments: RoleAssignment[] = [];
  timetableSlots: TimetableSlot[] = [];
  tasks: Task[] = [];
  taskAssignments: TaskAssignment[] = [];
  projects: Project[] = [];
  projectMembers: ProjectMember[] = [];
  equipment: Equipment[] = [];
  borrowRecords: BorrowRecord[] = [];
  ledgerEntries: ContributionLedgerEntry[] = [];
}

export interface FakeRepo<T> {
  find(opts?: { where?: Partial<T> }): Promise<T[]>;
  findOne(opts: { where: Partial<T> }): Promise<T | null>;
  findOneBy(where: Partial<T>): Promise<T | null>;
  create(data: Partial<T>): T;
  save(entity: T): Promise<T>;
}

/** 通用 Fake Repository 工厂——`store` 必须是持久保存在 `FakeDashboardDb` 实例上的数组引用 */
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
  };
}
