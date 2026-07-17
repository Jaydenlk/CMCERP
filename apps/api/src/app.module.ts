// `AppModule` — 全仓唯一的应用装配入口（TASM 任务卡：本文件与 `main.ts` 是
// 全仓唯一有权改动本文件的任务范围）。
//
// 背景（TASM 任务侦察阶段核实）：`docs/00-总纲.md` T03/T04/T05 三行"转办→
// TASM"备注一致指出，`AuthModule`/`PrivacyModule`/`OrgModule` 均已完整落地
// 但被各自任务**刻意**排除在本文件之外，理由都是同一条——三者都需要真实
// `TypeOrmModule.forRoot()` 数据库连接，若无条件塞进本文件，`health/health.spec.ts`
// 那条"整个 `AppModule` 离线可装配、不需要真实 Postgres/Redis"的基线 e2e
// 测试在没有 docker-compose 的普通 `pnpm --filter api test` 场景下会连接
// 失败。
//
// 本任务的装配设计（把"是否接入"从人工判断改为运行时环境探测，方案见任务
// 交付报告"装配设计说明"一节）：
// 1. `DATABASE_URL` 与 `REDIS_URL`（《架构》§7 均登记为必填项）同时存在时，
//    判定为"持久化已配置"，完整装配 `TypeOrmModule.forRootAsync` 真实连接 +
//    `ScheduleModule.forRoot()`（供 `RetentionCleanupCron` 的 `@Cron` 生效）+
//    `AuthModule`/`PrivacyModule`/`OrgModule`。
// 2. 任一缺失时回退到最小装配（仅 `LlmModule`/`ImGatewayModule`/
//    `HealthController`，三者均无持久化依赖，与 TASM 接手前的既有基线逐字
//    一致）。
// 3. 判定逻辑是模块顶层的一次性求值（`@Module()` 装饰器参数在类声明时求值
//    一次，非每次请求动态判断），因此必须保证 `process.env.DATABASE_URL`/
//    `REDIS_URL` 在本文件被 `require`/`import` 之前已经就绪：生产/本地手工
//    启动经 `main.ts` 的第一个 side-effect import `./load-env` 从仓库根
//    `.env` 加载（早于本文件的 `import`，见 `main.ts` 头部注释）；
//    docker-compose 容器场景由 `env_file` 直接注入 `process.env`，同样早于
//    Node 进程加载本文件。
// 4. `health.spec.ts` 走 `Test.createTestingModule({ imports: [AppModule] })`
//    直接 `import`，不经过 `main.ts`/`load-env`，测试执行环境（本机开发者
//    shell、CI）默认不会设置 `DATABASE_URL`/`REDIS_URL` 这两个变量，因此
//    该基线测试装配到的仍是与 TASM 接手前完全相同的最小 `AppModule`，
//    断言不需要任何改写即可继续全绿。
// 5. 实体清单改用 `./entities.ts` 共享全量清单（而非
//    `TypeOrmModule.forRootAsync({ autoLoadEntities: true })` 依赖各模块
//    `forFeature()` 自行登记的隐式拼接）——原因见该文件头部注释：本任务
//    真实联调时曾用 `autoLoadEntities: true` 复现 "Entity metadata for
//    Task#taskType was not found" 启动期报错（`org.module.ts` 的
//    `forFeature` 登记了 `Task` 但未登记其 `taskType` 关系指向的
//    `TaskType`），改用显式全量清单后此类"关系链某一环遗漏登记"的问题不再
//    可能发生，详见任务交付报告"暴露并修复的装配缺陷清单"。
// 6. `RetentionConfigSeedService`（`modules/privacy/retention-config-seed.service.ts`）
//    随 `PrivacyModule` 的 `providers` 一并生效，应用启动时自动 ensure
//    `DataRetentionConfig(timetable)` 默认行（若尚不存在），不需要本文件
//    另行处理。
//
// Task4F-S6（系统级任务代理生产 composition，docs/18/docs/22 编号；
// RUNBOOK.md 历史上部分小节误标"S5"，以 docs/22 为准）：本文件顶部第一句
// "本文件与 main.ts 是全仓唯一有权改动本文件的任务范围"描述的是 TASM 任务
// 当时的专属边界，S6 由 leader 明确派工要求接线 `TaskSyncWorkerModule`（见
// DELIVERY-4F-S6.md），在此追加一条获得同等授权的改动。新增内容只有两处：
// 下方 `isTaskSyncWorkerEnabled` 判定 + `persistenceImports` 数组末尾条件
// 追加 `buildProductionTaskSyncWorkerModule(...)`，不改动本文件其余任何
// 既有装配逻辑。默认关闭（`TASK_SYNC_WORKER_ENABLED` 缺省/非 "true" 即关，
// 见 `config/external-integrations.ts` `resolveTaskSyncWorkerEnabled()`）
// ——这是系统第一次真的向飞书发起写请求的开关，必须用户在场手动开启，详见
// `RUNBOOK.md` 与 `DELIVERY-4F-S6.md`。
import { Module } from "@nestjs/common";
import { ScheduleModule } from "@nestjs/schedule";
import { TypeOrmModule } from "@nestjs/typeorm";
import { HealthController } from "./health/health.controller";
import { ALL_ENTITIES } from "./entities";
import { ImGatewayModule } from "./modules/im-gateway/im-gateway.module";
import { WechatModule } from "./modules/im-gateway/wechat/wechat.module";
import { LlmModule } from "./modules/llm/llm.module";
import { AuthModule } from "./modules/auth/auth.module";
import { PrivacyModule } from "./modules/privacy/privacy.module";
import { OrgModule } from "./modules/org/org.module";
import { TimetableModule } from "./modules/org/timetable/timetable.module";
import { TaskModule } from "./modules/task/task.module";
import { HandoffModule } from "./modules/handoff/handoff.module";
import { ProjectModule } from "./modules/project/project.module";
import { NotificationModule } from "./modules/notification/notification.module";
import { EquipmentModule } from "./modules/equipment/equipment.module";
import { ContributionModule } from "./modules/contribution/contribution.module";
import { KnowledgeModule } from "./modules/knowledge/knowledge.module";
import { DashboardModule } from "./modules/dashboard/dashboard.module";
import { ScheduleDomainModule } from "./modules/schedule/schedule.module";
import { RecruitmentModule } from "./modules/recruitment/recruitment.module";
import { BotModule } from "./modules/bot/bot.module";
import { DelegationModule } from "./modules/bot/delegation/delegation.module";
import { AnnouncementModule } from "./modules/announcement/announcement.module";
import { FilesModule } from "./modules/files/files.module";
import { LandingModule } from "./modules/landing/landing.module";
import { TaskSyncModule } from "./modules/task-sync/task-sync.module";
import { buildProductionTaskSyncWorkerModule } from "./modules/task-sync/task-sync-worker-production.composition";
import { PublicModule } from "./modules/public/public.module";
import {
  PG_POOL_CONNECTION_TIMEOUT_MS,
  PG_POOL_IDLE_TIMEOUT_MS,
  resolvePgPoolMax,
} from "./config/pg-pool";
import {
  resolveTaskSyncWorkerConfig,
  resolveTaskSyncWorkerEnabled,
} from "./config/external-integrations";

