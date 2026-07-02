// `auth.spec.ts` 专用测试替身 — 不接入真实 Postgres，聚焦 `auth.service.ts`
// 实际调用到的仓储方法面（`findOne`/`findOneBy`/`find`/`create`/`save`/
// `createQueryBuilder`/`manager.transaction`）。
//
// 并发安全性说明（对应 STOP 判据："并发同码注册两次仅一个成功"）：
// `FakeDb.atomicIncrementUsedCountIfEligible` 用一条 Promise 互斥队列把
// "读取 usedCount → 判断 → +1" 三步串行化，忠实还原 Postgres 对同一行
// 执行 `UPDATE ... WHERE` 时的行级锁互斥（真实数据库靠引擎保证原子性，
// 这里靠互斥队列保证——保证的"性质"一致：`auth.service.ts` 必须把整个
// 判断+自增收敛成单次不可分割的调用，而不是"先 SELECT 到应用层判断，
// 再 UPDATE"的两步组合，后者在本 fake 里一样会被并发击穿，因为互斥只
// 保护这一个方法内部，不会替业务代码兜底两步组合的竞态）。
import { randomUUID } from "node:crypto";
import { FindOperator } from "typeorm";
import { Member } from "../../org/entities/member.entity";
import { RoleAssignment } from "../../org/entities/role-assignment.entity";
import { ImAccountBinding } from "../../org/entities/im-account-binding.entity";
import { InviteCode } from "../entities/invite-code.entity";
import { InviteCodeUsageRecord } from "../entities/invite-code-usage-record.entity";

/**
 * 支持 `auth.service.ts` 里两处 where 用法：普通值相等比较，以及
 * `IsNull()`（TypeORM `FindOperator`，`GET /auth/me` 查当前生效角色任命
 * 用到）。忠实识别 `FindOperator` 而非把它当普通值做 `===` 比较。
 */
function matchesPartial<T extends object>(row: T, where: Partial<T>): boolean {
  return (Object.keys(where) as (keyof T)[]).every((key) => {
    const expected = where[key];
    if (expected instanceof FindOperator) {
      if (expected.type === "isNull") {
        return row[key] === null;
      }
      throw new Error(`FakeDb: 未支持的 FindOperator 类型 ${expected.type}`);
    }
    return row[key] === expected;
  });
}

export class FakeDb {
  members: Member[] = [];
  roleAssignments: RoleAssignment[] = [];
  imBindings: ImAccountBinding[] = [];
  inviteCodes: InviteCode[] = [];
  usageRecords: InviteCodeUsageRecord[] = [];

  private updateMutex: Promise<unknown> = Promise.resolve();

  snapshot() {
    return {
      members: this.members.map((m) => ({ ...m })),
      roleAssignments: this.roleAssignments.map((r) => ({ ...r })),
      imBindings: this.imBindings.map((b) => ({ ...b })),
      inviteCodes: this.inviteCodes.map((c) => ({ ...c })),
      usageRecords: this.usageRecords.map((u) => ({ ...u })),
    };
  }

  restore(snapshot: ReturnType<FakeDb["snapshot"]>): void {
    this.members = snapshot.members;
    this.roleAssignments = snapshot.roleAssignments;
    this.imBindings = snapshot.imBindings;
    this.inviteCodes = snapshot.inviteCodes;
    this.usageRecords = snapshot.usageRecords;
  }

  async atomicIncrementUsedCountIfEligible(
    id: string,
    now: Date,
  ): Promise<number> {
    const run = async (): Promise<number> => {
      // 模拟一次网络往返延迟，制造若无互斥保护就会出现的竞态窗口
      await new Promise((resolve) => setTimeout(resolve, 5));
      const code = this.inviteCodes.find((c) => c.id === id);
      if (!code) return 0;
      if (code.status !== "active") return 0;
      if (code.usedCount >= code.maxUses) return 0;
      if (code.expiresAt.getTime() <= now.getTime()) return 0;
      code.usedCount += 1;
      return 1;
    };
    const scheduled = this.updateMutex.then(run);
    this.updateMutex = scheduled.then(
      () => undefined,
      () => undefined,
    );
    return scheduled;
  }
}

export class FakeUpdateQueryBuilder {
  private targetId: string | undefined;
  private now = new Date();

  constructor(private readonly db: FakeDb) {}

  // 忠实复刻的调用链只需要 `.update(Entity).set({...}).where(sql, params).execute()`
  // 这一形状；`Entity`/`setter` 参数在真实 TypeORM 里决定生成的 SQL，本 fake
  // 已经在 `where()` 里拿到判定所需的全部信息，因此这两个方法只需保持链式
  // 调用可行，故不声明形参（JS/TS 允许调用时传参数多于函数签名声明）。
  update(): this {
    return this;
  }

