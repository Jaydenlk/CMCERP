// TypeORM `DataSource` 配置 — migration CLI 唯一入口。
//
// 背景（T02 审计遗留转办，见 `docs/00-总纲.md` T02 行第④条）：T02 落地
// `create-org-timetable` 迁移时，仅在本地手工构造过一次性 `DataSource`
// 跑通 `up()`/`down()` 真实验证，但未把该配置固化进仓库，导致其后任何
// 人都无法复现 `migration:run`/`migration:revert`。本文件与
// `apps/api/package.json` 的 `migration:*` 脚本、`apps/api/scripts/migrate.js`
// 三者共同补齐该缺口（T03 转办必办项）。
//
// 连接串来源：`DATABASE_URL`（《架构》§7），由 `scripts/migrate.js` 在
// 调用本文件前通过 `process.loadEnvFile()` 从仓库根 `.env` 载入；生产/
// 容器环境由 docker-compose `env_file` 直接注入 `process.env`，两种来源
// 二选一，本文件不关心加载方式，只读最终的 `process.env.DATABASE_URL`。
//
// 实体清单：显式逐个 import（不用 glob），避免 `ts-node` 在 CLI 场景下对
// glob 动态 require 的兼容性风险（本仓库 `tsconfig.json` 使用
// `module: NodeNext`，glob-load 在该模式下并非所有 ts-node 版本都可靠）。
import "reflect-metadata";
import { DataSource } from "typeorm";
import { Member } from "./modules/org/entities/member.entity";
import { MemberSkill } from "./modules/org/entities/member-skill.entity";
import { RoleAssignment } from "./modules/org/entities/role-assignment.entity";
import { ImAccountBinding } from "./modules/org/entities/im-account-binding.entity";
import { TimetableSlot } from "./modules/org/timetable/entities/timetable-slot.entity";
import { TimetableSubmission } from "./modules/org/timetable/entities/timetable-submission.entity";
import { AvailabilityOverride } from "./modules/org/timetable/entities/availability-override.entity";
import { InviteCode } from "./modules/auth/entities/invite-code.entity";
import { InviteCodeUsageRecord } from "./modules/auth/entities/invite-code-usage-record.entity";
import { TaskType } from "./modules/task/entities/task-type.entity";
import { Task } from "./modules/task/entities/task.entity";
import { TaskAssignment } from "./modules/task/entities/task-assignment.entity";
import { TaskStateLog } from "./modules/task/entities/task-state-log.entity";
import { TaskChecklistItem } from "./modules/task/entities/task-checklist-item.entity";

const DEFAULT_DATABASE_URL =
  "postgresql://mediahub:mediahub@localhost:5432/mediahub";

/**
 * T05 迁移基础设施修复（本任务侦察时发现，非本任务范围但阻塞本任务所需的
 * 真实迁移验证，故一并修补，详见交付报告"关键决定"一节）：T11（task 域）
 * 落地 `AvailabilityOverride.sourceTask`（`@ManyToOne(() => Task, ...)`）
 * 关系并在其迁移文件 `1783020000000-create-task.ts` 头注释中明确提示"T03
 * 落地正式 data-source.ts 时需同样设置"，但截至本任务接手时本文件仍未补充
 * `task/` 模块五个实体——导致 `AppDataSource.initialize()`（`migration:run`/
 * `migration:generate` CLI 唯一入口）在任何全新数据库上都会因
 * `AvailabilityOverride#sourceTask` 的 `Task` 元数据缺失而报错
 * "Entity metadata for AvailabilityOverride#sourceTask was not found"，
 * 使 migration CLI 自 T11 合并后即处于不可用状态。本次补齐 `TaskType`/
 * `Task`/`TaskAssignment`/`TaskStateLog`/`TaskChecklistItem` 五个实体后，
 * 已在本地一次性 postgres:15 容器（`t05-verify-pg`）上重新验证
 * `migration:run` 可从空库正常跑通全部既有迁移。
 */
export const AppDataSource = new DataSource({
  type: "postgres",
  url: process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL,
  entities: [
    Member,
    MemberSkill,
    RoleAssignment,
    ImAccountBinding,
    TimetableSlot,
    TimetableSubmission,
    AvailabilityOverride,
    InviteCode,
    InviteCodeUsageRecord,
    TaskType,
    Task,
    TaskAssignment,
    TaskStateLog,
    TaskChecklistItem,
  ],
  migrations: [__dirname + "/migrations/*.{ts,js}"],
  migrationsTableName: "typeorm_migrations",
  synchronize: false, // 判据：全部 schema 变更必须走 migration，禁止依赖自动同步（《行为纪律》§7）
  logging: process.env.DATABASE_LOGGING === "true",
});