const isPersistenceConfigured =
  Boolean(process.env.DATABASE_URL) && Boolean(process.env.REDIS_URL);

// 审计 minor#1 修复：`isPersistenceConfigured` 为 false 时，此前零告警地
// 静默降级为最小装配。对齐《架构》§3.3 GLM_API_KEY 缺失场景的既定先例（"打印
// 明确警告日志，不得静默"），此处补一条中文警告。用 `console.warn` 而非 Nest
// `Logger`：本段是模块顶层求值（`@Module()` 装饰器参数在类声明时求值一次），
// 早于 `NestFactory.create`/`Test.createTestingModule` 触发的 DI 容器创建，
// 此时 Nest 的 Logger 上下文尚未装配。是否 fail-fast 不在本次修复范围内，
// 留给 T44 部署卡决策，此处仅提示、不阻断（`health.spec.ts` 等无 env 场景
// 测试会触发该 warn，但不应因此失败）。
if (!isPersistenceConfigured) {
  const missing = [
    !process.env.DATABASE_URL && "DATABASE_URL",
    !process.env.REDIS_URL && "REDIS_URL",
  ]
    .filter((name): name is string => Boolean(name))
    .join("、");
  console.warn(
    `[app.module] 持久化环境变量未配置（缺失：${missing}），AppModule 已回退为最小装配：` +
      "TypeOrmModule/ScheduleModule/AuthModule/PrivacyModule/OrgModule 均未加载" +
      "（Auth/Org/Privacy 三模块与定时清理 RetentionCleanupCron 均不可用）。" +
      "生产环境下此为配置错误：生产部署时必须配置 DATABASE_URL 与 REDIS_URL（见《架构》§7 必填项）。" +
      "是否 fail-fast 由 T44 部署卡决策，本文件当前仅做降级提示，不做启动阻断。",
  );
}

