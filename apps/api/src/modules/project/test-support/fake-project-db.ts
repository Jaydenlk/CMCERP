// `project.spec.ts` 专用测试替身 — 不接入真实 Postgres，聚焦
// `project.service.ts` 实际调用到的仓储方法面（`findOneBy`/`find`/`create`/
// `save`），与 `../../org/timetable/test-support/fake-timetable-db.ts` 同一
// 设计思路，独立成一份（不同服务不同实体集合，复用会引入不必要的跨模块
// 测试耦合，同该文件头部注释既有约定）。
import { randomUUID } from "node:crypto";
import { FindOperator } from "typeorm";
import { Member } from "../../org/entities/member.entity";
import { RoleAssignment } from "../../org/entities/role-assignment.entity";
import { Task } from "../../task/entities/task.entity";
import { Project } from "../entities/project.entity";
import { ProjectMember } from "../entities/project-member.entity";

function matchesPartial<T extends object>(row: T, where: Partial<T>): boolean {
  return (Object.keys(where) as (keyof T)[]).every((key) => {
    const expected = where[key];
    if (expected instanceof FindOperator) {
      if (expected.type === "isNull") {
        return row[key] === null;
      }
      throw new Error(`FakeProjectDb: 未支持的 FindOperator 类型 ${expected.type}`);
    }
    return row[key] === expected;
  });
}

export class FakeProjectDb {
  members: Member[] = [];
  roleAssignments: RoleAssignment[] = [];
  projects: Project[] = [];
  projectMembers: ProjectMember[] = [];
  tasks: Task[] = [];
}

export class FakeMemberRepo {
  constructor(private readonly db: FakeProjectDb) {}

  async findOneBy(where: Partial<Member>): Promise<Member | null> {
    return this.db.members.find((m) => matchesPartial(m, where)) ?? null;
  }

  async find(opts: { where?: Partial<Member> } = {}): Promise<Member[]> {
    return this.db.members.filter((m) => matchesPartial(m, opts.where ?? {}));
  }
}

export class FakeRoleAssignmentRepo {
  constructor(private readonly db: FakeProjectDb) {}

  async find(opts: { where?: Partial<RoleAssignment> } = {}): Promise<RoleAssignment[]> {
    return this.db.roleAssignments.filter((r) => matchesPartial(r, opts.where ?? {}));
  }

  async findOneBy(where: Partial<RoleAssignment>): Promise<RoleAssignment | null> {
    return this.db.roleAssignments.find((r) => matchesPartial(r, where)) ?? null;
  }
}

export class FakeProjectRepo {
  constructor(private readonly db: FakeProjectDb) {}

  async findOneBy(where: Partial<Project>): Promise<Project | null> {
    return this.db.projects.find((p) => matchesPartial(p, where)) ?? null;
  }

  async find(opts: { where?: Partial<Project> } = {}): Promise<Project[]> {
    return this.db.projects.filter((p) => matchesPartial(p, opts.where ?? {}));
  }

  create(data: Partial<Project>): Project {
    return {
      id: randomUUID(),
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    } as Project;
  }

  async save(project: Project): Promise<Project> {
    const idx = this.db.projects.findIndex((p) => p.id === project.id);
    if (idx >= 0) {
      this.db.projects[idx] = project;
    } else {
      this.db.projects.push(project);
    }
    return project;
  }
}

export class FakeProjectMemberRepo {
  constructor(private readonly db: FakeProjectDb) {}

  async findOneBy(where: Partial<ProjectMember>): Promise<ProjectMember | null> {
    return this.db.projectMembers.find((m) => matchesPartial(m, where)) ?? null;
  }

  async find(opts: { where?: Partial<ProjectMember> } = {}): Promise<ProjectMember[]> {
    return this.db.projectMembers.filter((m) => matchesPartial(m, opts.where ?? {}));
  }

  create(data: Partial<ProjectMember>): ProjectMember {
    return {
      id: randomUUID(),
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    } as ProjectMember;
  }

  async save(member: ProjectMember): Promise<ProjectMember> {
    const idx = this.db.projectMembers.findIndex((m) => m.id === member.id);
    if (idx >= 0) {
      this.db.projectMembers[idx] = member;
    } else {
      this.db.projectMembers.push(member);
    }
    return member;
  }
}

export class FakeTaskRepo {
  constructor(private readonly db: FakeProjectDb) {}

  async findOneBy(where: Partial<Task>): Promise<Task | null> {
    return this.db.tasks.find((t) => matchesPartial(t, where)) ?? null;
  }

  async find(opts: { where?: Partial<Task> } = {}): Promise<Task[]> {
    return this.db.tasks.filter((t) => matchesPartial(t, opts.where ?? {}));
  }
}
