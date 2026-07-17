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
import type { TestingModule } from "@nestjs/testing";
import { DataSource, In } from "typeorm";
import { getDataSourceToken } from "@nestjs/typeorm";
import { AppModule } from "../src/app.module";
import { createSafeTestingModule } from "../test-support/safe-testing-module";
import {
  TaskSyncTaskCommandPort,
  TaskSyncTaskCommandPortError,
} from "../src/modules/task-sync/task-sync-task-command.port";
import {
  TaskSyncTaskCommand,
  taskSyncTaskCommandActionType,
  taskSyncTaskCommandFingerprint,
} from "../src/modules/task-sync/task-sync-task-command";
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
    moduleRef = await createSafeTestingModule({ imports: [AppModule] }).compile();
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
    try {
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
        if (session?.id) {
          await dataSource.getRepository(BotActionLog).delete({ sessionId: session.id });
          await dataSource.getRepository(ConversationSession).delete({ id: session.id });
        }
        if (editor?.id) {
          await dataSource.getRepository(ImAccountBinding).delete({ memberId: editor.id });
        }
        if (taskType?.id) {
          await dataSource.getRepository(TaskType).delete({ id: taskType.id });
        }
        const memberIds = [editor?.id, invitee?.id].filter(
          (id): id is string => id !== undefined,
        );
        if (memberIds.length > 0) {
          await dataSource.getRepository(Member).delete(memberIds);
        }
      }
    } finally {
      await moduleRef?.close();
    }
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

  async function createConfirmation(command: TaskSyncTaskCommand): Promise<BotActionLog> {
    const repo = dataSource.getRepository(BotActionLog);
    const log = await repo.save(
      repo.create({
        sessionId: session.id,
        actionType: taskSyncTaskCommandActionType(command),
        riskLevel: "high",
        targetEntityType: "Task",
        targetEntityId: command.taskId,
        requiresConfirmation: true,
        confirmedAt: new Date(),
        status: "executed",
        rollbackAvailable: true,
        rollbackExecutedAt: null,
        confirmationPayloadFingerprint: taskSyncTaskCommandFingerprint(command),
        consumedAt: null,
      }),
    );
    actionLogIds.push(log.id);
    return log;
  }

  it("rolls back Task, TaskAssignment and TaskStateLog written by dispatch", async () => {
    const task = await createTask("pending_dispatch");
    const draftCommand: TaskSyncTaskCommand = {
      type: "dispatch",
      taskId: task.id,
      method: "direct_assign",
      inviteeMemberId: invitee.id,
      confirmationActionLogId: "pending",
    };
    const confirmation = await createConfirmation(draftCommand);

    await expect(
      dataSource.transaction(async (manager) => {
        const result = await port.execute(manager, OPEN_ID, {
          ...draftCommand,
          confirmationActionLogId: confirmation.id,
        });
        const persistedTask = await manager.getRepository(Task).findOneByOrFail({ id: task.id });
        expect(result).toEqual({
          taskId: task.id,
          status: "accepted_in_progress",
          updatedAt: persistedTask.updatedAt,
        });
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
    const draftCommand: TaskSyncTaskCommand = {
      type: "review",
      taskId: task.id,
      decision: "approved",
      reviewRound: "final_by_department_head",
      comment: "CMC ERP TEST 审核通过",
      confirmationActionLogId: "pending",
    };
    const confirmation = await createConfirmation(draftCommand);

    await expect(
      dataSource.transaction(async (manager) => {
        const result = await port.execute(manager, OPEN_ID, {
          ...draftCommand,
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
    const confirmation = await createConfirmation({
      type: "cancel",
      taskId: otherTask.id,
      reason: "测试拒绝跨任务复用确认记录",
      confirmationActionLogId: "pending",
    });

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

  it("binds a confirmation to exact parameters and consumes it once", async () => {
    const task = await createTask("pending_dispatch");
    const draftCommand: TaskSyncTaskCommand = {
      type: "cancel",
      taskId: task.id,
      reason: "原始确认原因",
      confirmationActionLogId: "pending",
    };
    const confirmation = await createConfirmation(draftCommand);

    await expect(
      dataSource.transaction((manager) =>
        port.execute(manager, OPEN_ID, {
          ...draftCommand,
          reason: "篡改后的原因",
          confirmationActionLogId: confirmation.id,
        }),
      ),
    ).rejects.toMatchObject<TaskSyncTaskCommandPortError>({ code: "confirmation_invalid" });

    const result = await dataSource.transaction((manager) =>
      port.execute(manager, OPEN_ID, {
        ...draftCommand,
        confirmationActionLogId: confirmation.id,
      }),
    );
    expect(result.status).toBe("cancelled");
    expect(
      (await dataSource.getRepository(BotActionLog).findOneByOrFail({ id: confirmation.id }))
        .consumedAt,
    ).toBeInstanceOf(Date);

    await expect(
      dataSource.transaction((manager) =>
        port.execute(manager, OPEN_ID, {
          ...draftCommand,
          confirmationActionLogId: confirmation.id,
        }),
      ),
    ).rejects.toMatchObject<TaskSyncTaskCommandPortError>({ code: "confirmation_invalid" });
  });

  it("rejects Bitable assignment responses for square-claim rows", async () => {
    const task = await createTask("dispatched_pending_accept");
    const assignmentRepo = dataSource.getRepository(TaskAssignment);
    const assignment = await assignmentRepo.save(
      assignmentRepo.create({
        taskId: task.id,
        method: "square_claim",
        assignedByMemberId: null,
        inviteeMemberId: null,
        claimedByMemberId: null,
        role: "both",
        recommendationReason: null,
        confirmStatus: "awaiting_confirmation",
        declineReason: null,
        isReasonableDecline: null,
        confirmDeadline: null,
      }),
    );

    await expect(
      dataSource.transaction((manager) =>
        port.execute(manager, OPEN_ID, {
          type: "respond_assignment",
          taskId: task.id,
          assignmentId: assignment.id,
          decision: "accept",
        }),
      ),
    ).rejects.toMatchObject<TaskSyncTaskCommandPortError>({ code: "assignment_actor_mismatch" });

    expect((await assignmentRepo.findOneByOrFail({ id: assignment.id })).claimedByMemberId).toBeNull();
    expect((await dataSource.getRepository(Task).findOneByOrFail({ id: task.id })).status).toBe(
      "dispatched_pending_accept",
    );
  });

  it("rolls back when the explicit review round disagrees with ERP role truth", async () => {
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
    const draftCommand: TaskSyncTaskCommand = {
      type: "review",
      taskId: task.id,
      decision: "approved",
      reviewRound: "initial_by_project_leader",
      confirmationActionLogId: "pending",
    };
    const confirmation = await createConfirmation(draftCommand);

    await expect(
      dataSource.transaction((manager) =>
        port.execute(manager, OPEN_ID, {
          ...draftCommand,
          confirmationActionLogId: confirmation.id,
        }),
      ),
    ).rejects.toMatchObject<TaskSyncTaskCommandPortError>({ code: "review_round_mismatch" });

    expect((await dataSource.getRepository(Task).findOneByOrFail({ id: task.id })).status).toBe(
      "pending_review",
    );
    expect(await dataSource.getRepository(ApprovalRecord).countBy({ subjectId: task.id })).toBe(0);
    expect(
      (await dataSource.getRepository(BotActionLog).findOneByOrFail({ id: confirmation.id }))
        .consumedAt,
    ).toBeNull();
  });
});
