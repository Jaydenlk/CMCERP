// `contribution.spec.ts` 专用测试替身 — 不接入真实 Postgres，覆盖
// `contribution.service.ts` 实际调用到的仓储方法面（`find`/`findOne`/
// `findOneBy`/`create`/`save`），与 `../../handoff/test-support/fake-handoff-db.ts`
// 同一设计思路（本模块无跨仓储事务需求，不需要 `FakeManager`/`transaction()`
// 那层能力，比 handoff 的替身更简单）。
import { randomUUID } from "node:crypto";
import { And, FindOperator } from "typeorm";
import { Member } from "../../org/entities/member.entity";
import { RoleAssignment } from "../../org/entities/role-assignment.entity";
import { HoldingTraceRecord } from "../../handoff/entities/holding-trace-record.entity";
import { ContributionLedgerEntry } from "../entities/contribution-ledger-entry.entity";
import { ContributionWeightConfig } from "../entities/contribution-weight-config.entity";
import { Badge } from "../entities/badge.entity";
import { MemberBadge } from "../entities/member-badge.entity";
// C-4（docs/17 §2 波C）补充：`ContributionService` 现注入 `UploadedFile`
// 仓储（`iconAttachment` fileId 存在性校验）。
import { UploadedFile } from "../../files/entities/uploaded-file.entity";

function matchesOperator(value: unknown, expected: FindOperator<unknown>): boolean {
  if (expected.type === "isNull") return value === null;
  if (expected.type === "moreThanOrEqual") {
    const bound = (expected as unknown as { value: Date }).value;
    return value instanceof Date && value.getTime() >= bound.getTime();
  }
  if (expected.type === "lessThanOrEqual") {
    const bound = (expected as unknown as { value: Date }).value;
    return value instanceof Date && value.getTime() <= bound.getTime();
  }
  if (expected.type === "and") {
    const operators = (expected as unknown as { value: FindOperator<unknown>[] }).value;
    return operators.every((op) => matchesOperator(value, op));
  }
  throw new Error(`FakeContributionDb: 未支持的 FindOperator 类型 ${expected.type}`);
}

function matchesPartial<T extends object>(row: T, where: Partial<T>): boolean {
  return (Object.keys(where) as (keyof T)[]).every((key) => {
    const expected = where[key];
    if (expected instanceof FindOperator) {
      return matchesOperator(row[key], expected as FindOperator<unknown>);
    }
    return row[key] === expected;
  });
}

export class FakeContributionDb {
  members: Member[] = [];
  roleAssignments: RoleAssignment[] = [];
  holdingTraceRecords: HoldingTraceRecord[] = [];
  ledgerEntries: ContributionLedgerEntry[] = [];
  weightConfigs: ContributionWeightConfig[] = [];
  badges: Badge[] = [];
  memberBadges: MemberBadge[] = [];
  // C-4 补充。
  uploadedFiles: UploadedFile[] = [];
}

export interface FakeRepo<T> {
  find(opts?: { where?: Partial<T> }): Promise<T[]>;
  findOne(opts: { where: Partial<T> }): Promise<T | null>;
  findOneBy(where: Partial<T>): Promise<T | null>;
  create(data: Partial<T>): T;
  save(entity: T): Promise<T>;
}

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

// 供 `contribution.service.ts` 内部直接 `import { And } from "typeorm"` 组合
// `fromDate`/`toDate` 条件时，替身也需要认识同一个 `And` 操作符，故本文件
// 重新导出，供 `.spec.ts` 测试用例组装 fixture 时如需直接构造同款查询条件
// 复用（当前测试未直接使用，导出以保持与 service 实现同源，防止未来漂移）。
export { And };