// S6（生产 composition）：默认 false（缺省/任何非 "true" 一律关闭，见
// `resolveTaskSyncWorkerEnabled()` 的拒绝式解析——非法值直接抛错拒绝启动，
// 不是静默当作 false）。一次性顶层求值，与上方 `isPersistenceConfigured`
// 同样的机制——`@Module()` 装饰器参数只在类声明时求值一次，之后不会重新
// 判断。`TaskSyncWorkerModule` 依赖 `TaskSyncModule`/`FeishuModule`/真实
// `DataSource`（见 `task-sync-worker-production.composition.ts`），三者都
// 只在 `isPersistenceConfigured` 为真时存在，所以本开关即使被设为 true，
// 也只在下方 `persistenceImports` 的持久化分支内生效；`isPersistenceConfigured`
// 为 false 时（回退最小装配）本开关的值不产生任何影响，见下方两条 warn
// 分支覆盖"开关开了但装不上"与"开关开了且真的装上了"两种情形。
const isTaskSyncWorkerEnabled = resolveTaskSyncWorkerEnabled();
if (isTaskSyncWorkerEnabled && !isPersistenceConfigured) {
  console.warn(
    "[app.module] TASK_SYNC_WORKER_ENABLED=true，但 DATABASE_URL/REDIS_URL 未同时配置，" +
      "TaskSyncWorkerModule 本次未装配，不会产生任何飞书外呼。" +
      "生产环境须同时配置持久化环境变量与本开关才能真正启用，见《架构》§7、RUNBOOK.md。",
  );
} else if (isTaskSyncWorkerEnabled) {
  console.warn(
    "[app.module] TASK_SYNC_WORKER_ENABLED=true：TaskSyncWorkerModule 已真实装配，" +
      "系统将开始向飞书发起真实写请求（S2 生产 executor task-sync-feishu.executor.ts 生效）。" +
      "确认这是预期的人工在场联调场景；如需关闭，将该环境变量设为 false 或移除后重启进程即可。",
  );
}

export const PERSISTENT_DOMAIN_MODULES = [
  AuthModule,
  PrivacyModule,
  OrgModule,
  TimetableModule,
  TaskModule,
  HandoffModule,
  ProjectModule,
  NotificationModule,
  EquipmentModule,
  ContributionModule,
  KnowledgeModule,
  DashboardModule,
  ScheduleDomainModule,
  RecruitmentModule,
  BotModule,
  DelegationModule,
  AnnouncementModule,
  FilesModule,
  LandingModule,
  TaskSyncModule,
  PublicModule,
  // W1（微信个人号 ClawBot 网关基建，docs/26 §W1）：需要真实 `MemberWechatBinding`/
  // `Member`/`RoleAssignment` Repository（`VisibilityGuard` 同款依赖），随
  // 持久化条件加载，同 OrgModule/BotModule/AnnouncementModule 等既有先例
  // （见 `wechat.module.ts` 头部注释"为什么不是 ImGatewayModule 的一部分"）。
  WechatModule,
] as const;

