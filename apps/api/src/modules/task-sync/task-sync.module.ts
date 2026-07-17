import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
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
import { TaskSyncIncidentService } from "./task-sync-incident.service";
import { TaskSyncTerminalFailureSinkService } from "./task-sync-terminal-failure.sink";
import { TaskSyncRunFinalizerService } from "./task-sync-run-finalizer.service";
import { TaskSyncSuccessSinkService } from "./task-sync-success.sink";

@Module({
  imports: [
    TaskModule,
    NotificationModule,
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
  ],
})
export class TaskSyncModule {}
