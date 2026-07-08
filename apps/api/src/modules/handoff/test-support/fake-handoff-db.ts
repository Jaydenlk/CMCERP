// `handoff.spec.ts` 专用测试替身 — 不接入真实 Postgres，覆盖
// `handoff.service.ts`/`VisibilityGuard` 实际调用到的仓储方法面
// （`find`/`findOne`/`findOneBy`/`create`/`save`/`manager.getRepository`/
// `manager.transaction`），与 `../../task/test-support/fake-task-db.ts`
// （通用 `makeFakeRepo()` 工厂）、`../../auth/test-support/fake-db.ts`
// （`FakeManager`/`transaction()` 快照回滚）两处既有先例结合：`handoff.service.ts`
// `createHandoff()` 需要 `taskRepo.manager.transaction()` 里再
// `manager.getRepository(HandoffPacket)`/`manager.getRepository(HoldingTraceRecord)`/
// `manager.getRepository(TaskStateLog)`，故本文件用一个按 entity class 分派的
// 通用 `FakeManager`，比 `fake-task-db.ts` 单纯的工厂函数多一层"事务快照回滚"
// 能力，比 `auth/test-support/fake-db.ts` 硬编码三种 entity 的 `getRepository`
// 更通用（覆盖本模块实际用到的七张表）。
import { randomUUID } from "node:crypto";
import { FindOperator } from "typeorm";
import { Member } from "../../org/entities/member.entity";
import { RoleAssignment } from "../../org/entities/role-assignment.entity";
import { Task } from "../../task/entities/task.entity";
import { TaskAssignment } from "../../task/entities/task-assignment.entity";
import { TaskStateLog } from "../../task/entities/task-state-log.entity";
import { HandoffPacket } from "../entities/handoff-packet.entity";
import { HoldingTraceRecord } from "../entities/holding-trace-record.entity";

function matchesPartial<T extends object>(row: T, where: Partial<T>): boolean {
  return (Object.keys(where) as (keyof T)[]).every((key) => {
    const expected = where[key];
    if (expected instanceof FindOperator) {
      if (expected.type === "isNull") {
        return row[key] === null;
      }
      throw new Error(`FakeHandoffDb: 未支持的 FindOperator 类型 ${expected.type}`);
    }
    return row[key] === expected;
  });
}

export class FakeHandoffDb {
  members: Member[] = [];
  roleAssignments: RoleAssignment[] = [];
  tasks: Task[] = [];
  taskAssignments: TaskAssignment[] = [];
  taskStateLogs: TaskStateLog[] = [];
  handoffPackets: HandoffPacket[] = [];
  holdingTraceRecords: HoldingTraceRecord[] = [];

  snapshot() {
    return {
      members: this.members.map((m) => ({ ...m })),
      roleAssignments: this.roleAssignments.map((r) => ({ ...r })),
      tasks: this.tasks.map((t) => ({ ...t })),
      taskAssignments: this.taskAssignments.map((a) => ({ ...a })),
      taskStateLogs: this.taskStateLogs.map((l) => ({ ...l })),
      handoffPackets: this.handoffPackets.map((p) => ({ ...p })),
      holdingTraceRecords: this.holdingTraceRecords.map((h) => ({ ...h })),
    };
  }

  restore(snapshot: ReturnType<FakeHandoffDb["snapshot"]>): void {
    this.members = snapshot.members;
    this.roleAssignments = snapshot.roleAssignments;
    this.tasks = snapshot.tasks;
    this.taskAssignments = snapshot.taskAssignments;
    this.taskStateLogs = snapshot.taskStateLogs;
    this.handoffPackets = snapshot.handoffPackets;
    this.holdingTraceRecords = snapshot.holdingTraceRecords;
  }
}

export interface FakeRepo<T> {
  find(opts?: { where?: Partial<T> }): Promise<T[]>;
  findOne(opts: { where: Partial<T> }): Promise<T | null>;
  findOneBy(where: Partial<T>): Promise<T | null>;
  create(data: Partial<T>): T;
  save(entity: T): Promise<T>;
}

function makeFakeRepoOn<T extends { id: string }>(store: T[]): FakeRepo<T> {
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

export class FakeHandoffManager {
  constructor(private readonly db: FakeHandoffDb) {}

  getRepository(entityClass: unknown): FakeRepo<unknown> {
    if (entityClass === Member) return makeFakeRepoOn(this.db.members);
    if (entityClass === RoleAssignment) return makeFakeRepoOn(this.db.roleAssignments);
    if (entityClass === Task) return makeFakeRepoOn(this.db.tasks);
    if (entityClass === TaskAssignment) return makeFakeRepoOn(this.db.taskAssignments);
    if (entityClass === TaskStateLog) return makeFakeRepoOn(this.db.taskStateLogs);
    if (entityClass === HandoffPacket) return makeFakeRepoOn(this.db.handoffPackets);
    if (entityClass === HoldingTraceRecord) return makeFakeRepoOn(this.db.holdingTraceRecords);
    throw new Error("FakeHandoffManager.getRepository: 未支持的 entity");
  }

  async transaction<R>(cb: (manager: FakeHandoffManager) => Promise<R>): Promise<R> {
    const snapshot = this.db.snapshot();
    try {
      return await cb(this);
    } catch (err) {
      this.db.restore(snapshot);
      throw err;
    }
  }
}

/** 供 `@InjectRepository()` 注入点使用的 fake repo，附带 `.manager`（`createHandoff()` 用其开事务）。 */
export function makeFakeRepo<T extends { id: string }>(
  db: FakeHandoffDb,
  store: T[],
): FakeRepo<T> & { manager: FakeHandoffManager } {
  return {
    ...makeFakeRepoOn(store),
    manager: new FakeHandoffManager(db),
  };
}
