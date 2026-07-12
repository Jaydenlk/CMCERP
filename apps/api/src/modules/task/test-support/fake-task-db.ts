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
import { ApprovalRecord } from "../../approval/entities/approval-record.entity";
import { ImAccountBinding } from "../../org/entities/im-account-binding.entity";
import { NotificationRule } from "../../notification/entities/notification-rule.entity";
import { NotificationRecord } from "../../notification/entities/notification-record.entity";
import { EscalationRecord } from "../../notification/entities/escalation-record.entity";
// C-4（docs/17 §2 波C）补充：`TimetableService`/`EquipmentService` 现均可能
// 注入真实 `FilesService`（fileId 存在性校验），供需要装配二者之一的消费方
// （如 `timetable-handoff-tools.spec.ts`）复用同一份 fake 表，不逐处新建。
import { BorrowRecord } from "../../equipment/entities/borrow-record.entity";
import { UploadedFile } from "../../files/entities/uploaded-file.entity";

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
  /** T13：`reviewTask()` 双审/两阶段判定回填需要真实 `ApprovalService` + 本 fake repo。 */
  approvalRecords: ApprovalRecord[] = [];
  /**
   * fin6 对接：`ApprovalService` 现注入真实 `EscalationService`（48 小时超时
   * 升级落库/发通知），本 harness 需为其完整依赖面补齐 fake repo（同
   * `../../notification/test-support/fake-notification-db.ts` 的表清单）。
   */
  imAccountBindings: ImAccountBinding[] = [];
  notificationRules: NotificationRule[] = [];
  notificationRecords: NotificationRecord[] = [];
  escalationRecords: EscalationRecord[] = [];
  // C-4 补充：`FilesService` 完整依赖面所需的表（仅供需要装配
  // `TimetableService`/`EquipmentService` 的消费方使用，其余既有消费方不受
  // 影响——新增字段默认空数组）。
  borrowRecords: BorrowRecord[] = [];
  uploadedFiles: UploadedFile[] = [];

  private claimMutex: Promise<unknown> = Promise.resolve();

  /**
   * `task.service.ts` `claimSquareAssignment()` 的
   * `taskAssignmentRepo.createQueryBuilder().update(TaskAssignment).set({...})
   * .where(...).execute()` 单条原子 UPDATE 在本 fake 环境下的忠实复刻——同
   * `../../auth/test-support/fake-db.ts` `atomicIncrementUsedCountIfEligible`
   * 同一设计思路：用一条 Promise 互斥队列把"读取 -> 判断资格 -> 写入"三步
   * 串行化，还原 Postgres 对同一行执行 `UPDATE ... WHERE` 时的行级锁互斥，
   * 保证"先到先得"——命中 0 行（已被抢先认领/非 square_claim/非
   * awaiting_confirmation）时返回 0，调用方据此判定 `RESOURCE_CONFLICT`。
   */
  async claimSquareAssignmentIfEligible(
    assignmentId: string,
    claimedByMemberId: string,
  ): Promise<number> {
    const run = async (): Promise<number> => {
      // 模拟一次网络往返延迟，制造若无互斥保护就会出现的竞态窗口。
      await new Promise((resolve) => setTimeout(resolve, 5));
      const assignment = this.taskAssignments.find((a) => a.id === assignmentId);
      if (!assignment) return 0;
      if (assignment.method !== "square_claim") return 0;
      if (assignment.claimedByMemberId !== null) return 0;
      if (assignment.confirmStatus !== "awaiting_confirmation") return 0;
      assignment.claimedByMemberId = claimedByMemberId;
      assignment.confirmStatus = "confirmed";
      return 1;
    };
    const scheduled = this.claimMutex.then(run);
    this.claimMutex = scheduled.then(
      () => undefined,
      () => undefined,
    );
    return scheduled;
  }
}

/**
 * `taskAssignmentRepo.createQueryBuilder().update(TaskAssignment).set({...})
 * .where(sql, params).execute()` 调用链的 fake 复刻——只需要保持这一形状
 * 可链式调用（同 `../../auth/test-support/fake-db.ts`
 * `FakeUpdateQueryBuilder` 同一手法），真正的原子判定收敛到
 * `FakeTaskDb.claimSquareAssignmentIfEligible()`。
 */
export class FakeTaskAssignmentUpdateQueryBuilder {
  private assignmentId: string | undefined;
  private newClaimedByMemberId: string | undefined;

  constructor(private readonly db: FakeTaskDb) {}

  update(): this {
    return this;
  }

  set(values: { claimedByMemberId?: string | null }): this {
    if (values.claimedByMemberId) {
      this.newClaimedByMemberId = values.claimedByMemberId;
    }
    return this;
  }

  where(_sql: string, params: { id: string }): this {
    this.assignmentId = params.id;
    return this;
  }

  async execute(): Promise<{ affected: number }> {
    if (!this.assignmentId || !this.newClaimedByMemberId) {
      throw new Error(
        "FakeTaskAssignmentUpdateQueryBuilder: where()/set() 未提供 id/claimedByMemberId 参数",
      );
    }
    const affected = await this.db.claimSquareAssignmentIfEligible(
      this.assignmentId,
      this.newClaimedByMemberId,
    );
    return { affected };
  }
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

/**
 * `TaskAssignment` 专用 Fake Repository 工厂——在通用 `makeFakeRepo()` 基础上
 * 追加 `createQueryBuilder()`，支撑 `claimSquareAssignment()` 的原子认领
 * UPDATE（见 `FakeTaskAssignmentUpdateQueryBuilder` 头部注释）。其余仓储
 * 方法面与通用工厂完全一致，不重复实现。
 */
export function makeFakeTaskAssignmentRepo(
  db: FakeTaskDb,
): FakeRepo<TaskAssignment> & { createQueryBuilder(): FakeTaskAssignmentUpdateQueryBuilder } {
  return {
    ...makeFakeRepo(db.taskAssignments),
    createQueryBuilder() {
      return new FakeTaskAssignmentUpdateQueryBuilder(db);
    },
  };
}
