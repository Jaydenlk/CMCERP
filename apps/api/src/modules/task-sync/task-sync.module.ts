import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { SyncConflict } from "./entities/sync-conflict.entity";
import { SyncOutbox } from "./entities/sync-outbox.entity";
import { SyncRun } from "./entities/sync-run.entity";
import { TaskSyncBinding } from "./entities/task-sync-binding.entity";
import { SyncSnapshot } from "./entities/sync-snapshot.entity";
import { SyncBatch } from "./entities/sync-batch.entity";
import { SyncIncident } from "./entities/sync-incident.entity";
import { SyncConflictResolution } from "./entities/sync-conflict-resolution.entity";
import { TaskModule } from "../task/task.module";
import { ImAccountBinding } from "../org/entities/im-account-binding.entity";
import { Member } from "../org/entities/member.entity";
import { BotActionLog } from "../bot/entities/bot-action-log.entity";
import { ConversationSession } from "../bot/entities/conversation-session.entity";
import { TaskAssignment } from "../task/entities/task-assignment.entity";
import { Task } from "../task/entities/task.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { TaskSyncTaskCommandPort } from "./task-sync-task-command.port";
import { TaskSyncOutboxStore } from "./task-sync-outbox.store";
import { TaskSyncIncidentRecipientsService } from "./task-sync-incident-recipients.service";
import { NotificationModule } from "../notification/notification.module";
import { FeishuModule, FeishuClientProvider } from "../integrations/feishu/feishu.module";
import { TaskSyncIncidentService } from "./task-sync-incident.service";
import { TaskSyncTerminalFailureSinkService } from "./task-sync-terminal-failure.sink";
import { TaskSyncRunFinalizerService } from "./task-sync-run-finalizer.service";
import { TaskSyncSuccessSinkService } from "./task-sync-success.sink";
import {
  TaskSyncObservationService,
  TASK_SYNC_BITABLE_FIELD_MAPPING,
  type TaskSyncBitableFieldMapping,
} from "./task-sync-observation.service";
import {
  TaskSyncService,
  TASK_SYNC_OUTBOX_ENQUEUE_PORT,
  type TaskSyncOutboxEnqueuePort,
} from "./task-sync.service";
import { TaskSyncPendingOutboxEnqueueAdapter } from "./task-sync-outbox-enqueue.adapter";
import { TaskSyncReconciliationBatchService } from "./task-sync-reconciliation-batch.service";
import { TaskSyncReconciliationCron } from "./task-sync-reconciliation.cron";

/**
 * `TASK_SYNC_BITABLE_FIELD_MAPPING` 生产取值——飞书"任务"智能表格物理列名。
 *
 * 诚实登记（非隐瞒）：docs/18 §5.2 已锁定同步范围为负责人/截止时间/
 * 优先级/任务状态四个可编辑字段（标题作为只读镜像字段供人肉在表格里识别
 * 行），但**没有**逐字给出这些字段在真实飞书多维表格里的物理列标题文本；
 * `EXT-VERIFY-feishu.md` §6（2026-07-13 实测记录）明确记载当时真实租户的
 * 这张表"现有 1 张表、1 个主文本字段"——即所需的五列在真实表格里当时尚未
 * 创建。docs/22"建成作战地图"把"真实 tenant probe"明确划给 4F-S7（本文件
 * 所属 S5 之后的阶段），S1-S4 全部证据边界也都是"本地真实 wire 不等于真实
 * 租户联调"（docs/18 §5.3 末句）。
 *
 * 因此下方五个值是**依据 docs/18 §5.2 锁定字段列表取其中文名的占位/默认
 * 值**，不是已核实的真实列名（做法与同文件 `PRIORITY_LABELS`/
 * `STATUS_LABELS` 把飞书单元格中文标签写成硬编码常量一致——docs/18 §5.2
 * 同样锁定了这些值本身，只是列名与单元格标签是两回事）；
 * `requireTaskSyncBitableFieldMapping()` 只校验形状（非空、去空格后不
 * 重复），不校验与真实租户表的一致性。一旦 S7 真实租户探针发现列名不同，
 * 只需要改这一处常量，不影响本卡其余任何代码路径。在此之前，若 03:00
 * cron 真的遇到 `task_sync_bindings.status='active'` 的记录（当前生产库
 * 应为 0 行——全仓 grep 确认没有任何生产代码路径创建过这张表的行，见交付
 * 报告"范围与已知缺口"一节），`TaskSyncObservationService.observe()` 会在
 * 读取真实 Bitable 记录字段时按既有 `requiredText()`/
 * `decodeTaskSyncBitablePriority()` 校验直接抛错——这是本卡"失败要响亮
 * 不要静默"的既定行为，单个 binding 的失败会被
 * `TaskSyncReconciliationBatchService` 逐条捕获计入 `failedCount`，不会
 * 打断整批夜间对账。
 */