  set(): this {
    return this;
  }

  where(_sql: string, params: { id: string; now?: Date }): this {
    this.targetId = params.id;
    if (params.now) {
      this.now = params.now;
    }
    return this;
  }

  async execute(): Promise<{ affected: number }> {
    if (!this.targetId) {
      throw new Error("FakeUpdateQueryBuilder: where() 未提供 id 参数");
    }
    const affected = await this.db.atomicIncrementUsedCountIfEligible(
      this.targetId,
      this.now,
    );
    return { affected };
  }
}

export class FakeManager {
  constructor(private readonly db: FakeDb) {}

  getRepository(
    entityClass: unknown,
  ): FakeMemberRepo | FakeInviteCodeRepo | FakeUsageRepo {
    if (entityClass === Member) return new FakeMemberRepo(this.db);
    if (entityClass === InviteCode) return new FakeInviteCodeRepo(this.db);
    if (entityClass === InviteCodeUsageRecord) {
      return new FakeUsageRepo(this.db);
    }
    throw new Error("FakeManager.getRepository: 未支持的 entity");
  }

  createQueryBuilder(): FakeUpdateQueryBuilder {
    return new FakeUpdateQueryBuilder(this.db);
  }

  async transaction<R>(cb: (manager: FakeManager) => Promise<R>): Promise<R> {
    const snapshot = this.db.snapshot();
    try {
      return await cb(this);
    } catch (err) {
      this.db.restore(snapshot);
      throw err;
    }
  }
}

export class FakeMemberQueryBuilder {
  private predicate: ((m: Member) => boolean) | null = null;

  constructor(private readonly db: FakeDb) {}

  addSelect(): this {
    // no-op：fake 行本身不隐藏 passwordHash 字段，无需真实执行"补选列"
    return this;
  }

  where(_sql: string, params: { identifier: string }): this {
    const identifier = params.identifier;
    this.predicate = (m) => m.phone === identifier || m.email === identifier;
    return this;
  }

  async getOne(): Promise<Member | null> {
    if (!this.predicate) return null;
    return this.db.members.find(this.predicate) ?? null;
  }
}

export class FakeMemberRepo {
  readonly manager: FakeManager;

  constructor(private readonly db: FakeDb) {
    this.manager = new FakeManager(db);
  }

  async findOneBy(where: Partial<Member>): Promise<Member | null> {
    return this.db.members.find((m) => matchesPartial(m, where)) ?? null;
  }

  async findOne(opts: {
    where: Partial<Member> | Partial<Member>[];
  }): Promise<Member | null> {
    const wheres = Array.isArray(opts.where) ? opts.where : [opts.where];
    return (
      this.db.members.find((m) => wheres.some((w) => matchesPartial(m, w))) ??
      null
    );
  }

  create(data: Partial<Member>): Member {
    return { id: randomUUID(), ...data } as Member;
  }

  async save(member: Member): Promise<Member> {
    const idx = this.db.members.findIndex((m) => m.id === member.id);
    if (idx >= 0) {
      this.db.members[idx] = member;
    } else {
      this.db.members.push(member);
    }
    return member;
  }

  createQueryBuilder(): FakeMemberQueryBuilder {
    return new FakeMemberQueryBuilder(this.db);
  }
}

export class FakeRoleAssignmentRepo {
  constructor(private readonly db: FakeDb) {}

  async find(opts: {
    where: Partial<RoleAssignment>;
  }): Promise<RoleAssignment[]> {
    return this.db.roleAssignments.filter((r) => matchesPartial(r, opts.where));
  }
}

export class FakeImAccountBindingRepo {
  constructor(private readonly db: FakeDb) {}

  async findOne(opts: {
    where: Partial<ImAccountBinding>;
  }): Promise<ImAccountBinding | null> {
    return this.db.imBindings.find((b) => matchesPartial(b, opts.where)) ?? null;
  }
}

export class FakeInviteCodeRepo {
  readonly manager: FakeManager;

  constructor(private readonly db: FakeDb) {
    this.manager = new FakeManager(db);
  }

  async findOne(opts: {
    where: Partial<InviteCode>;
  }): Promise<InviteCode | null> {
    return this.db.inviteCodes.find((c) => matchesPartial(c, opts.where)) ?? null;
  }
}

export class FakeUsageRepo {
  constructor(private readonly db: FakeDb) {}

  create(data: Partial<InviteCodeUsageRecord>): InviteCodeUsageRecord {
    return { id: randomUUID(), ...data } as InviteCodeUsageRecord;
  }

  async save(
    record: InviteCodeUsageRecord,
  ): Promise<InviteCodeUsageRecord> {
    this.db.usageRecords.push(record);
    return record;
  }
}
