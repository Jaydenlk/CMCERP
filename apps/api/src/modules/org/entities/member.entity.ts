// `Member`（成员）实体 — 《数据模型》§2.1。
//
// trap-8 提示（《任务卡》§0.3）：`department` 枚举值集合仅 `photo`/`video`，
// 与 `Project.department`（另含 `joint`，T19 落地）取值不同，两者禁止共享同一
// TS 类型定义；本文件导出的 `MemberDepartment` 仅供 `Member` 相关实体使用。
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  OneToMany,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";
import { MemberSkill } from "./member-skill.entity";
import { RoleAssignment } from "./role-assignment.entity";
import { ImAccountBinding } from "./im-account-binding.entity";
import { TimetableSlot } from "../timetable/entities/timetable-slot.entity";

/** 部门，仅两值（trap-8：不得混用 `Project.department` 的三值集合） */
export type MemberDepartment = "photo" | "video";

/**
 * 固定角色，《数据模型》§2.1 明确写死"指导老师/主席"为同级两枚举值，
 * 禁止在本枚举之外另行拆分或合并（任务卡红线第2条）。
 */
export type MemberBaseRole =
  | "instructor"
  | "chair"
  | "department_head"
  | "staff";

/** `Member.status` 状态机取值集合，见 §2.1.1，守卫方法见 `member-status.state-machine.ts` */
export type MemberStatus = "active" | "on_leave" | "dormant" | "departed";

export type MemberAuthProvider = "feishu_oauth" | "invite_code";

@Entity("members")
@Index("idx_members_department_status", ["department", "status"])
export class Member {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "varchar", length: 100 })
  name!: string;

  @Index("idx_members_student_id", { unique: true })
  @Column({ type: "varchar", length: 50, unique: true })
  studentId!: string;

  @Column({ type: "varchar", length: 50 })
  grade!: string;

  @Column({ type: "varchar", length: 100, nullable: true })
  major!: string | null;

  @Index("idx_members_phone", { unique: true })
  @Column({ type: "varchar", length: 20, unique: true })
  phone!: string;

  @Column({ type: "varchar", length: 150, nullable: true })
  email!: string | null;

  @Column({
    type: "enum",
    enum: ["photo", "video"],
    enumName: "member_department_enum",
  })
  department!: MemberDepartment;

  @Column({
    type: "enum",
    enum: ["instructor", "chair", "department_head", "staff"],
    enumName: "member_base_role_enum",
  })
  baseRole!: MemberBaseRole;

  @Index("idx_members_status")
  @Column({
    type: "enum",
    enum: ["active", "on_leave", "dormant", "departed"],
    enumName: "member_status_enum",
    default: "active",
  })
  status!: MemberStatus;

  @Column({
    type: "enum",
    enum: ["feishu_oauth", "invite_code"],
    enumName: "member_auth_provider_enum",
  })
  authProvider!: MemberAuthProvider;

  /**
   * `authProvider='invite_code'` 时必填，否则必为空（《数据模型》§2.1 约束列）；
   * 应用层校验见后续 auth 模块（T03），本任务只落字段与列级默认不选中查询。
   * `select: false` 作为纵深防御默认值，防止序列化时意外带出（呼应 T03 红线
   * "passwordHash 不得出现在任何响应体中"），需要校验密码的服务层显式
   * `.addSelect("member.passwordHash")` 取用。
   */
  @Column({ type: "varchar", length: 255, nullable: true, select: false })
  passwordHash!: string | null;

  /**
   * `phoneMaskedForList`（LOOKUP）— 《数据模型》§2.1 明确"计算列……不落库为
   * 独立字段，由查询层派生"，因此本实体不声明对应列，脱敏逻辑归属查询层
   * （T05 org REST 接口任务范围）。
   */

  @Column({ type: "timestamptz", nullable: true })
  departedAt!: Date | null;

  @Column({ type: "timestamptz", nullable: true })
  retentionArchivedAt!: Date | null;

  @OneToMany(() => MemberSkill, (skill) => skill.member)
  skills!: MemberSkill[];

  @OneToMany(() => RoleAssignment, (roleAssignment) => roleAssignment.member)
  roleAssignments!: RoleAssignment[];

  @OneToMany(() => ImAccountBinding, (binding) => binding.member)
  imAccountBindings!: ImAccountBinding[];

  /**
   * T02 审计转办（org 域归 T05 负责，见任务交付报告"转办必办"一节）：补充
   * `TimetableSlot` 反向导航属性，与既有 `skills`/`roleAssignments`/
   * `imAccountBindings` 三个反向属性风格一致（《数据模型》§2.1"关系"列
   * 明确列出"一对多 TimetableSlot（拥有者）"，此前实体代码遗漏这一条）。
   */
  @OneToMany(() => TimetableSlot, (slot) => slot.member)
  timetableSlots!: TimetableSlot[];

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
