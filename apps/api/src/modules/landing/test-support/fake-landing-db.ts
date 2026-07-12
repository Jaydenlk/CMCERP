// `landing.spec.ts` 专用测试替身 — 不接入真实 Postgres，覆盖
// `landing.service.ts` 实际调用到的仓储方法面（`find`/`findOneBy`/`create`/
// `save`），与 `../../announcement/test-support/fake-announcement-db.ts`
// 同一设计思路（本模块无跨表事务，不需要 `FakeManager` 快照回滚能力，比
// announcement 更简单，同 `../../files/test-support/fake-files-db.ts`
// 纯工厂函数风格）。
import { randomUUID } from "node:crypto";
import { FindOperator } from "typeorm";
import { Member } from "../../org/entities/member.entity";
import { RoleAssignment } from "../../org/entities/role-assignment.entity";
import { LandingContent } from "../entities/landing-content.entity";
import { LandingRevision } from "../entities/landing-revision.entity";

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
      throw new Error(`FakeLandingDb: 未支持的 FindOperator 类型 ${expected.type}`);
    }
    return row[key] === expected;
  });
}

export class FakeLandingDb {
  members: Member[] = [];
  roleAssignments: RoleAssignment[] = [];
  landingContents: LandingContent[] = [];
  landingRevisions: LandingRevision[] = [];
}

export interface FakeRepo<T> {
  find(opts?: { where?: Partial<T> }): Promise<T[]>;
  findOneBy(where: Partial<T>): Promise<T | null>;
  create(data: Partial<T>): T;
  save(entity: T): Promise<T>;
}

export function makeFakeRepo<T extends { id: string }>(store: T[]): FakeRepo<T> {
  return {
    async find(opts = {}) {
      return store.filter((row) => matchesPartial(row, opts.where ?? ({} as Partial<T>)));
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
