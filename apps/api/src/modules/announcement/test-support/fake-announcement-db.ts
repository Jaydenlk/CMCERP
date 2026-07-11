// `announcement.spec.ts` 专用测试替身 — 不接入真实 Postgres，覆盖
// `announcement.service.ts`/`VisibilityGuard` 实际调用到的仓储方法面
// （`find`/`findOne`/`findOneBy`/`findAndCount`/`create`/`save`/
// `manager.getRepository`/`manager.transaction`），与
// `../../handoff/test-support/fake-handoff-db.ts`（`FakeManager`+
// "事务快照回滚"能力）同一设计思路——`createPublication()` 需要
// `announcementRepo.manager.transaction()` 里再
// `manager.getRepository(Announcement/AnnouncementPublication/
// AnnouncementRecipient/Member)`，且 mutation 自证（掏 ACTIVE 过滤/掏权限）
// 需要真实的"抛错即回滚"语义，故沿用 handoff 先例的快照回滚 `FakeManager`，
// 比 `equipment`/`task` 单纯工厂函数更适合本模块。
import { randomUUID } from "node:crypto";
import { FindOperator } from "typeorm";
import { Member } from "../../org/entities/member.entity";
import { RoleAssignment } from "../../org/entities/role-assignment.entity";
import { Announcement } from "../entities/announcement.entity";
import { AnnouncementRevision } from "../entities/announcement-revision.entity";
import { AnnouncementPublication } from "../entities/announcement-publication.entity";
import { AnnouncementRecipient } from "../entities/announcement-recipient.entity";

function matchesPartial<T extends object>(row: T, where: Partial<T>): boolean {
  return (Object.keys(where) as (keyof T)[]).every((key) => {
    const expected = where[key];
    if (expected instanceof FindOperator) {
      if (expected.type === "isNull") {
        return row[key] === null;
      }
      if (expected.type === "in") {
        const values = expected.value as unknown[];
        return values.includes(row[key]);
      }
      throw new Error(`FakeAnnouncementDb: 未支持的 FindOperator 类型 ${expected.type}`);
    }
    return row[key] === expected;
  });
}

export class FakeAnnouncementDb {
  members: Member[] = [];
  roleAssignments: RoleAssignment[] = [];
  announcements: Announcement[] = [];
  announcementRevisions: AnnouncementRevision[] = [];
  announcementPublications: AnnouncementPublication[] = [];
  announcementRecipients: AnnouncementRecipient[] = [];

  snapshot() {
    return {
      members: this.members.map((m) => ({ ...m })),
      roleAssignments: this.roleAssignments.map((r) => ({ ...r })),
      announcements: this.announcements.map((a) => ({ ...a })),
      announcementRevisions: this.announcementRevisions.map((r) => ({ ...r })),
      announcementPublications: this.announcementPublications.map((p) => ({ ...p })),
      announcementRecipients: this.announcementRecipients.map((r) => ({ ...r })),
    };
  }

  restore(snapshot: ReturnType<FakeAnnouncementDb["snapshot"]>): void {
    this.members = snapshot.members;
    this.roleAssignments = snapshot.roleAssignments;
    this.announcements = snapshot.announcements;
    this.announcementRevisions = snapshot.announcementRevisions;
    this.announcementPublications = snapshot.announcementPublications;
    this.announcementRecipients = snapshot.announcementRecipients;
  }
}

export interface FakeRepo<T> {
  find(opts?: { where?: Partial<T> }): Promise<T[]>;
  findOne(opts: { where: Partial<T>; order?: Partial<Record<keyof T, "ASC" | "DESC">> }): Promise<T | null>;
  findOneBy(where: Partial<T>): Promise<T | null>;
  findAndCount(opts?: {
    where?: Partial<T>;
    order?: Partial<Record<keyof T, "ASC" | "DESC">>;
    skip?: number;
    take?: number;
  }): Promise<[T[], number]>;
  create(data: Partial<T>): T;
  save(entity: T): Promise<T>;
}

function sortRows<T extends object>(
  rows: T[],
  order?: Partial<Record<keyof T, "ASC" | "DESC">>,
): T[] {
  if (!order) return rows;
  const entries = Object.entries(order) as [keyof T, "ASC" | "DESC"][];
  if (entries.length === 0) return rows;
  const sorted = [...rows];
  sorted.sort((a, b) => {
    for (const [key, dir] of entries) {
      const av = a[key] as unknown;
      const bv = b[key] as unknown;
      let cmp = 0;
      if (av instanceof Date && bv instanceof Date) {
        cmp = av.getTime() - bv.getTime();
      } else if (typeof av === "number" && typeof bv === "number") {
        cmp = av - bv;
      } else {
        cmp = String(av).localeCompare(String(bv));
      }
      if (cmp !== 0) return dir === "DESC" ? -cmp : cmp;
    }
    return 0;
  });
  return sorted;
}

function makeFakeRepoOn<T extends { id: string }>(store: T[]): FakeRepo<T> {
  return {
    async find(opts = {}) {
      return store.filter((row) => matchesPartial(row, opts.where ?? ({} as Partial<T>)));
    },
    async findOne(opts) {
      const matched = store.filter((row) => matchesPartial(row, opts.where));
      const sorted = sortRows(matched, opts.order);
      return sorted[0] ?? null;
    },
    async findOneBy(where) {
      return store.find((row) => matchesPartial(row, where)) ?? null;
    },
    async findAndCount(opts = {}) {
      const matched = store.filter((row) => matchesPartial(row, opts.where ?? ({} as Partial<T>)));
      const sorted = sortRows(matched, opts.order);
      const skip = opts.skip ?? 0;
      const take = opts.take ?? sorted.length;
      return [sorted.slice(skip, skip + take), sorted.length];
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

export class FakeAnnouncementManager {
  constructor(private readonly db: FakeAnnouncementDb) {}

  getRepository(entityClass: unknown): FakeRepo<unknown> {
    if (entityClass === Member) return makeFakeRepoOn(this.db.members);
    if (entityClass === RoleAssignment) return makeFakeRepoOn(this.db.roleAssignments);
    if (entityClass === Announcement) return makeFakeRepoOn(this.db.announcements);
    if (entityClass === AnnouncementRevision) return makeFakeRepoOn(this.db.announcementRevisions);
    if (entityClass === AnnouncementPublication)
      return makeFakeRepoOn(this.db.announcementPublications);
    if (entityClass === AnnouncementRecipient)
      return makeFakeRepoOn(this.db.announcementRecipients);
    throw new Error("FakeAnnouncementManager.getRepository: 未支持的 entity");
  }

  async transaction<R>(cb: (manager: FakeAnnouncementManager) => Promise<R>): Promise<R> {
    const snapshot = this.db.snapshot();
    try {
      return await cb(this);
    } catch (err) {
      this.db.restore(snapshot);
      throw err;
    }
  }
}

/** 供 `@InjectRepository()` 注入点使用的 fake repo，附带 `.manager`（`createPublication()` 用其开事务）。 */
export function makeFakeRepo<T extends { id: string }>(
  db: FakeAnnouncementDb,
  store: T[],
): FakeRepo<T> & { manager: FakeAnnouncementManager } {
  return {
    ...makeFakeRepoOn(store),
    manager: new FakeAnnouncementManager(db),
  };
}
