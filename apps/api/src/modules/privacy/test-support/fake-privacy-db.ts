// `privacy.spec.ts` / `privacy-guard.spec.ts` 专用测试替身 — 不接入真实
// Postgres，聚焦 `VisibilityGuard`/`PrivacyService`/`RetentionCleanupCron`
// 实际调用到的仓储方法面（`findOneBy`/`find`/`create`/`save`/`update`/
// `delete`/`createQueryBuilder`/`manager.transaction`），与
// `../../auth/test-support/fake-db.ts` 同一设计思路（该文件服务 `auth.spec.ts`），
// 但独立成一份——两者服务不同实体集合，共享会引入不必要的耦合。
import { randomUUID } from "node:crypto";
import { FindOperator } from "typeorm";
import { Member } from "../../org/entities/member.entity";
import { RoleAssignment } from "../../org/entities/role-assignment.entity";
import { TimetableSlot } from "../../org/timetable/entities/timetable-slot.entity";
import { TimetableSubmission } from "../../org/timetable/entities/timetable-submission.entity";
import { AuditLog } from "../entities/audit-log.entity";
import { DataRetentionConfig } from "../entities/data-retention-config.entity";

function matchesPartial<T extends object>(row: T, where: Partial<T>): boolean {
  return (Object.keys(where) as (keyof T)[]).every((key) => {
    const expected = where[key];
    if (expected instanceof FindOperator) {
      if (expected.type === "isNull") {
        return row[key] === null;
      }
      throw new Error(`FakePrivacyDb: 未支持的 FindOperator 类型 ${expected.type}`);
    }
    return row[key] === expected;
  });
}

export class FakePrivacyDb {
  members: Member[] = [];
  roleAssignments: RoleAssignment[] = [];
  timetableSlots: TimetableSlot[] = [];
  timetableSubmissions: TimetableSubmission[] = [];
  auditLogs: AuditLog[] = [];
  dataRetentionConfigs: DataRetentionConfig[] = [];

  snapshot() {
    return {
      members: this.members.map((m) => ({ ...m })),
      roleAssignments: this.roleAssignments.map((r) => ({ ...r })),
      timetableSlots: this.timetableSlots.map((s) => ({ ...s })),
      timetableSubmissions: this.timetableSubmissions.map((s) => ({ ...s })),
      auditLogs: this.auditLogs.map((a) => ({ ...a })),
      dataRetentionConfigs: this.dataRetentionConfigs.map((c) => ({ ...c })),
    };
  }

  restore(snapshot: ReturnType<FakePrivacyDb["snapshot"]>): void {
    this.members = snapshot.members;
    this.roleAssignments = snapshot.roleAssignments;
    this.timetableSlots = snapshot.timetableSlots;
    this.timetableSubmissions = snapshot.timetableSubmissions;
    this.auditLogs = snapshot.auditLogs;
    this.dataRetentionConfigs = snapshot.dataRetentionConfigs;
  }
}

export class FakeMemberRepo {
  readonly manager: FakePrivacyManager;

  constructor(private readonly db: FakePrivacyDb) {
    this.manager = new FakePrivacyManager(db);
  }

  async findOneBy(where: Partial<Member>): Promise<Member | null> {
    return this.db.members.find((m) => matchesPartial(m, where)) ?? null;
  }

  async find(opts: { where: Partial<Member> }): Promise<Member[]> {
    return this.db.members.filter((m) => matchesPartial(m, opts.where));
  }

  async update(
    criteria: Partial<Member>,
    partial: Partial<Member>,
  ): Promise<{ affected: number }> {
    let affected = 0;
    this.db.members = this.db.members.map((m) => {
      if (matchesPartial(m, criteria)) {
        affected += 1;
        return { ...m, ...partial };
      }
      return m;
    });
    return { affected };
  }
}

export class FakeRoleAssignmentRepo {
  constructor(private readonly db: FakePrivacyDb) {}

  async find(opts: { where: Partial<RoleAssignment> }): Promise<RoleAssignment[]> {
    return this.db.roleAssignments.filter((r) => matchesPartial(r, opts.where));
  }
}

function makeDeleteHandler<T extends { memberId: string }>(
  rows: () => T[],
  setRows: (next: T[]) => void,
) {
  return async (criteria: Partial<T>): Promise<{ affected: number }> => {
    const before = rows().length;
    setRows(rows().filter((row) => !matchesPartial(row, criteria)));
    const affected = before - rows().length;
    return { affected };
  };
}

export class FakeTimetableSlotRepo {
  constructor(private readonly db: FakePrivacyDb) {}

  delete = makeDeleteHandler<TimetableSlot>(
    () => this.db.timetableSlots,
    (next) => {
      this.db.timetableSlots = next;
    },
  );
}

export class FakeTimetableSubmissionRepo {
  constructor(private readonly db: FakePrivacyDb) {}

