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
// 实体清单：TASM 任务起改为从 `./entities.ts` 引入共享全量清单，不再在本
// 文件单独维护（原因见该文件头部注释）——避免本文件与运行期
// `app.module.ts` 的 `TypeOrmModule` 各自维护一份实体清单产生分叉（此前已
// 发生过一次"漏登记 task/ 模块五个实体"的同类事故，见下方注释）。
import "reflect-metadata";
import { DataSource } from "typeorm";
import { ALL_ENTITIES } from "./entities";
import {
  PG_POOL_CONNECTION_TIMEOUT_MS,
  PG_POOL_IDLE_TIMEOUT_MS,
  resolvePgPoolMax,
} from "./config/pg-pool";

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
 *
 * TASM 追加（`privacy/` 两实体接线）：`ALL_ENTITIES`（`./entities.ts`）在
 * T05 的 14 个实体基础上追加 `AuditLog`/`DataRetentionConfig`，供本
 * `migration:generate` 场景与新增迁移
 * `apps/api/src/migrations/<TASM 迁移>.ts` 使用；两表建表 DDL 已在本地
 * docker-compose `postgres:15`（临时端口映射，见交付报告"真实启动证据链"）
 * 上真实验证 `up()`/`down()`。
 */
export const AppDataSource = new DataSource({
  type: "postgres",
  url: process.env.DATABASE_URL ?? DEFAULT_DATABASE_URL,
  entities: [...ALL_ENTITIES],
  migrations: [__dirname + "/migrations/*.{ts,js}"],
  migrationsTableName: "typeorm_migrations",
  synchronize: false, // 判据：全部 schema 变更必须走 migration，禁止依赖自动同步（《行为纪律》§7）
  logging: process.env.DATABASE_LOGGING === "true",
  // 波P③容器资源预算：迁移 CLI 是短生命周期一次性进程，池上限沿用与主
  // 应用相同的预算函数（见 `config/pg-pool.ts`），避免迁移工具与运行时
  // 应用各自维护一份不一致的池假设。
  extra: {
    max: resolvePgPoolMax(),
    idleTimeoutMillis: PG_POOL_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: PG_POOL_CONNECTION_TIMEOUT_MS,
  },
});
