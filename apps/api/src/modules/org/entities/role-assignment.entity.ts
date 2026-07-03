// `RoleAssignment`（角色任命记录）实体 — 《数据模型》§2.3。
//
// 红线（任务卡禁止触碰清单第2条，逐字）：本表只承载"叠加性/临时性"角色——
// 项目组长（临时）、器材管理员（功能性）、系统管理员（功能性）三种；
// 部长/主席/指导老师是 `Member.baseRole` 固定属性，禁止走本表。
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
import { Member } from "./member.entity";
import { Project } from "../../project/entities/project.entity";

export type RoleAssignmentType =
  | "project_leader"
  | "equipment_manager"
  | "system_admin";

@Entity("role_assignments")
@Index("idx_role_assignments_current", ["memberId", "roleType", "endedAt"])
export class RoleAssignment {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  memberId!: string;

  @ManyToOne(() => Member, (member) => member.roleAssignments, {
    onDelete: "CASCADE",
  })
  @JoinColumn({ name: "memberId" })
  member!: Member;

  @Column({
    type: "enum",
    enum: ["project_leader", "equipment_manager", "system_admin"],
    enumName: "role_assignment_type_enum",
  })
  roleType!: RoleAssignmentType;

  /**
   * `roleType='project_leader'` 时必填，其余为空。
   *
   * T19 回填（硬性回填义务之一，见交付报告"回填"一节）：`Project` 实体已
   * 落地，本次改动补齐 FK → `projects(id)`，`ON DELETE RESTRICT`——本条记录
   * 的"角色任命事实"本身就是围绕某个具体项目展开的（"谁在什么时间被任命为
   * 该项目的组长"），与 `assignedByMemberId`（操作人/溯源信息，可与事实本体
   * 分离，故 `SET NULL`）性质不同：`scopeProjectId` 是该记录不可分离的
   * 主体属性之一，`SET NULL` 会让"`roleType='project_leader'` 时必填"这一
   * 约束在数据库层被悄悄破坏成一条无主项目的悬空记录。选择 `RESTRICT`
   * （而非 `CASCADE` 抹掉任命历史）而非"清空后仍保留行"的原因：`Project`
   * 依业务规则通过 §6.1.1 `active→closed→archived` 状态机流转，不存在
   * "正常业务流程会物理删除项目行"的场景（与 `Member` 永不硬删除、
   * `Task.taskTypeId`/`createdByMemberId` 两个 `RESTRICT` 外键同一处理精神），
   * `RESTRICT` 只在"真的有人尝试物理删除一个仍有历史任命记录关联的项目"这
   * 一异常操作路径上生效，不影响正常的结项/归档流程（后者走 `status` 字段
   * 迁移，不触碰这条 FK）。
   */
  @Column({ type: "uuid", nullable: true })
  scopeProjectId!: string | null;

  @ManyToOne(() => Project, (project) => project.roleAssignments, {
    onDelete: "RESTRICT",
    nullable: true,
  })
  @JoinColumn({ name: "scopeProjectId" })
  scopeProject!: Project | null;

  /**
   * 部长可指定任意成员（含干事）担任器材管理员，PRD §3.2。
   *
   * T02 审计转办（org 域归 T05 负责，见任务交付报告"转办必办"一节）：补
   * FK → `members(id)`，`ON DELETE SET NULL`——操作人（指定人）离队不应
   * 连坐删除本条角色任命记录（该记录本身仍是当前生效的角色任命事实，与
   * "谁指定的"这条溯源信息可分离）。为支持 `SET NULL`，列本身必须允许为
   * 空，因此由原先的必填收紧改为可空；应用层"创建时必须传入操作人"的
   * 校验职责归 `org.service.ts`（数据库层放宽不代表业务层放宽）。
   */
  @Column({ type: "uuid", nullable: true })
  assignedByMemberId!: string | null;

  @ManyToOne(() => Member, { onDelete: "SET NULL", nullable: true })
  @JoinColumn({ name: "assignedByMemberId" })
  assignedByMember!: Member | null;

  @Column({ type: "timestamptz" })
  startedAt!: Date;

  /** 为空表示当前生效 */
  @Column({ type: "timestamptz", nullable: true })
  endedAt!: Date | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
