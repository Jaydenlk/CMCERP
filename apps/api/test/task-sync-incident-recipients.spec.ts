import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DataSource } from "typeorm";
import { ALL_ENTITIES } from "../src/entities";
import { Member, type MemberBaseRole, type MemberStatus } from "../src/modules/org/entities/member.entity";
import { RoleAssignment } from "../src/modules/org/entities/role-assignment.entity";
import { Task } from "../src/modules/task/entities/task.entity";
import { TaskAssignment, type TaskAssignmentConfirmStatus } from "../src/modules/task/entities/task-assignment.entity";
import { TaskSyncBinding } from "../src/modules/task-sync/entities/task-sync-binding.entity";
import { TaskSyncIncidentRecipientsService } from "../src/modules/task-sync/task-sync-incident-recipients.service";

function databaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const raw = readFileSync(
    resolve(__dirname, "../../../../../mediahub/.env"),
    "utf8",
  );
  const line = raw
    .split(/\r?\n/u)
    .find((candidate) => candidate.trimStart().startsWith("DATABASE_URL="));
  if (!line) throw new Error("DATABASE_URL is required for the real PostgreSQL suite");
  return line.slice(line.indexOf("=") + 1).trim().replace(/^(['"])(.*)\1$/u, "$2");
}

function quoteDatabase(database: string): string {
  if (!/^task_sync_recipients_[0-9a-f]+$/u.test(database)) {
    throw new Error("Unsafe test database name");
  }
  return `"${database}"`;
}

function databaseUrlFor(baseUrl: string, database: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

describe("TaskSyncIncidentRecipientsService (real PostgreSQL)", () => {
  jest.setTimeout(60_000);

  let admin: DataSource;
  let dataSource: DataSource;
  let service: TaskSyncIncidentRecipientsService;
  let database: string;

  beforeAll(async () => {
    database = `task_sync_recipients_${randomUUID().replaceAll("-", "")}`;
    admin = new DataSource({
      type: "postgres",
      url: databaseUrl(),
      entities: [],
      synchronize: false,
      logging: false,
    });
    await admin.initialize();
    await admin.query(`CREATE DATABASE ${quoteDatabase(database)}`);

    dataSource = new DataSource({
      type: "postgres",
      url: databaseUrlFor(databaseUrl(), database),
      entities: [...ALL_ENTITIES],
      migrations: [resolve(__dirname, "../src/migrations/*.{ts,js}")],
      migrationsTableName: "typeorm_migrations",
      synchronize: false,
      logging: false,
    });
    await dataSource.initialize();
    await dataSource.runMigrations({ transaction: "each" });
    service = new TaskSyncIncidentRecipientsService(
      dataSource.getRepository(TaskSyncBinding),
      dataSource.getRepository(Task),
      dataSource.getRepository(TaskAssignment),
      dataSource.getRepository(Member),
      dataSource.getRepository(RoleAssignment),
    );
  });

  afterEach(async () => {
    if (!dataSource?.isInitialized) return;
    await dataSource.query(
      `TRUNCATE "role_assignments", "task_assignments", "task_sync_bindings", "tasks", "task_types", "members" CASCADE`,
    );
  });

  afterAll(async () => {
    if (dataSource?.isInitialized) await dataSource.destroy();
    if (admin?.isInitialized) {
      await admin.query(
        `SELECT pg_terminate_backend("pid")
         FROM "pg_stat_activity"
         WHERE "datname" = $1
           AND "pid" <> pg_backend_pid()`,
        [database],
      );
      await admin.query(`DROP DATABASE IF EXISTS ${quoteDatabase(database)}`);
      await admin.destroy();
    }
  });

  async function seedMember(
    status: MemberStatus = "active",
    baseRole: MemberBaseRole = "staff",
  ): Promise<string> {
    const id = randomUUID();
    const digits = id.replace(/\D/gu, "").padEnd(10, "0").slice(0, 10);
    await dataSource.query(
      `INSERT INTO "members" (
        "id", "name", "studentId", "grade", "phone", "department", "baseRole", "status", "authProvider"
      ) VALUES ($1, 'Recipient Member', $2, '2026', $3, 'photo', $4, $5, 'feishu_oauth')`,
      [id, `student-${id}`, `1${digits}`, baseRole, status],
    );
    return id;
  }

  async function seedTask(creatorId: string): Promise<{ readonly taskId: string; readonly bindingId: string }> {
    const taskTypeId = randomUUID();
    const taskId = randomUUID();
    const bindingId = randomUUID();
    await dataSource.query(
      `INSERT INTO "task_types" ("id", "code", "displayName", "deliveryReviewMode")
       VALUES ($1, $2, 'Recipient Test Type', 'department_head_only')`,
      [taskTypeId, `recipient-${taskTypeId}`],
    );
    await dataSource.query(
      `INSERT INTO "tasks" (
        "id", "taskNo", "title", "taskTypeId", "shootStartAt", "shootLocation",
        "deliverableType", "deliverableDeadline", "priority", "sourceChannel", "createdByMemberId"
      ) VALUES (
        $1, $2, 'Recipient Test Task', $3, clock_timestamp(), 'test location',
        'document', clock_timestamp() + interval '1 day', 'medium', 'web_manual', $4
      )`,
      [taskId, `TASK-${taskId}`, taskTypeId, creatorId],
    );
    await dataSource.query(
      `INSERT INTO "task_sync_bindings" ("id", "taskId") VALUES ($1, $2)`,
      [bindingId, taskId],
    );
    return { taskId, bindingId };
  }

  async function seedAssignment(
    taskId: string,
    confirmStatus: TaskAssignmentConfirmStatus,
    inviteeMemberId: string | null,
    claimedByMemberId: string | null,
  ): Promise<void> {
    await dataSource.query(
      `INSERT INTO "task_assignments" (
        "id", "taskId", "method", "inviteeMemberId", "claimedByMemberId", "role", "confirmStatus"
      ) VALUES ($1, $2, 'assign_confirm', $3, $4, 'photography', $5)`,
      [randomUUID(), taskId, inviteeMemberId, claimedByMemberId, confirmStatus],
    );
  }

  async function seedSystemAdmin(memberId: string, current: boolean): Promise<void> {
    await dataSource.query(
      `INSERT INTO "role_assignments" (
        "id", "memberId", "roleType", "startedAt", "endedAt"
      ) VALUES ($1, $2, 'system_admin', clock_timestamp() - interval '1 day',
        CASE WHEN $3 THEN NULL ELSE clock_timestamp() END)`,
      [randomUUID(), memberId, current],
    );
  }

  it("returns the sorted active union for a task incident", async () => {
    const creatorId = await seedMember();
    const confirmedInviteeId = await seedMember();
    const confirmedClaimantId = await seedMember();
    const editorId = await seedMember();
    const inactiveConfirmedId = await seedMember("dormant");
    const departedEditorId = await seedMember("departed");
    const awaitingId = await seedMember();
    const declinedId = await seedMember();
    const timedOutId = await seedMember();
    const { taskId, bindingId } = await seedTask(creatorId);

    await seedAssignment(taskId, "confirmed", confirmedInviteeId, confirmedClaimantId);
    await seedAssignment(taskId, "confirmed", inactiveConfirmedId, null);
    await seedAssignment(taskId, "awaiting_confirmation", awaitingId, null);
    await seedAssignment(taskId, "declined", declinedId, null);
    await seedAssignment(taskId, "timed_out_reassigned", timedOutId, null);

    const recipients = await service.resolve({
      kind: "task",
      bindingId,
      editorMemberIds: [editorId, creatorId, editorId, departedEditorId],
    });

    expect(recipients).toEqual(
      [creatorId, confirmedInviteeId, confirmedClaimantId, editorId].sort(),
    );
    expect(Object.isFrozen(recipients)).toBe(true);
  });

  it("fails closed when the binding does not exist", async () => {
    await expect(
      service.resolve({ kind: "task", bindingId: randomUUID(), editorMemberIds: [] }),
    ).rejects.toThrow("Task sync binding not found");
  });

  it("fails closed when a binding references a missing task", async () => {
    const creatorId = await seedMember();
    const { taskId, bindingId } = await seedTask(creatorId);
    const missingTaskId = randomUUID();
    await dataSource.query(
      `ALTER TABLE "task_sync_bindings" DROP CONSTRAINT "FK_task_sync_bindings_taskId"`,
    );
    try {
      await dataSource.query(
        `UPDATE "task_sync_bindings" SET "taskId" = $2 WHERE "id" = $1`,
        [bindingId, missingTaskId],
      );
      await expect(
        service.resolve({ kind: "task", bindingId, editorMemberIds: [] }),
      ).rejects.toThrow("Task for sync binding not found");
    } finally {
      await dataSource.query(
        `UPDATE "task_sync_bindings" SET "taskId" = $2 WHERE "id" = $1`,
        [bindingId, taskId],
      );
      await dataSource.query(
        `ALTER TABLE "task_sync_bindings"
         ADD CONSTRAINT "FK_task_sync_bindings_taskId"
         FOREIGN KEY ("taskId") REFERENCES "tasks"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
      );
    }
  });

  it("rejects invalid task-scope identifiers before querying recipients", async () => {
    await expect(
      service.resolve({ kind: "task", bindingId: "not-a-uuid", editorMemberIds: [] }),
    ).rejects.toThrow("Invalid bindingId");
    await expect(
      service.resolve({
        kind: "task",
        bindingId: randomUUID(),
        editorMemberIds: ["not-a-uuid"],
      }),
    ).rejects.toThrow("Invalid editorMemberId");
  });

  it("returns active chairs and active current system administrators exactly once", async () => {
    const chairId = await seedMember("active", "chair");
    const chairAndAdminId = await seedMember("active", "chair");
    const currentAdminId = await seedMember();
    const endedAdminId = await seedMember();
    const inactiveChairId = await seedMember("on_leave", "chair");
    const departedAdminId = await seedMember("departed");
    await seedSystemAdmin(chairAndAdminId, true);
    await seedSystemAdmin(currentAdminId, true);
    await seedSystemAdmin(endedAdminId, false);
    await seedSystemAdmin(departedAdminId, true);

    const recipients = await service.resolve({ kind: "system" });

    expect(recipients).toEqual([chairId, chairAndAdminId, currentAdminId].sort());
    expect(recipients).not.toContain(inactiveChairId);
    expect(Object.isFrozen(recipients)).toBe(true);
  });

  it("allows an empty system audience", async () => {
    await expect(service.resolve({ kind: "system" })).resolves.toEqual([]);
  });
});
