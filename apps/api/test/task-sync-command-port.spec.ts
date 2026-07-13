import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";

const FEISHU_LONG_CONNECTION_KEYS = new Set(["FEISHU_APP_ID", "FEISHU_APP_SECRET"]);
(function loadTestEnv(): void {
  const envPath = path.join(__dirname, "..", "..", "..", ".env");
  let raw: string;
  try {
    raw = fs.readFileSync(envPath, "utf8");
  } catch {
    return;
  }
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator === -1) continue;
    const key = trimmed.slice(0, separator).trim();
    if (FEISHU_LONG_CONNECTION_KEYS.has(key)) continue;
    if (!(key in process.env)) {
      process.env[key] = trimmed.slice(separator + 1).trim();
    }
  }
})();

import "reflect-metadata";
import { Test, TestingModule } from "@nestjs/testing";
import { DataSource, In } from "typeorm";
import { getDataSourceToken } from "@nestjs/typeorm";
import { AppModule } from "../src/app.module";
import {
  TaskSyncTaskCommandPort,
  TaskSyncTaskCommandPortError,
} from "../src/modules/task-sync/task-sync-task-command.port";
import { Member } from "../src/modules/org/entities/member.entity";
import { ImAccountBinding } from "../src/modules/org/entities/im-account-binding.entity";
import { TaskType } from "../src/modules/task/entities/task-type.entity";
import { Task } from "../src/modules/task/entities/task.entity";
import type { TaskStatus } from "../src/modules/task/entities/task.entity";
import { TaskAssignment } from "../src/modules/task/entities/task-assignment.entity";
import { TaskStateLog } from "../src/modules/task/entities/task-state-log.entity";
import { ApprovalRecord } from "../src/modules/approval/entities/approval-record.entity";
import { ConversationSession } from "../src/modules/bot/entities/conversation-session.entity";
import { BotActionLog } from "../src/modules/bot/entities/bot-action-log.entity";

const SUITE_ID = randomUUID().slice(0, 8);
const OPEN_ID = `ou_task_sync_${SUITE_ID}`;

class RollbackProbe extends Error {}