const TASK_SYNC_PRODUCTION_BITABLE_FIELD_MAPPING: TaskSyncBitableFieldMapping =
  Object.freeze({
    title: "标题",
    deliverableDeadline: "截止时间",
    priority: "优先级",
    status: "任务状态",
    assigneeMemberId: "负责人",
  });

@Module({
  imports: [
    TaskModule,
    NotificationModule,
    FeishuModule,
    TypeOrmModule.forFeature([
      TaskSyncBinding,
      SyncOutbox,
      SyncRun,
      SyncConflict,
      SyncSnapshot,
      SyncBatch,
      SyncIncident,
      SyncConflictResolution,
      ImAccountBinding,
      Member,
      BotActionLog,
      ConversationSession,
      TaskAssignment,
      Task,
      RoleAssignment,
    ]),
  ],
  providers: [
    TaskSyncTaskCommandPort,
    TaskSyncOutboxStore,
    TaskSyncIncidentRecipientsService,
    TaskSyncIncidentService,
    TaskSyncTerminalFailureSinkService,
    TaskSyncRunFinalizerService,
    TaskSyncSuccessSinkService,
    {
      provide: TASK_SYNC_BITABLE_FIELD_MAPPING,
      useValue: TASK_SYNC_PRODUCTION_BITABLE_FIELD_MAPPING,
    },
    {
      // S6 范围之前的临时实现，见 `task-sync-outbox-enqueue.adapter.ts`
      // 头部注释：不建立 Redis/BullMQ 连接，`sync_outbox` 行照常真实持久化。
      provide: TASK_SYNC_OUTBOX_ENQUEUE_PORT,
      useClass: TaskSyncPendingOutboxEnqueueAdapter,
    },
    {
      // `TaskSyncObservationService` 构造函数第 2/3 参数是接口类型
      // （`FeishuClientSource`）与裸对象类型（`TaskSyncBitableFieldMapping`），
      // 均无 `@Inject()` 装饰、Nest 的隐式反射式 DI 无法为它们推出注入
      // token，因此必须用显式 factory provider（而非直接把类本身塞进
      // `providers` 数组指望 Nest 用 `useClass` 隐式装配）。
      provide: TaskSyncObservationService,
      useFactory: (
        dataSource: DataSource,
        feishuClients: FeishuClientProvider,
        mapping: TaskSyncBitableFieldMapping,
      ): TaskSyncObservationService =>
        new TaskSyncObservationService(dataSource, feishuClients, mapping),
      inject: [DataSource, FeishuClientProvider, TASK_SYNC_BITABLE_FIELD_MAPPING],
    },
    {
      // 同上：`TaskSyncService` 构造函数第 4/5 参数（`TaskSyncOutboxEnqueuePort`
      // 接口、`TaskSyncBitableFieldMapping` 裸对象）同样没有可供 Nest 隐式
      // 反射推断的注入 token。
      provide: TaskSyncService,
      useFactory: (
        dataSource: DataSource,
        observations: TaskSyncObservationService,
        taskCommands: TaskSyncTaskCommandPort,
        enqueuePort: TaskSyncOutboxEnqueuePort,
        mapping: TaskSyncBitableFieldMapping,
      ): TaskSyncService =>
        new TaskSyncService(
          dataSource,
          observations,
          taskCommands,
          enqueuePort,
          mapping,
        ),
      inject: [
        DataSource,
        TaskSyncObservationService,
        TaskSyncTaskCommandPort,
        TASK_SYNC_OUTBOX_ENQUEUE_PORT,
        TASK_SYNC_BITABLE_FIELD_MAPPING,
      ],
    },
    TaskSyncReconciliationBatchService,
    TaskSyncReconciliationCron,
  ],
  exports: [
    TypeOrmModule,
    TaskSyncTaskCommandPort,
    TaskSyncOutboxStore,
    TaskSyncIncidentRecipientsService,
    TaskSyncIncidentService,
    TaskSyncTerminalFailureSinkService,
    TaskSyncRunFinalizerService,
    TaskSyncSuccessSinkService,
    TaskSyncObservationService,
    TaskSyncService,
    TaskSyncReconciliationBatchService,
  ],
})
export class TaskSyncModule {}
