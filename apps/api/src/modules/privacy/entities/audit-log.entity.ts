// `AuditLog`（访问审计日志）实体 — 《数据模型》§14.1。
//
// 红线核对（《任务卡》T04 禁止触碰清单第3/4条）：本实体是"越权查询对话记录
// 必须同事务写审计"与"离队清理必须同事务写审计"两条红线的落地载体，写入
// 入口统一收敛到 `privacy.service.ts` 的 `recordAuditLog()`，禁止业务模块
// 绕过该方法直接 `repo.save()`（会跳过 §14.1"必填条件"校验，见该文件注释）。
//
// `actorMemberId`/`targetMemberId` 刻意不建 `@ManyToOne` 强 FK 关系（对齐
// `RoleAssignment.assignedByMemberId` 已有先例，见同目录
// `role-assignment.entity.ts`）：`retention-cleanup.cron.ts`（离队清理定时
// 任务）产生的审计记录没有自然意义上的"人类操作发起人"，需要写入一个
// 约定的系统占位 `actorMemberId`（见该文件 `SYSTEM_ACTOR_MEMBER_ID` 常量与
// 交付报告"关键决定"一节——PRD/《数据模型》均未定义"系统自动化动作"的
// actor 语义，本任务按此口径先行落地，待人工复核）。若声明强 FK 会导致该
// 占位值必须真实存在于 `members` 表才能通过约束，属于为凑表结构而伪造数据，
// 违反《方法论》"禁止伪造数据"，故保持裸 `uuid` 列。
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 《数据模型》§14.1 `actionType` 枚举，逐字对齐 */
export type AuditActionType =
  | "view_other_member_data"
  | "export_data"
  | "config_change"
  | "privilege_escalation_query";

@Entity("audit_logs")
@Index("idx_audit_logs_actor_created", ["actorMemberId", "createdAt"])
@Index("idx_audit_logs_target_created", ["targetMemberId", "createdAt"])
export class AuditLog {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  /** 操作/访问发起人；自动化清理任务写入约定占位值，见文件头注释 */
  @Column({ type: "uuid" })
  actorMemberId!: string;

  @Column({
    type: "enum",
    enum: [
      "view_other_member_data",
      "export_data",
      "config_change",
      "privilege_escalation_query",
    ],
    enumName: "audit_log_action_type_enum",
  })
  actionType!: AuditActionType;

  @Column({ type: "varchar", length: 100 })
  targetEntityType!: string;

  @Column({ type: "varchar", length: 100 })
  targetEntityId!: string;

  /**
   * `actionType='view_other_member_data'` 时必填（被查看的干事本人，用于
   * 纠纷排查场景审计，PRD §4.14）；应用层校验见 `privacy.service.ts
   * recordAuditLog()`，本实体层仅声明为可空以容纳其余三种 `actionType`。
   */
  @Column({ type: "uuid", nullable: true })
  targetMemberId!: string | null;

  /** `actionType='view_other_member_data'` 时必填，同上校验入口 */
  @Column({ type: "varchar", length: 255, nullable: true })
  justification!: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