describe("TaskSyncTaskCommandPort (real PostgreSQL transaction)", () => {
  jest.setTimeout(60_000);

  let moduleRef: TestingModule;
  let dataSource: DataSource;
  let port: TaskSyncTaskCommandPort;
  let editor: Member;
  let invitee: Member;
  let taskType: TaskType;
  let session: ConversationSession;

  const taskIds: string[] = [];
  const actionLogIds: string[] = [];

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    await moduleRef.init();
    dataSource = moduleRef.get<DataSource>(getDataSourceToken());
    port = moduleRef.get(TaskSyncTaskCommandPort);

    const memberRepo = dataSource.getRepository(Member);
    editor = await memberRepo.save(
      memberRepo.create({
        name: "CMC ERP TEST 同步编辑人",
        studentId: `SYNC-EDITOR-${SUITE_ID}`,
        grade: "2024",
        major: null,
        phone: `139${SUITE_ID.replace(/[^0-9]/g, "").padEnd(8, "0").slice(0, 8)}`,
        email: null,
        department: "video",
        baseRole: "department_head",
        status: "active",
        authProvider: "invite_code",
        passwordHash: null,
        departedAt: null,
        retentionArchivedAt: null,
      }),
    );
    invitee = await memberRepo.save(
      memberRepo.create({
        name: "CMC ERP TEST 同步负责人",
        studentId: `SYNC-ASSIGNEE-${SUITE_ID}`,
        grade: "2024",
        major: null,
        phone: `138${SUITE_ID.replace(/[^0-9]/g, "").padEnd(8, "1").slice(0, 8)}`,
        email: null,
        department: "video",
        baseRole: "staff",
        status: "active",
        authProvider: "invite_code",
        passwordHash: null,
        departedAt: null,
        retentionArchivedAt: null,
      }),
    );

    const bindingRepo = dataSource.getRepository(ImAccountBinding);
    await bindingRepo.save(
      bindingRepo.create({
        memberId: editor.id,
        imChannel: "feishu",
        imUserId: OPEN_ID,
        isPrimary: true,
      }),
    );

    const taskTypeRepo = dataSource.getRepository(TaskType);
    taskType = await taskTypeRepo.save(
      taskTypeRepo.create({
        code: `task_sync_test_${SUITE_ID}`,
        displayName: "CMC ERP TEST 同步任务",
        requiresOriginalVideoUrl: false,
        deliveryReviewMode: "department_head_only",
        extraFieldSchema: null,
      }),
    );

    const sessionRepo = dataSource.getRepository(ConversationSession);
    session = await sessionRepo.save(
      sessionRepo.create({
        memberId: editor.id,
        imChannel: "feishu",
        intentCategory: "task_lifecycle",
        roundCount: 1,
        resolvedAt: new Date(),
        escalatedToWebForm: false,
      }),
    );
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      if (actionLogIds.length > 0) {
        await dataSource.getRepository(BotActionLog).delete(actionLogIds);
      }
      if (taskIds.length > 0) {
        await dataSource.getRepository(ApprovalRecord).delete({ subjectId: In(taskIds) });
        await dataSource.getRepository(TaskStateLog).delete({ taskId: In(taskIds) });
        await dataSource.getRepository(TaskAssignment).delete({ taskId: In(taskIds) });
        await dataSource.getRepository(Task).delete(taskIds);
      }
      await dataSource.getRepository(BotActionLog).delete({ sessionId: session.id });
      await dataSource.getRepository(ConversationSession).delete({ id: session.id });
      await dataSource.getRepository(ImAccountBinding).delete({ memberId: editor.id });
      await dataSource.getRepository(TaskType).delete({ id: taskType.id });
      await dataSource.getRepository(Member).delete([editor.id, invitee.id]);
    }
    await moduleRef?.close();
  });

  async function createTask(status: TaskStatus): Promise<Task> {
    const repo = dataSource.getRepository(Task);
    const task = await repo.save(
      repo.create({
        taskNo: `SYNC-${SUITE_ID}-${randomUUID().slice(0, 6)}`,
        title: "CMC ERP TEST 事务同步任务",
        description: null,
        taskTypeId: taskType.id,
        projectId: null,
        shootStartAt: new Date(Date.now() + 3_600_000),
        shootLocation: "测试场地",
        deliverableType: "video",
        deliverableCount: 1,
        deliverableFormat: "mp4",
        deliverableDeadline: new Date(Date.now() + 86_400_000),
        deliverableUsage: null,
        priority: "medium",
        requiredHeadcount: 1,
        requiredSkillTags: null,
        requiredEquipmentIds: null,
        requesterContact: null,
        originalVideoUrl: null,
        cloudDriveLink: null,
        sourceChannel: "feishu_form",
        createdByMemberId: editor.id,
        status,
        progressStage: "pre_communication",
        reworkCount: 0,
        currentReworkSourceApprovalId: null,
        deadlineExtendedOnRework: false,
        requiresApprovalToPublish: false,
        retentionArchivedAt: null,
      }),
    );
    taskIds.push(task.id);
    return task;
  }

  async function createConfirmation(taskId: string, actionType: string): Promise<BotActionLog> {
    const repo = dataSource.getRepository(BotActionLog);
    const log = await repo.save(
      repo.create({
        sessionId: session.id,
        actionType,
        riskLevel: "high",
        targetEntityType: "Task",
        targetEntityId: taskId,
        requiresConfirmation: true,
        confirmedAt: new Date(),
        status: "executed",
        rollbackAvailable: true,
        rollbackExecutedAt: null,
      }),
    );
    actionLogIds.push(log.id);
    return log;
  }

  it("rolls back Task, TaskAssignment and TaskStateLog written by dispatch", async () => {
    const task = await createTask("pending_dispatch");
    const confirmation = await createConfirmation(task.id, "task_sync_dispatch");

    await expect(
      dataSource.transaction(async (manager) => {
        const result = await port.execute(manager, OPEN_ID, {
          type: "dispatch",
          taskId: task.id,
          method: "direct_assign",
          inviteeMemberId: invitee.id,
          confirmationActionLogId: confirmation.id,
        });
        expect(result.status).toBe("accepted_in_progress");
        expect(await manager.getRepository(TaskAssignment).countBy({ taskId: task.id })).toBe(1);
        expect(await manager.getRepository(TaskStateLog).countBy({ taskId: task.id })).toBe(2);
        throw new RollbackProbe();
      }),
    ).rejects.toBeInstanceOf(RollbackProbe);

    expect((await dataSource.getRepository(Task).findOneByOrFail({ id: task.id })).status).toBe(
      "pending_dispatch",
    );
    expect(await dataSource.getRepository(TaskAssignment).countBy({ taskId: task.id })).toBe(0);
    expect(await dataSource.getRepository(TaskStateLog).countBy({ taskId: task.id })).toBe(0);
  });

  it("rolls back ApprovalRecord together with the reviewed Task", async () => {
    const task = await createTask("pending_review");
    const logRepo = dataSource.getRepository(TaskStateLog);
    await logRepo.save(
      logRepo.create({
        taskId: task.id,
        fromStatus: "accepted_in_progress",
        toStatus: "pending_review",
        triggeredByMemberId: editor.id,
        triggerSource: "manual_web",
        reason: null,
      }),
    );
    const confirmation = await createConfirmation(task.id, "task_sync_review");

    await expect(
      dataSource.transaction(async (manager) => {
        const result = await port.execute(manager, OPEN_ID, {
          type: "review",
          taskId: task.id,
          decision: "approved",
          comment: "CMC ERP TEST 审核通过",
          confirmationActionLogId: confirmation.id,
        });
        expect(result.status).toBe("completed");
        expect(
          await manager.getRepository(ApprovalRecord).countBy({ subjectId: task.id }),
        ).toBe(1);
        throw new RollbackProbe();
      }),
    ).rejects.toBeInstanceOf(RollbackProbe);

    expect((await dataSource.getRepository(Task).findOneByOrFail({ id: task.id })).status).toBe(
      "pending_review",
    );
    expect(await dataSource.getRepository(ApprovalRecord).countBy({ subjectId: task.id })).toBe(0);
    expect(await dataSource.getRepository(TaskStateLog).countBy({ taskId: task.id })).toBe(1);
  });

  it("rejects confirmation evidence belonging to another Task without writing", async () => {
    const target = await createTask("pending_dispatch");
    const otherTask = await createTask("pending_dispatch");
    const confirmation = await createConfirmation(otherTask.id, "task_sync_cancel");

    await expect(
      dataSource.transaction((manager) =>
        port.execute(manager, OPEN_ID, {
          type: "cancel",
          taskId: target.id,
          reason: "测试拒绝跨任务复用确认记录",
          confirmationActionLogId: confirmation.id,
        }),
      ),
    ).rejects.toMatchObject<TaskSyncTaskCommandPortError>({ code: "confirmation_invalid" });

    expect((await dataSource.getRepository(Task).findOneByOrFail({ id: target.id })).status).toBe(
      "pending_dispatch",
    );
    expect(await dataSource.getRepository(TaskStateLog).countBy({ taskId: target.id })).toBe(0);
  });

  it("rejects an unbound Feishu editor before executing even a low-risk field update", async () => {
    const task = await createTask("pending_dispatch");

    await expect(
      dataSource.transaction((manager) =>
        port.execute(manager, `ou_unbound_${SUITE_ID}`, {
          type: "update_fields",
          taskId: task.id,
          patch: { priority: "high" },
        }),
      ),
    ).rejects.toMatchObject<TaskSyncTaskCommandPortError>({ code: "editor_not_bound" });

    expect((await dataSource.getRepository(Task).findOneByOrFail({ id: task.id })).priority).toBe(
      "medium",
    );
  });
});