  delete = makeDeleteHandler<TimetableSubmission>(
    () => this.db.timetableSubmissions,
    (next) => {
      this.db.timetableSubmissions = next;
    },
  );
}

class FakeAuditLogQueryBuilder {
  private readonly predicates: Array<(row: AuditLog) => boolean> = [];
  private sortDesc = true;
  private skipN = 0;
  private takeN = Number.MAX_SAFE_INTEGER;

  constructor(private readonly db: FakePrivacyDb) {}

  andWhere(sql: string, params: Record<string, unknown>): this {
    const match = /log\.(\w+)\s*(=|>=|<=)\s*:(\w+)/.exec(sql);
    if (!match) {
      throw new Error(`FakeAuditLogQueryBuilder: 未支持的条件写法 "${sql}"`);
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
    return this;
  }

  orderBy(_field: string, direction: "ASC" | "DESC" = "ASC"): this {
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

  async getManyAndCount(): Promise<[AuditLog[], number]> {
    const filtered = this.db.auditLogs.filter((row) =>
      this.predicates.every((predicate) => predicate(row)),
    );
    const sorted = filtered.slice().sort((a, b) =>
      this.sortDesc
        ? b.createdAt.getTime() - a.createdAt.getTime()
        : a.createdAt.getTime() - b.createdAt.getTime(),
    );
    const total = sorted.length;
    const paged = sorted.slice(this.skipN, this.skipN + this.takeN);
    return [paged, total];
  }
}

export class FakeAuditLogRepo {
  constructor(private readonly db: FakePrivacyDb) {}

  create(data: Partial<AuditLog>): AuditLog {
    return {
      id: randomUUID(),
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    } as AuditLog;
  }

  async save(row: AuditLog): Promise<AuditLog> {
    const idx = this.db.auditLogs.findIndex((r) => r.id === row.id);
    if (idx >= 0) {
      this.db.auditLogs[idx] = row;
    } else {
      this.db.auditLogs.push(row);
    }
    return row;
  }

  async find(opts: {
    where: Partial<AuditLog>;
    order?: { createdAt?: "ASC" | "DESC" };
  }): Promise<AuditLog[]> {
    let rows = this.db.auditLogs.filter((r) => matchesPartial(r, opts.where));
    if (opts.order?.createdAt === "DESC") {
      rows = rows
        .slice()
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    }
    return rows;
  }

  createQueryBuilder(): FakeAuditLogQueryBuilder {
    return new FakeAuditLogQueryBuilder(this.db);
  }
}

export class FakeDataRetentionConfigRepo {
  constructor(private readonly db: FakePrivacyDb) {}

  async find(): Promise<DataRetentionConfig[]> {
    return [...this.db.dataRetentionConfigs];
  }

  async findOne(opts: {
    where: Partial<DataRetentionConfig>;
  }): Promise<DataRetentionConfig | null> {
    return (
      this.db.dataRetentionConfigs.find((c) => matchesPartial(c, opts.where)) ??
      null
    );
  }

  create(data: Partial<DataRetentionConfig>): DataRetentionConfig {
    return {
      id: randomUUID(),
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    } as DataRetentionConfig;
  }

  async save(row: DataRetentionConfig): Promise<DataRetentionConfig> {
    const idx = this.db.dataRetentionConfigs.findIndex((c) => c.id === row.id);
    if (idx >= 0) {
      this.db.dataRetentionConfigs[idx] = row;
    } else {
      this.db.dataRetentionConfigs.push(row);
    }
    return row;
  }
}

type FakeRepo =
  | FakeMemberRepo
  | FakeRoleAssignmentRepo
  | FakeTimetableSlotRepo
  | FakeTimetableSubmissionRepo
  | FakeAuditLogRepo
  | FakeDataRetentionConfigRepo;

export class FakePrivacyManager {
  constructor(private readonly db: FakePrivacyDb) {}

  getRepository(entityClass: unknown): FakeRepo {
    if (entityClass === Member) return new FakeMemberRepo(this.db);
    if (entityClass === RoleAssignment) return new FakeRoleAssignmentRepo(this.db);
    if (entityClass === TimetableSlot) return new FakeTimetableSlotRepo(this.db);
    if (entityClass === TimetableSubmission) {
      return new FakeTimetableSubmissionRepo(this.db);
    }
    if (entityClass === AuditLog) return new FakeAuditLogRepo(this.db);
    if (entityClass === DataRetentionConfig) {
      return new FakeDataRetentionConfigRepo(this.db);
    }
    throw new Error("FakePrivacyManager.getRepository: 未支持的 entity");
  }

  async transaction<R>(cb: (manager: FakePrivacyManager) => Promise<R>): Promise<R> {
    const snapshot = this.db.snapshot();
    try {
      return await cb(this);
    } catch (err) {
      this.db.restore(snapshot);
      throw err;
    }
  }
}
