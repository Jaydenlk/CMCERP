// `notification.spec.ts` 专用测试替身 — 不接入真实 Postgres，覆盖
// `notification.service.ts`/`rules-engine.service.ts`/`escalation.service.ts`
// 实际调用到的仓储方法面（`find`/`findOne`/`findOneBy`/`create`/`save`/
// `createQueryBuilder`），与 `../../task/test-support/fake-task-db.ts`/
// `../../privacy/test-support/fake-privacy-db.ts` 同一设计思路，独立成一份
// 自包含文件（避免跨模块测试耦合，同既有先例）。
import { randomUUID } from "node:crypto";
import { FindOperator } from "typeorm";
import { Member } from "../../org/entities/member.entity";
import { RoleAssignment } from "../../org/entities/role-assignment.entity";
import { ImAccountBinding } from "../../org/entities/im-account-binding.entity";
import { Task } from "../../task/entities/task.entity";
import { TaskType } from "../../task/entities/task-type.entity";
import { NotificationRule } from "../entities/notification-rule.entity";
import { NotificationRecord } from "../entities/notification-record.entity";
import { EscalationRecord } from "../entities/escalation-record.entity";

function matchesPartial<T extends object>(row: T, where: Partial<T>): boolean {
  return (Object.keys(where) as (keyof T)[]).every((key) => {
    const expected = where[key];
    if (expected instanceof FindOperator) {
      if (expected.type === "isNull") {
        return row[key] === null;
      }
      throw new Error(`FakeNotificationDb: 未支持的 FindOperator 类型 ${expected.type}`);
    }
    return row[key] === expected;
  });
}

export class FakeNotificationDb {
  members: Member[] = [];
  roleAssignments: RoleAssignment[] = [];
  imAccountBindings: ImAccountBinding[] = [];
  tasks: Task[] = [];
  taskTypes: TaskType[] = [];
  notificationRules: NotificationRule[] = [];
  notificationRecords: NotificationRecord[] = [];
  escalationRecords: EscalationRecord[] = [];
}

export interface FakeRepo<T> {
  find(opts?: { where?: Partial<T>; order?: Record<string, "ASC" | "DESC"> }): Promise<T[]>;
  findOne(opts: { where: Partial<T> }): Promise<T | null>;
  findOneBy(where: Partial<T>): Promise<T | null>;
  create(data: Partial<T>): T;
  save(entity: T): Promise<T>;
}

/** 通用 Fake Repository 工厂——`store` 必须是持久保存在 `FakeNotificationDb` 实例上的数组引用。 */
export function makeFakeRepo<T extends { id: string }>(store: T[]): FakeRepo<T> {
  return {
    async find(opts = {}) {
      let rows = store.filter((row) =>
        matchesPartial(row, opts.where ?? ({} as Partial<T>)),
      );
      const orderEntries = opts.order ? Object.entries(opts.order) : [];
      if (orderEntries.length > 0) {
        const [field, direction] = orderEntries[0] as [string, "ASC" | "DESC"];
        rows = rows.slice().sort((a, b) => {
          const av = (a as unknown as Record<string, unknown>)[field];
          const bv = (b as unknown as Record<string, unknown>)[field];
          const cmp = String(av).localeCompare(String(bv));
          return direction === "DESC" ? -cmp : cmp;
        });
      }
      return rows;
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

/**
 * 通用 Fake QueryBuilder —— 解析 `"<alias>.<field> <op> :<param>"` 形状的
 * `where()`/`andWhere()` 条件（`op` 支持 `=`/`>=`/`<=`），与
 * `../../privacy/test-support/fake-privacy-db.ts` 的
 * `FakeAuditLogQueryBuilder` 同一手法，泛化为不写死 alias 名。
 */
class FakeQueryBuilder<T> {
  private readonly predicates: Array<(row: T) => boolean> = [];
  private sortField: string | undefined;
  private sortDesc = true;
  private skipN = 0;
  private takeN = Number.MAX_SAFE_INTEGER;

  constructor(private readonly rows: T[]) {}

  private addCondition(sql: string, params: Record<string, unknown>): void {
    const match = /^\s*\w+\.(\w+)\s*(=|>=|<=)\s*:(\w+)\s*$/.exec(sql);
    if (!match) {
      throw new Error(`FakeQueryBuilder: 未支持的条件写法 "${sql}"`);
    }
    const field = match[1] as string;
    const operator = match[2] as string;
    const paramKey = match[3] as string;
    const value = params[paramKey];
    this.predicates.push((row) => {
      const rowValue = (row as unknown as Record<string, unknown>)[field];
      if (operator === "=") return rowValue === value;
      const rowTime = (rowValue as Date).getTime();
      const valueTime = (value as Date).getTime();
      if (operator === ">=") return rowTime >= valueTime;
      if (operator === "<=") return rowTime <= valueTime;
      return false;
    });
  }

  where(sql: string, params: Record<string, unknown> = {}): this {
    this.addCondition(sql, params);
    return this;
  }

  andWhere(sql: string, params: Record<string, unknown> = {}): this {
    this.addCondition(sql, params);
    return this;
  }

  orderBy(field: string, direction: "ASC" | "DESC" = "ASC"): this {
    const parts = field.split(".");
    this.sortField = parts[parts.length - 1];
    this.sortDesc = direction === "DESC";
    return this;
  }

  skip(n: number): this {
    this.skipN = n;
    return this;
  }

  take(n: number): this {
    this.takeN = n;
    return this;
  }

  async getManyAndCount(): Promise<[T[], number]> {
    const filtered = this.rows.filter((row) =>
      this.predicates.every((predicate) => predicate(row)),
    );
    const sorted = this.sortField
      ? filtered.slice().sort((a, b) => {
          const field = this.sortField as string;
          const av = (a as unknown as Record<string, unknown>)[field] as Date;
          const bv = (b as unknown as Record<string, unknown>)[field] as Date;
          const cmp = av.getTime() - bv.getTime();
          return this.sortDesc ? -cmp : cmp;
        })
      : filtered;
    const total = sorted.length;
    const paged = sorted.slice(this.skipN, this.skipN + this.takeN);
    return [paged, total];
  }
}

/**
 * `NotificationRecord` 专用 Fake Repository 工厂——在通用 `makeFakeRepo()`
 * 基础上追加 `createQueryBuilder()`，支撑 `notification.service.ts`
 * `listRecords()` 的分页查询。
 */
export function makeFakeNotificationRecordRepo(
  db: FakeNotificationDb,
): FakeRepo<NotificationRecord> & {
  createQueryBuilder(alias?: string): FakeQueryBuilder<NotificationRecord>;
} {
  return {
    ...makeFakeRepo(db.notificationRecords),
    createQueryBuilder() {
      return new FakeQueryBuilder<NotificationRecord>(db.notificationRecords);
    },
  };
}
