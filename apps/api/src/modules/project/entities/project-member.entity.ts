// `ProjectMember`（项目成员关联）实体 — 《数据模型》§6.2。
//
// 判据核心（供 `../../org/timetable/project-leader-delegate.util.ts` T06 回填
// 消费，逐字见《数据模型》§2.3）："项目组长的'代填课表可见性例外'
// （PRD §3.3）仅在存在一条 `RoleAssignment(roleType='project_leader',
// scopeProjectId=X, endedAt IS NULL)` 且目标成员在
// `ProjectMember(projectId=X)` 当前有效名单内时成立"——"当前有效名单"即
// `leftAt IS NULL` 的记录集合，本实体 `leftAt` 字段是该判据的直接落点。
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";
import { Project } from "./project.entity";
import { Member } from "../../org/entities/member.entity";

@Entity("project_members")
@Index("idx_project_members_project_member_left", ["projectId", "memberId", "leftAt"])
@Index("idx_project_members_current_unique", ["projectId", "memberId"], {
  unique: true,
  where: '"leftAt" IS NULL',
})
export class ProjectMember {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  projectId!: string;

  /** 子表挂靠父项目——项目被删除时随之清空成员名册（与 `TaskAssignment.taskId` 等既有"子表随父表 CASCADE"先例一致）。 */
  @ManyToOne(() => Project, (project) => project.members, { onDelete: "CASCADE" })
  @JoinColumn({ name: "projectId" })
  project!: Project;

  @Column({ type: "uuid" })
  memberId!: string;

  /** `Member` 依业务规则永不硬删除，仅走 `status='departed'` 软状态机；CASCADE 为防孤儿行的防御性默认值，与 T02 既有 `memberId` 外键处理先例一致。 */
  @ManyToOne(() => Member, { onDelete: "CASCADE" })
  @JoinColumn({ name: "memberId" })
  member!: Member;

  @Column({ type: "timestamptz" })
  joinedAt!: Date;

  /**
   * 为空表示当前在组（PRD §3.3 判据依据字段）。写入本字段（`POST
   * /projects/:id/members` 后续 `DELETE /projects/:id/members/:memberId`）
   * 即视为"移出"，`isMemberInProjectLeaderGroup()` 联表查询以
   * `leftAt IS NULL` 作为"当前有效名单"筛选条件。
   */
  @Column({ type: "timestamptz", nullable: true })
  leftAt!: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