const persistenceImports = isPersistenceConfigured
  ? [
      TypeOrmModule.forRootAsync({
        useFactory: () => ({
          type: "postgres" as const,
          url: process.env.DATABASE_URL,
          entities: [...ALL_ENTITIES],
          synchronize: false, // 判据：schema 变更一律走 migration（《行为纪律》§7）
          logging: process.env.DATABASE_LOGGING === "true",
          // 波P③容器资源预算（docs/14 §4 波P A档）：显式连接池上限，依据与
          // 30%余量推导见 `config/pg-pool.ts` 头部注释；可用 `PG_POOL_MAX`
          // 环境变量覆盖。
          extra: {
            max: resolvePgPoolMax(),
            idleTimeoutMillis: PG_POOL_IDLE_TIMEOUT_MS,
            connectionTimeoutMillis: PG_POOL_CONNECTION_TIMEOUT_MS,
          },
        }),
      }),
      ScheduleModule.forRoot(),
      ...PERSISTENT_DOMAIN_MODULES,
      // T18（equipment 域）：leader 派工要求本卡自证真实 DI 装配（《任务卡》
      // T18 goal 第3条），与其余并行任务"留给 leader 合并阶段收口"的默认
      // 约定不同，在本 worktree 内提前接线。
      // T24（knowledge 域）：leader 派工要求本卡对 BullMQ 队列真实 DI 装配
      // 自证（《06》T24 goal 第3条），与 `EquipmentModule`（T18）同样提前
      // 接线，不留给 leader 合并阶段收口。
      // T25（dashboard 域，《数据模型》§1 只读聚合定位）：与 T18 equipment 卡
      // 同一理由——leader 派工要求本卡自证真实 DI 装配（《任务卡》T25 goal），
      // 提前接线而非留给合并阶段收口。本模块只读聚合 task/project/equipment/
      // contribution 四域仓储，不写业务数据（见 `dashboard.module.ts` 头部
      // 注释"依赖面"一节）。
      // T26（排班与日程域）：leader 派工要求本卡自证真实 DI 装配（《任务卡》
      // T26 goal 第3条），与 T18 同一提前接线约定。
      // T39（招新与邀请码域）：leader 派工要求本卡自证真实 DI 装配（《任务卡》
      // T39 goal），与 T18/T25/T26 同一提前接线约定。
      // T28（bot/orchestrator 核心框架，危险区）：leader 派工要求本卡自证
      // 真实 DI 装配（《任务卡》T28 goal"真实 boot 验 DI"），提前接线并
      // 在 `BotModule.onModuleInit()` 挂载 `FeishuAdapter.onEvent()`，
      // 实现端到端 loop（收→👀→GLM→回→撤👀）。同 T18/T25/T26/T39 先例，
      // 最终是否保留在 `AppModule` 由 leader 合并阶段决策。
      // T48a（delegation 数据地基：实体+状态机守卫+迁移+repository/service
      // 骨架）：worktree 纪律要求本卡自身不改 app.module.ts（见
      // `delegation.module.ts` 头部注释，避免与并行任务同改一份文件冲突），
      // 接线留给 leader 集成阶段处理，同 T18/T25/T26/T28/T39 先例——审计
      // （AUDIT-T48a.md §2.4）已独立验证过 DelegationModule 真实 DI 装配
      // 无 UnknownDependenciesException/EntityMetadataNotFoundError，此处
      // 正式接线为常驻装配（而非审计时的临时验证后撤销）。委托编排业务逻辑
      // （docs/09 §3.3/§3.4）与主动外呼能力属于 T48b 范围，本次接线仅使
      // T48a 已完工的地基（实体/状态机/repository/service）在真实 AppModule
      // 中可被后续 T48b 依赖注入使用。
      // ANN-1（公告域：Announcement/Revision/Publication/Recipient outbox，
      // docs/17 §4，危险区）：与 T18/T25/T26/T28/T39 同一提前接线约定——本卡
      // 派工要求真机验收（真 boot 后 401/403/201/BROADCAST 受众冻结），提前
      // 接线自证真实 DI 装配，不留给未来集成阶段收口。
      // C-4（本地磁盘上传域，docs/17 §2 波C）：leader 派工要求本卡自证真实
      // DI 装配，同 T18/T25/T26/T39/T48a 先例，提前接线而非留给合并阶段
      // 收口。
      // LAND-1（landing 内容域：LandingContent 单例指针+LandingRevision
      // 不可变，docs/17 §2 批次2）：与 ANN-1/C-4 同一提前接线约定——本卡
      // 派工要求真机验收（真 boot 后 401/403/200/publish 单一 published/
      // <script> body 400），提前接线自证真实 DI 装配。
      //
      // Task4F-S6（系统级任务代理生产 composition）：与上方各条不同，本条
      // *默认不生效*——`isTaskSyncWorkerEnabled` 默认 false，下面这个数组
      // 元素展开为空数组，`TaskSyncWorkerModule` 不出现在编译后的 imports
      // 里（不是"装了但不启动"，是压根不构造这个 DynamicModule，
      // `TaskSyncFeishuExecutor`/BullMQ Worker/Queue 全部不实例化，零外呼）。
      // 只有 `TASK_SYNC_WORKER_ENABLED=true` 时才会调用
      // `resolveTaskSyncWorkerConfig()` 解析真实 Redis/租约/重试配置并装配
      // 生产 executor，见 `task-sync-worker-production.composition.ts`。
      ...(isTaskSyncWorkerEnabled
        ? [buildProductionTaskSyncWorkerModule(resolveTaskSyncWorkerConfig())]
        : []),
    ]
  : [];

@Module({
  imports: [LlmModule, ImGatewayModule, ...persistenceImports],
  controllers: [HealthController],
})
export class AppModule {}
