// `files.spec.ts` 专用测试替身 — 不接入真实 Postgres，覆盖
// `files.service.ts` 实际调用到的仓储方法面（`find`/`findOneBy`/`create`/
// `save`），与 `../../equipment/test-support/fake-equipment-db.ts` 同一设计
// 思路（通用工厂函数复用）。
import { randomUUID } from "node:crypto";
import { FindOperator } from "typeorm";
import { Member } from "../../org/entities/member.entity";
import { RoleAssignment } from "../../org/entities/role-assignment.entity";
import { UploadedFile } from "../entities/uploaded-file.entity";
import { BorrowRecord } from "../../equipment/entities/borrow-record.entity";
import { TimetableSubmission } from "../../org/timetable/entities/timetable-submission.entity";

function matchesPartial<T extends object>(row: T, where: Partial<T>): boolean {
  return (Object.keys(where) as (keyof T)[]).every((key) => {
    const expected = where[key];
    if (expected instanceof FindOperator) {
      if (expected.type === "isNull") {
        return row[key] === null;
      }
      throw new Error(`FakeFilesDb: 未支持的 FindOperator 类型 ${expected.type}`);
    }
    return row[key] === expected;
  });
}

export class FakeFilesDb {
  members: Member[] = [];
  roleAssignments: RoleAssignment[] = [];
  uploadedFiles: UploadedFile[] = [];
  borrowRecords: BorrowRecord[] = [];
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
