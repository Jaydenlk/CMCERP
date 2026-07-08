// `approval.spec.ts` 专用测试替身 — 不接入真实 Postgres，覆盖
// `approval.service.ts`/`VisibilityGuard` 实际调用到的仓储方法面
// （`find`/`findOneBy`/`create`/`save`），与
// `../../task/test-support/fake-task-db.ts` 同一设计思路（各模块独立维护
// 自己的测试替身，不跨模块共享，见该文件头部注释）。
import { randomUUID } from "node:crypto";
import { FindOperator } from "typeorm";
import { Member } from "../../org/entities/member.entity";
import { RoleAssignment } from "../../org/entities/role-assignment.entity";
import { ApprovalRecord } from "../entities/approval-record.entity";
import { ImAccountBinding } from "../../org/entities/im-account-binding.entity";
import { Task } from "../../task/entities/task.entity";
import { TaskType } from "../../task/entities/task-type.entity";
import { NotificationRule } from "../../notification/entities/notification-rule.entity";
import { NotificationRecord } from "../../notification/entities/notification-record.entity";
import { EscalationRecord } from "../../notification/entities/escalation-record.entity";

function matchesPartial<T extends object>(row: T, where: Partial<T>): boolean {
  return (Object.keys(where) as (keyof T)[]).every((key) => {
    const expected = where[key];
    if (expected instanceof FindOperator) {
      if (expected.type === "isNull") {
        return row[key] === null;
      }
      throw new Error(`FakeApprovalDb: 未支持的 FindOperator 类型 ${expected.type}`);
    }
    return row[key] === expected;
  });
}

export class FakeApprovalDb {
  members: Member[] = [];
  roleAssignments: RoleAssignment[] = [];
  approvalRecords: ApprovalRecord[] = [];
  /**
   * fin6 对接：`ApprovalService` 现注入真实 `EscalationService`（48 小时超时
   * 升级落库/发通知），本 fake db 需补齐其完整依赖面（同
   * `../../notification/test-support/fake-notification-db.ts` 的表清单）。
   */
  imAccountBindings: ImAccountBinding[] = [];
  tasks: Task[] = [];
  taskTypes: TaskType[] = [];
  notificationRules: NotificationRule[] = [];
  notificationRecords: NotificationRecord[] = [];
  escalationRecords: EscalationRecord[] = [];
}

export interface FakeRepo<T> {
  find(opts?: { where?: Partial<T> }): Promise<T[]>;
  findOne(opts: { where: Partial<T> }): Promise<T | null>;
  findOneBy(where: Partial<T>): Promise<T | null>;
  create(data: Partial<T>): T;
  save(entity: T): Promise<T>;
}

/** 通用 Fake Repository 工厂——`store` 必须是持久保存在 `FakeApprovalDb` 实例上的数组引用。 */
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
