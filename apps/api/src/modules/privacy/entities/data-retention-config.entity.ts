// `DataRetentionConfig`（留存与清理配置，后台可配）实体 — 《数据模型》§14.2。
//
// PRD §4.14"具体留存期限以后台可配置为准"：`retentionDays` 初值来自
// `.env DATA_RETENTION_DAYS_TIMETABLE`（《架构》§7），但落库后以本表当前值
// 为准，`.env` 仅供首次 seed，不在运行期被代码重复读取覆盖（否则"后台可配置"
// 形同虚设）。首次 seed 落在后续接入 `app.module.ts` 的集成任务，本任务只
// 负责表结构与读写服务（`privacy.service.ts`），不做数据库 seed 脚本。
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 《数据模型》§14.2 `dataCategory` 枚举，逐字对齐 */
export type DataRetentionCategory =
  | "timetable"
  | "conversation_record"
  | "business_record_archive";

/** 《数据模型》§14.2 `cleanupAction` 枚举，逐字对齐 */
export type DataRetentionCleanupAction = "anonymize" | "archive_only";

@Entity("data_retention_configs")
export class DataRetentionConfig {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Index("idx_data_retention_configs_category", { unique: true })
  @Column({
    type: "enum",
    enum: ["timetable", "conversation_record", "business_record_archive"],
    enumName: "data_retention_category_enum",
  })
  dataCategory!: DataRetentionCategory;

  /**
   * `dataCategory='business_record_archive'` 时语义为"离队后转归档态的
   * 等待天数"而非删除天数（《数据模型》§14.2 备注列，逐字对齐）。
   */
  @Column({ type: "int" })
  retentionDays!: number;

  @Column({
    type: "enum",
    enum: ["anonymize", "archive_only"],
    enumName: "data_retention_cleanup_action_enum",
  })
  cleanupAction!: DataRetentionCleanupAction;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
