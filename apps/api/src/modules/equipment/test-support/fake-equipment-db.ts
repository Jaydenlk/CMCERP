// `equipment.spec.ts` 专用测试替身 — 不接入真实 Postgres，覆盖
// `equipment.service.ts`/`VisibilityGuard` 实际调用到的仓储方法面（`find`/
// `findOne`/`findOneBy`/`create`/`save`/`delete`），与
// `../../task/test-support/fake-task-db.ts` 同一设计思路（通用工厂函数
// `makeFakeRepo()` 复用，不逐表重复样板代码）。
import { randomUUID } from "node:crypto";
import { FindOperator } from "typeorm";
import { Member } from "../../org/entities/member.entity";
import { RoleAssignment } from "../../org/entities/role-assignment.entity";
import { EquipmentCategory } from "../entities/equipment-category.entity";
import { Equipment } from "../entities/equipment.entity";
import { BorrowRecord } from "../entities/borrow-record.entity";
import { ApprovalRecord } from "../../approval/entities/approval-record.entity";
// 集成合并（integration/wave7）补充：fin6 给 `ApprovalService` 构造函数新增
// 注入 `EscalationService`（48h 超时升级对接），本 harness 直接实例化
// `ApprovalService`（非经 `ApprovalModule` import），需补齐 `EscalationService`
// 完整依赖面，同 `../../approval/test-support/fake-approval-db.ts` 手法。
// equipment 业务路径（`approve`/`reject` → `ApprovalService.create()`）本身
// 不触达 `escalationService`（仅 `scanOverdueCreativeVideoReviews()` 使用），
// 这里只是满足 DI 编译期依赖，不改变任何业务断言。
import { ImAccountBinding } from "../../org/entities/im-account-binding.entity";
import { Task } from "../../task/entities/task.entity";
import { TaskType } from "../../task/entities/task-type.entity";
import { NotificationRule } from "../../notification/entities/notification-rule.entity";
import { NotificationRecord } from "../../notification/entities/notification-record.entity";
import { EscalationRecord } from "../../notification/entities/escalation-record.entity";
// C-4（docs/17 §2 波C）补充：`EquipmentService` 现注入真实 `FilesService`
// （`conditionPhotoAttachment` fileId 存在性校验），`FilesService` 自身需要
// `UploadedFile`/`TimetableSubmission` 仓储（后者供其下载权限判断分支使用，
// 本 harness 覆盖的 equipment 业务路径不触达该分支，空表即可满足 DI）。
import { UploadedFile } from "../../files/entities/uploaded-file.entity";
import { TimetableSubmission } from "../../org/timetable/entities/timetable-submission.entity";

function matchesPartial<T extends object>(row: T, where: Partial<T>): boolean {
  return (Object.keys(where) as (keyof T)[]).every((key) => {
    const expected = where[key];
    if (expected instanceof FindOperator) {
      if (expected.type === "isNull") {
        return row[key] === null;
      }
      throw new Error(`FakeEquipmentDb: 未支持的 FindOperator 类型 ${expected.type}`);
    }
    return row[key] === expected;
  });
}

export class FakeEquipmentDb {
  members: Member[] = [];
  roleAssignments: RoleAssignment[] = [];
  equipmentCategories: EquipmentCategory[] = [];
  equipment: Equipment[] = [];
  borrowRecords: BorrowRecord[] = [];
  approvalRecords: ApprovalRecord[] = [];
  // 集成合并（integration/wave7）补充：满足 `EscalationService`/`NotificationService`
  // 完整依赖面所需的空表（equipment 业务路径不产生这些表的数据）。
  imAccountBindings: ImAccountBinding[] = [];
  tasks: Task[] = [];
  taskTypes: TaskType[] = [];
  notificationRules: NotificationRule[] = [];
  notificationRecords: NotificationRecord[] = [];
  escalationRecords: EscalationRecord[] = [];
  // C-4 补充：`FilesService` 完整依赖面所需的空表。
  uploadedFiles: UploadedFile[] = [];
  timetableSubmissions: TimetableSubmission[] = [];
}

export interface FakeRepo<T> {
  find(opts?: { where?: Partial<T> }): Promise<T[]>;
  findOne(opts: { where: Partial<T> }): Promise<T | null>;
  findOneBy(where: Partial<T>): Promise<T | null>;
  create(data: Partial<T>): T;
  save(entity: T): Promise<T>;
  delete(criteria: Partial<T>): Promise<{ affected: number }>;
}

/** 通用 Fake Repository 工厂——`store` 必须是持久保存在 `FakeEquipmentDb` 实例上的数组引用 */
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
