// `timetable.spec.ts` 专用测试替身 — 不接入真实 Postgres，聚焦
// `timetable.service.ts` 实际调用到的仓储方法面（`findOneBy`/`find`/
// `create`/`save`），与 `../../test-support/fake-org-db.ts`（服务
// `org.spec.ts`）同一设计思路，但独立成一份——两者服务不同实体集合，
// 复用会引入不必要的跨模块测试耦合（同 `fake-org-db.ts` 头部注释既有
// 约定）。
import { randomUUID } from "node:crypto";
import { FindOperator } from "typeorm";
import { Member } from "../../entities/member.entity";
import { RoleAssignment } from "../../entities/role-assignment.entity";
import { TimetableSlot } from "../entities/timetable-slot.entity";
import { TimetableSubmission } from "../entities/timetable-submission.entity";
// T19 回填：`TimetableService` 现真实注入 `ProjectMember` 仓储，测试替身
// 随之补充（见 `../project-leader-delegate.util.ts` 文件头注释）。
import { ProjectMember } from "../../../project/entities/project-member.entity";
// C-4（docs/17 §2 波C）补充：`TimetableService` 现注入真实 `FilesService`
// （`rawImageAttachment` fileId 存在性校验），`FilesService` 自身需要
// `UploadedFile`/`BorrowRecord` 仓储（后者供其下载权限判断分支使用，本
// harness 覆盖的 timetable 业务路径不触达该分支，空表即可满足 DI）。
import { UploadedFile } from "../../../files/entities/uploaded-file.entity";
import { BorrowRecord } from "../../../equipment/entities/borrow-record.entity";

function matchesPartial<T extends object>(row: T, where: Partial<T>): boolean {
  return (Object.keys(where) as (keyof T)[]).every((key) => {
    const expected = where[key];
    if (expected instanceof FindOperator) {
      if (expected.type === "isNull") {
        return row[key] === null;
      }
      throw new Error(`FakeTimetableDb: 未支持的 FindOperator 类型 ${expected.type}`);
    }
    return row[key] === expected;
  });
}

export class FakeTimetableDb {
  members: Member[] = [];
  roleAssignments: RoleAssignment[] = [];
  submissions: TimetableSubmission[] = [];
  slots: TimetableSlot[] = [];
  projectMembers: ProjectMember[] = [];
  // C-4 补充：`FilesService` 完整依赖面所需的表。
  uploadedFiles: UploadedFile[] = [];
  borrowRecords: BorrowRecord[] = [];
}

export class FakeMemberRepo {
  constructor(private readonly db: FakeTimetableDb) {}

  async findOneBy(where: Partial<Member>): Promise<Member | null> {
    return this.db.members.find((m) => matchesPartial(m, where)) ?? null;
  }

  async find(opts: { where?: Partial<Member> } = {}): Promise<Member[]> {
    return this.db.members.filter((m) => matchesPartial(m, opts.where ?? {}));
  }
}

export class FakeRoleAssignmentRepo {
  constructor(private readonly db: FakeTimetableDb) {}

  async find(opts: { where?: Partial<RoleAssignment> } = {}): Promise<RoleAssignment[]> {
    return this.db.roleAssignments.filter((r) => matchesPartial(r, opts.where ?? {}));
  }

  async findOneBy(where: Partial<RoleAssignment>): Promise<RoleAssignment | null> {
    return this.db.roleAssignments.find((r) => matchesPartial(r, where)) ?? null;
  }
}

export class FakeTimetableSubmissionRepo {
  constructor(private readonly db: FakeTimetableDb) {}

  async findOneBy(where: Partial<TimetableSubmission>): Promise<TimetableSubmission | null> {
    return this.db.submissions.find((s) => matchesPartial(s, where)) ?? null;
  }

  async find(opts: { where?: Partial<TimetableSubmission> } = {}): Promise<TimetableSubmission[]> {
    return this.db.submissions.filter((s) => matchesPartial(s, opts.where ?? {}));
  }

  create(data: Partial<TimetableSubmission>): TimetableSubmission {
    return {
      id: randomUUID(),
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    } as TimetableSubmission;
  }

  async save(submission: TimetableSubmission): Promise<TimetableSubmission> {
    const idx = this.db.submissions.findIndex((s) => s.id === submission.id);
    if (idx >= 0) {
      this.db.submissions[idx] = submission;
    } else {
      this.db.submissions.push(submission);
    }
    return submission;
  }
}

export class FakeTimetableSlotRepo {
  constructor(private readonly db: FakeTimetableDb) {}

  async findOneBy(where: Partial<TimetableSlot>): Promise<TimetableSlot | null> {
    return this.db.slots.find((s) => matchesPartial(s, where)) ?? null;
  }

  async find(opts: { where?: Partial<TimetableSlot> } = {}): Promise<TimetableSlot[]> {
    return this.db.slots.filter((s) => matchesPartial(s, opts.where ?? {}));
  }

  create(data: Partial<TimetableSlot>): TimetableSlot {
    return {
      id: randomUUID(),
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    } as TimetableSlot;
  }

  async save(slot: TimetableSlot): Promise<TimetableSlot> {
    const idx = this.db.slots.findIndex((s) => s.id === slot.id);
    if (idx >= 0) {
      this.db.slots[idx] = slot;
    } else {
      this.db.slots.push(slot);
    }
    return slot;
  }
}

/** T19 回填新增——供 `isMemberInProjectLeaderGroup()` 真实联表查询测试替身使用。 */
export class FakeProjectMemberRepo {
  constructor(private readonly db: FakeTimetableDb) {}

  async findOneBy(where: Partial<ProjectMember>): Promise<ProjectMember | null> {
    return this.db.projectMembers.find((m) => matchesPartial(m, where)) ?? null;
  }

  async find(opts: { where?: Partial<ProjectMember> } = {}): Promise<ProjectMember[]> {
    return this.db.projectMembers.filter((m) => matchesPartial(m, opts.where ?? {}));
  }
}

/** C-4 补充——供真实 `FilesService` 完整依赖面使用。 */
export class FakeUploadedFileRepo {
  constructor(private readonly db: FakeTimetableDb) {}

  async findOneBy(where: Partial<UploadedFile>): Promise<UploadedFile | null> {
    return this.db.uploadedFiles.find((f) => matchesPartial(f, where)) ?? null;
  }

  async find(opts: { where?: Partial<UploadedFile> } = {}): Promise<UploadedFile[]> {
    return this.db.uploadedFiles.filter((f) => matchesPartial(f, opts.where ?? {}));
  }

  create(data: Partial<UploadedFile>): UploadedFile {
    return { id: randomUUID(), createdAt: new Date(), ...data } as UploadedFile;
  }

  async save(file: UploadedFile): Promise<UploadedFile> {
    const idx = this.db.uploadedFiles.findIndex((f) => f.id === file.id);
    if (idx >= 0) {
      this.db.uploadedFiles[idx] = file;
    } else {
      this.db.uploadedFiles.push(file);
    }
    return file;
  }
}

/** C-4 补充——`FilesService` 下载权限判断分支依赖，本 harness 不触达该分支，空表即可。 */
export class FakeBorrowRecordRepo {
  constructor(private readonly db: FakeTimetableDb) {}

  async findOneBy(where: Partial<BorrowRecord>): Promise<BorrowRecord | null> {
    return this.db.borrowRecords.find((r) => matchesPartial(r, where)) ?? null;
  }

  async find(opts: { where?: Partial<BorrowRecord> } = {}): Promise<BorrowRecord[]> {
    return this.db.borrowRecords.filter((r) => matchesPartial(r, opts.where ?? {}));
  }
}
