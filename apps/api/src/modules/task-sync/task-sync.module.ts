import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { SyncConflict } from "./entities/sync-conflict.entity";
import { SyncOutbox } from "./entities/sync-outbox.entity";
import { SyncRun } from "./entities/sync-run.entity";
import { TaskSyncBinding } from "./entities/task-sync-binding.entity";

@Module({
  imports: [TypeOrmModule.forFeature([TaskSyncBinding, SyncOutbox, SyncRun, SyncConflict])],
  exports: [TypeOrmModule],
})
export class TaskSyncModule {}
