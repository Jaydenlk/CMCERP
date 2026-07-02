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
   * `roleType='project_leader'` 时必填，其余为空。`Project` 实体属于 T19
   * 范围，尚未建立，本任务暂以裸 `uuid` 列落地，不声明 TypeORM 关系对象；
   * 待 T19 落地 `Project` 实体后由该任务补充 `@ManyToOne` 关系。
   */
  @Column({ type: "uuid", nullable: true })
  scopeProjectId!: string | null;

  /** 部长可指定任意成员（含干事）担任器材管理员，PRD §3.2；仅存操作人引用 */
  @Column({ type: "uuid" })
  assignedByMemberId!: string;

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
