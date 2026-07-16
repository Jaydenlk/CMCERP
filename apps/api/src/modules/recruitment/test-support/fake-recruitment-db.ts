// `recruitment.spec.ts` 专用测试替身 — 不接入真实 Postgres，覆盖
// `recruitment.service.ts`/`VisibilityGuard` 实际调用到的仓储方法面
// （`find`/`findOne`/`findOneBy`/`create`/`save`），与
// `../../equipment/test-support/fake-equipment-db.ts` 同一设计思路（各模块
// 独立维护自己的测试替身，不跨模块共享）。
import { randomUUID } from "node:crypto";
import { FindOperator } from "typeorm";
import { Member } from "../../org/entities/member.entity";
import { RoleAssignment } from "../../org/entities/role-assignment.entity";
import { InviteCode } from "../../auth/entities/invite-code.entity";
import { InviteCodeUsageRecord } from "../../auth/entities/invite-code-usage-record.entity";
import { RecruitmentApplication } from "../entities/recruitment-application.entity";
import { ApprovalRecord } from "../../approval/entities/approval-record.entity";
// `ApprovalService` 现注入真实 `EscalationService`（48 小时超时升级对接），
// 本 harness 直接实例化 `ApprovalService`（非经 `ApprovalModule` import），
// 需补齐 `EscalationService` 完整依赖面，同
// `../../equipment/test-support/fake-equipment-db.ts` 既有手法。
// recruitment 的 review 端点只调用 `ApprovalService.create()`，不触达
// `escalationService`，这里纯粹是满足 DI 编译期依赖，不改变任何业务断言。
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
      // G42：`listInviteCodeUsageRecords()` 用 `In(memberIds)` 批量查成员姓名，
      // 同 `../../announcement/test-support/fake-announcement-db.ts` 既有写法。
      if (expected.type === "in") {
        const values = expected.value as unknown[];
        return values.includes(row[key]);
      }
      throw new Error(`FakeRecruitmentDb: 未支持的 FindOperator 类型 ${expected.type}`);
    }
    return row[key] === expected;
  });
}

export class FakeRecruitmentDb {
  members: Member[] = [];
  roleAssignments: RoleAssignment[] = [];
  inviteCodes: InviteCode[] = [];
  inviteCodeUsageRecords: InviteCodeUsageRecord[] = [];
  recruitmentApplications: RecruitmentApplication[] = [];
  approvalRecords: ApprovalRecord[] = [];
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

/** 通用 Fake Repository 工厂——`store` 必须是持久保存在 `FakeRecruitmentDb` 实例上的数组引用。 */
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
