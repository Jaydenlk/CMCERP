// `org.spec.ts` 专用测试替身 — 不接入真实 Postgres，聚焦 `org.service.ts`
// 实际调用到的仓储方法面（`findOneBy`/`findOne`/`find`/`create`/`save`/
// `delete`），与 `../../auth/test-support/fake-db.ts`（服务 `auth.spec.ts`）、
// `../../privacy/test-support/fake-privacy-db.ts`（服务 `privacy.spec.ts`）
// 同一设计思路，但独立成一份——三者服务不同实体集合，共享会引入不必要的
// 跨模块测试耦合。
import { randomUUID } from "node:crypto";
import { FindOperator } from "typeorm";
import { Member } from "../entities/member.entity";
import { MemberSkill } from "../entities/member-skill.entity";
import { RoleAssignment } from "../entities/role-assignment.entity";
import { Task } from "../../task/entities/task.entity";
import { TaskAssignment } from "../../task/entities/task-assignment.entity";
import { BorrowRecord } from "../../equipment/entities/borrow-record.entity";

function matchesPartial<T extends object>(row: T, where: Partial<T>): boolean {
  return (Object.keys(where) as (keyof T)[]).every((key) => {
    const expected = where[key];
    if (expected instanceof FindOperator) {
      if (expected.type === "isNull") {
        return row[key] === null;
      }
      throw new Error(`FakeOrgDb: 未支持的 FindOperator 类型 ${expected.type}`);
    }
    return row[key] === expected;
  });
}

export class FakeOrgDb {
  members: Member[] = [];
  memberSkills: MemberSkill[] = [];
  roleAssignments: RoleAssignment[] = [];
  tasks: Task[] = [];
  taskAssignments: TaskAssignment[] = [];
  // G17（docs/14 §4 缺口台账）：`computeDepartureClearance()` 回填真实
  // `BorrowRecord` 查询所需的测试替身表。
  borrowRecords: BorrowRecord[] = [];
}

export class FakeMemberRepo {
  constructor(private readonly db: FakeOrgDb) {}

  async findOneBy(where: Partial<Member>): Promise<Member | null> {
    return this.db.members.find((m) => matchesPartial(m, where)) ?? null;
  }

  async find(opts: { where?: Partial<Member> } = {}): Promise<Member[]> {
    return this.db.members.filter((m) => matchesPartial(m, opts.where ?? {}));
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
}

export class FakeMemberSkillRepo {
  constructor(private readonly db: FakeOrgDb) {}

  async find(opts: { where?: Partial<MemberSkill> } = {}): Promise<MemberSkill[]> {
    return this.db.memberSkills.filter((s) => matchesPartial(s, opts.where ?? {}));
  }

  async findOne(opts: { where: Partial<MemberSkill> }): Promise<MemberSkill | null> {
    return this.db.memberSkills.find((s) => matchesPartial(s, opts.where)) ?? null;
  }

  create(data: Partial<MemberSkill>): MemberSkill {
    return {
      id: randomUUID(),
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    } as MemberSkill;
  }

  async save(skill: MemberSkill): Promise<MemberSkill> {
    const idx = this.db.memberSkills.findIndex((s) => s.id === skill.id);
    if (idx >= 0) {
      this.db.memberSkills[idx] = skill;
    } else {
      this.db.memberSkills.push(skill);
    }
    return skill;
  }

  async delete(criteria: Partial<MemberSkill>): Promise<{ affected: number }> {
    const before = this.db.memberSkills.length;
    this.db.memberSkills = this.db.memberSkills.filter(
      (s) => !matchesPartial(s, criteria),
    );
    return { affected: before - this.db.memberSkills.length };
  }
}

export class FakeRoleAssignmentRepo {
  constructor(private readonly db: FakeOrgDb) {}

  async find(opts: { where?: Partial<RoleAssignment> } = {}): Promise<RoleAssignment[]> {
    return this.db.roleAssignments.filter((r) => matchesPartial(r, opts.where ?? {}));
  }

  async findOneBy(where: Partial<RoleAssignment>): Promise<RoleAssignment | null> {
    return this.db.roleAssignments.find((r) => matchesPartial(r, where)) ?? null;
  }

  create(data: Partial<RoleAssignment>): RoleAssignment {
    return {
      id: randomUUID(),
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    } as RoleAssignment;
  }

  async save(assignment: RoleAssignment): Promise<RoleAssignment> {
    const idx = this.db.roleAssignments.findIndex((r) => r.id === assignment.id);
    if (idx >= 0) {
      this.db.roleAssignments[idx] = assignment;
    } else {
      this.db.roleAssignments.push(assignment);
    }
    return assignment;
  }
}

export class FakeTaskRepo {
  constructor(private readonly db: FakeOrgDb) {}

  async find(opts: { where?: Partial<Task> } = {}): Promise<Task[]> {
    return this.db.tasks.filter((t) => matchesPartial(t, opts.where ?? {}));
  }

  async findOneBy(where: Partial<Task>): Promise<Task | null> {
    return this.db.tasks.find((t) => matchesPartial(t, where)) ?? null;
  }
}

export class FakeTaskAssignmentRepo {
  constructor(private readonly db: FakeOrgDb) {}

  async find(opts: { where?: Partial<TaskAssignment> } = {}): Promise<TaskAssignment[]> {
    return this.db.taskAssignments.filter((a) => matchesPartial(a, opts.where ?? {}));
  }
}

/** G17（docs/14 §4 缺口台账）：`computeDepartureClearance()` 回填用测试替身。 */
export class FakeBorrowRecordRepo {
  constructor(private readonly db: FakeOrgDb) {}

  async find(opts: { where?: Partial<BorrowRecord> } = {}): Promise<BorrowRecord[]> {
    return this.db.borrowRecords.filter((b) => matchesPartial(b, opts.where ?? {}));
  }
}
