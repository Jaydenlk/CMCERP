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

@Module({
  imports: [TypeOrmModule.forFeature([TaskSyncBinding, SyncOutbox, SyncRun, SyncConflict, SyncSnapshot, SyncBatch, SyncIncident, SyncConflictResolution])],
  exports: [TypeOrmModule],
})
export class TaskSyncModule {}
