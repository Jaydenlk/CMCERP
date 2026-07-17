// `handoff.spec.ts` — 《任务卡》T16 step3/验证命令，覆盖《接口》§3.3 表格
// 全部 4 个端点的"正常/异常测试要点"（约6条，逐条见下方 `describe()` 标题
// 前缀 `[3.3-N]`），另加 STOP 点专项用例（持有轨迹连续性，不得出现空档期）。
//   [3.3-1] POST /tasks/:id/handoff
//   [3.3-2] GET /tasks/:id/handoff-packets
//   [3.3-3] POST /handoff-packets/:id/acknowledge
//   [3.3-4] GET /tasks/:id/holding-trace
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import RedisMock from "ioredis-mock";
import request from "supertest";

import { HandoffController } from "./handoff.controller";
import { HandoffService } from "./handoff.service";
import { HandoffPacket } from "./entities/handoff-packet.entity";
import { HoldingTraceRecord } from "./entities/holding-trace-record.entity";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { Task } from "../task/entities/task.entity";
import { TaskAssignment } from "../task/entities/task-assignment.entity";
import { TaskStateLog } from "../task/entities/task-state-log.entity";
import { FakeHandoffDb, makeFakeRepo } from "./test-support/fake-handoff-db";

import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { JwtStrategy } from "../auth/strategies/jwt.strategy";
import { TokenBlacklistService } from "../auth/token-blacklist.service";
import { JWT_SECRET_TOKEN, REDIS_CLIENT } from "../auth/auth.constants";

const TEST_JWT_SECRET = "handoff-spec-test-secret-not-for-production-33c";

interface TestHarness {
  app: INestApplication;
  db: FakeHandoffDb;
  jwtService: JwtService;
}

async function buildTestHarness(): Promise<TestHarness> {
  const db = new FakeHandoffDb();
  const redis = new RedisMock();

  const moduleRef = await Test.createTestingModule({
    imports: [
      PassportModule,
      JwtModule.register({ secret: TEST_JWT_SECRET, signOptions: { expiresIn: "1h" } }),
    ],
    controllers: [HandoffController],
    providers: [
      HandoffService,
      VisibilityGuard,
      JwtStrategy,
      TokenBlacklistService,
      { provide: JWT_SECRET_TOKEN, useValue: TEST_JWT_SECRET },
      { provide: REDIS_CLIENT, useValue: redis },
      { provide: getRepositoryToken(Member), useValue: makeFakeRepo(db, db.members) },
      {
        provide: getRepositoryToken(RoleAssignment),
        useValue: makeFakeRepo(db, db.roleAssignments),
      },
      { provide: getRepositoryToken(Task), useValue: makeFakeRepo(db, db.tasks) },
      {
        provide: getRepositoryToken(TaskAssignment),
        useValue: makeFakeRepo(db, db.taskAssignments),
      },
      {
        provide: getRepositoryToken(TaskStateLog),
        useValue: makeFakeRepo(db, db.taskStateLogs),
      },
      {
        provide: getRepositoryToken(HandoffPacket),
        useValue: makeFakeRepo(db, db.handoffPackets),
      },
      {
        provide: getRepositoryToken(HoldingTraceRecord),
        useValue: makeFakeRepo(db, db.holdingTraceRecords),
      },
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  await app.init();
  const jwtService = moduleRef.get(JwtService);
  return { app, db, jwtService };
}

async function issueToken(jwtService: JwtService, memberId: string): Promise<string> {
  return jwtService.signAsync({ sub: memberId }, { jwtid: randomUUID() });
}

function makeMember(overrides: Partial<Member> = {}): Member {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    name: "测试成员",
    studentId: `S-${id.slice(0, 8)}`,
    grade: "2024",
    major: null,
    phone: `138${id.replace(/-/g, "").slice(0, 8)}`,
    email: null,
    department: "video",
    baseRole: "staff",
    status: "active",
    authProvider: "invite_code",
    passwordHash: null,
    departedAt: null,
    retentionArchivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as Member;
}

function makeTask(overrides: Partial<Task> = {}): Task {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    taskNo: `TASK-${id.slice(0, 8)}`,
    title: "测试任务",
    description: null,
    taskTypeId: randomUUID(),
    projectId: null,
    shootStartAt: new Date("2026-07-06T10:00:00.000Z"),
    shootLocation: "测试地点",
    deliverableType: "视频",
    deliverableCount: null,
    deliverableFormat: null,
    deliverableDeadline: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    deliverableUsage: null,
    priority: "medium",
    requiredHeadcount: 1,
    requiredSkillTags: null,
    requiredEquipmentIds: null,
    requesterContact: null,
    originalVideoUrl: null,
    cloudDriveLink: null,
    sourceChannel: "web_manual",
    createdByMemberId: overrides.createdByMemberId ?? randomUUID(),
    status: "accepted_in_progress",
    progressStage: "shooting",
    reworkCount: 0,
    currentReworkSourceApprovalId: null,
    deadlineExtendedOnRework: false,
    requiresApprovalToPublish: false,
    retentionArchivedAt: null,
    createdAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000),
    updatedAt: new Date(),
    ...overrides,
  } as Task;
}

function makeTaskAssignment(overrides: Partial<TaskAssignment> = {}): TaskAssignment {
  return {
    id: randomUUID(),
    taskId: overrides.taskId ?? randomUUID(),
    method: "assign_confirm",
    assignedByMemberId: null,
    inviteeMemberId: null,
    claimedByMemberId: null,
    role: "both",
    recommendationReason: null,
    confirmStatus: "confirmed",
    declineReason: null,
    isReasonableDecline: null,
    confirmDeadline: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as TaskAssignment;
}

function makeTaskStateLog(overrides: Partial<TaskStateLog> = {}): TaskStateLog {
  return {
    id: randomUUID(),
    taskId: overrides.taskId ?? randomUUID(),
    fromStatus: "dispatched_pending_accept",
    toStatus: "accepted_in_progress",
    triggeredByMemberId: null,
    triggerSource: "manual_web",
    reason: null,
    createdAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
    updatedAt: new Date(),
    ...overrides,
  } as TaskStateLog;
}

function baseHandoffBody(toMemberId: string, overrides: Record<string, unknown> = {}) {
  return {
    toMemberId,
    progressSummary: "已完成初剪，等待客户反馈",
    materialLocationUrl: "https://drive.example.com/folder/abc",
    completedSummary: "已完成拍摄与初剪",
    remainingSummary: "还需精剪与调色",
    notesAndPitfalls: "客户对片头字体有特殊要求，注意核对",
    ...overrides,
  };
}

describe("handoff 模块（《接口》§3.3 全部 4 端点）", () => {
  let harness: TestHarness;

  afterEach(async () => {
    if (harness) {
      await harness.app.close();
    }
  });

  // =====================================================================
  // [3.3-1] POST /tasks/:id/handoff
  // =====================================================================
  describe("POST /tasks/:id/handoff", () => {
    it("[正常] 当前持有人发起交接：生成 HandoffPacket，且 HoldingTraceRecord 结束当前段、新开一段，两段首尾相接无空档", async () => {
      harness = await buildTestHarness();
      const holder = makeMember({ baseRole: "staff" });
      const target = makeMember({ baseRole: "staff" });
      const task = makeTask({ createdByMemberId: randomUUID() });
      const assignment = makeTaskAssignment({
        taskId: task.id,
        inviteeMemberId: holder.id,
        confirmStatus: "confirmed",
      });
      const acceptedLog = makeTaskStateLog({ taskId: task.id });
      harness.db.members.push(holder, target);
      harness.db.tasks.push(task);
      harness.db.taskAssignments.push(assignment);
      harness.db.taskStateLogs.push(acceptedLog);

      const token = await issueToken(harness.jwtService, holder.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/handoff`)
        .set("Authorization", `Bearer ${token}`)
        .send(baseHandoffBody(target.id))
        .expect(201);

      expect(res.body.handoffPacket.taskId).toBe(task.id);
      expect(res.body.handoffPacket.fromMemberId).toBe(holder.id);
      expect(res.body.handoffPacket.toMemberId).toBe(target.id);
      expect(res.body.handoffPacket.handoffStage).toBe(task.progressStage);
      expect(res.body.handoffPacket.pushedAt).toBeTruthy();
      expect(res.body.handoffPacket.acknowledgedAt).toBeNull();

      const segments = harness.db.holdingTraceRecords
        .filter((r) => r.taskId === task.id)
        .sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
      expect(segments).toHaveLength(2);
      // 首段（引导段）：归属发起人，起点取自 accepted_in_progress 日志时间
      expect(segments[0]!.holderMemberId).toBe(holder.id);
      expect(segments[0]!.startAt.getTime()).toBe(acceptedLog.createdAt.getTime());
      expect(segments[0]!.endAt).not.toBeNull();
      // 次段：归属接手人，无空档——新段 startAt 与旧段 endAt 完全相等
      expect(segments[1]!.holderMemberId).toBe(target.id);
      expect(segments[1]!.startAt.getTime()).toBe(segments[0]!.endAt!.getTime());
      expect(segments[1]!.endAt).toBeNull();
      expect(segments[1]!.relatedHandoffPacketId).toBe(res.body.handoffPacket.id);
    });

    it("[正常] 二次接力（B 再交给 C）：持有段时间线连续无空档，形成完整链条", async () => {
      harness = await buildTestHarness();
      const memberA = makeMember({ baseRole: "staff" });
      const memberB = makeMember({ baseRole: "staff" });
      const memberC = makeMember({ baseRole: "staff" });
      const task = makeTask({ createdByMemberId: randomUUID() });
      harness.db.members.push(memberA, memberB, memberC);
      harness.db.tasks.push(task);
      harness.db.taskAssignments.push(
        makeTaskAssignment({ taskId: task.id, inviteeMemberId: memberA.id, confirmStatus: "confirmed" }),
      );
      harness.db.taskStateLogs.push(makeTaskStateLog({ taskId: task.id }));

      const tokenA = await issueToken(harness.jwtService, memberA.id);
      await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/handoff`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send(baseHandoffBody(memberB.id))
        .expect(201);

      // 交接后 B 成为新的 confirmed 持有人，才能发起下一次交接（与
      // `getConfirmedHolderIds()` 判据一致，业务上应由派发流程另建一条
      // `TaskAssignment`，此处直接注入等效记录聚焦交接链本身的连续性）。
      harness.db.taskAssignments.push(
        makeTaskAssignment({ taskId: task.id, inviteeMemberId: memberB.id, confirmStatus: "confirmed" }),
      );

      const tokenB = await issueToken(harness.jwtService, memberB.id);
      await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/handoff`)
        .set("Authorization", `Bearer ${tokenB}`)
        .send(baseHandoffBody(memberC.id))
        .expect(201);

      const segments = harness.db.holdingTraceRecords
        .filter((r) => r.taskId === task.id)
        .sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
      expect(segments).toHaveLength(3);
      expect(segments.map((s) => s.holderMemberId)).toEqual([memberA.id, memberB.id, memberC.id]);
      // 逐段首尾相接：不存在"上一段 endAt < 下一段 startAt"的空档
      for (let i = 0; i < segments.length - 1; i += 1) {
        expect(segments[i]!.endAt).not.toBeNull();
        expect(segments[i]!.endAt!.getTime()).toBe(segments[i + 1]!.startAt.getTime());
      }
      expect(segments[2]!.endAt).toBeNull();
    });

    it("[异常] 非当前持有人发起交接 → FORBIDDEN_ROLE", async () => {
      harness = await buildTestHarness();
      const holder = makeMember({ baseRole: "staff" });
      const outsider = makeMember({ baseRole: "staff" });
      const target = makeMember({ baseRole: "staff" });
      const task = makeTask({ createdByMemberId: randomUUID() });
      harness.db.members.push(holder, outsider, target);
      harness.db.tasks.push(task);
      harness.db.taskAssignments.push(
        makeTaskAssignment({ taskId: task.id, inviteeMemberId: holder.id, confirmStatus: "confirmed" }),
      );

      const token = await issueToken(harness.jwtService, outsider.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/handoff`)
        .set("Authorization", `Bearer ${token}`)
        .send(baseHandoffBody(target.id));

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_ROLE");
      expect(res.body.error.message).toContain("不是你在跟进");
      // 未产生任何交接包/持有段，红线保持原样
      expect(harness.db.handoffPackets).toHaveLength(0);
      expect(harness.db.holdingTraceRecords).toHaveLength(0);
    });

    it("[异常] 目标接手人不存在/已离队 → VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const holder = makeMember({ baseRole: "staff" });
      const departedTarget = makeMember({ baseRole: "staff", status: "departed" });
      const task = makeTask({ createdByMemberId: randomUUID() });
      harness.db.members.push(holder, departedTarget);
      harness.db.tasks.push(task);
      harness.db.taskAssignments.push(
        makeTaskAssignment({ taskId: task.id, inviteeMemberId: holder.id, confirmStatus: "confirmed" }),
      );

      const token = await issueToken(harness.jwtService, holder.id);

      const resDeparted = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/handoff`)
        .set("Authorization", `Bearer ${token}`)
        .send(baseHandoffBody(departedTarget.id));
      expect(resDeparted.status).toBe(400);
      expect(resDeparted.body.error.code).toBe("VALIDATION_FAILED");
      expect(resDeparted.body.error.message).toContain("不在系统里了");

      const resMissing = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/handoff`)
        .set("Authorization", `Bearer ${token}`)
        .send(baseHandoffBody(randomUUID()));
      expect(resMissing.status).toBe(400);
      expect(resMissing.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[异常] 缺必填的当前进度/已完成/待办说明 → VALIDATION_FAILED（说人话文案）", async () => {
      harness = await buildTestHarness();
      const holder = makeMember({ baseRole: "staff" });
      const target = makeMember({ baseRole: "staff" });
      const task = makeTask({ createdByMemberId: randomUUID() });
      harness.db.members.push(holder, target);
      harness.db.tasks.push(task);
      harness.db.taskAssignments.push(
        makeTaskAssignment({ taskId: task.id, inviteeMemberId: holder.id, confirmStatus: "confirmed" }),
      );

      const token = await issueToken(harness.jwtService, holder.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/handoff`)
        .set("Authorization", `Bearer ${token}`)
        .send(
          baseHandoffBody(target.id, {
            progressSummary: undefined,
            completedSummary: undefined,
            remainingSummary: undefined,
          }),
        );

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
      expect(res.body.error.message).toContain("还没填");
    });
  });

  // =====================================================================
  // [3.3-2] GET /tasks/:id/handoff-packets
  // =====================================================================
  describe("GET /tasks/:id/handoff-packets", () => {
    it("[正常] 按任务查完整交接链（按时间正序）", async () => {
      harness = await buildTestHarness();
      const holder = makeMember({ baseRole: "staff" });
      const target = makeMember({ baseRole: "staff" });
      const task = makeTask({ createdByMemberId: randomUUID() });
      harness.db.members.push(holder, target);
      harness.db.tasks.push(task);
      harness.db.taskAssignments.push(
        makeTaskAssignment({ taskId: task.id, inviteeMemberId: holder.id, confirmStatus: "confirmed" }),
      );

      const token = await issueToken(harness.jwtService, holder.id);
      await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/handoff`)
        .set("Authorization", `Bearer ${token}`)
        .send(baseHandoffBody(target.id))
        .expect(201);

      const res = await request(harness.app.getHttpServer())
        .get(`/tasks/${task.id}/handoff-packets`)
        .set("Authorization", `Bearer ${token}`)
        .expect(200);

      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].toMemberId).toBe(target.id);
    });

    it("[异常] 与任务无关的干事查询 → FORBIDDEN_VISIBILITY", async () => {
      harness = await buildTestHarness();
      const holder = makeMember({ baseRole: "staff" });
      const target = makeMember({ baseRole: "staff" });
      const outsider = makeMember({ baseRole: "staff" });
      const task = makeTask({ createdByMemberId: randomUUID() });
      harness.db.members.push(holder, target, outsider);
      harness.db.tasks.push(task);
      harness.db.taskAssignments.push(
        makeTaskAssignment({ taskId: task.id, inviteeMemberId: holder.id, confirmStatus: "confirmed" }),
      );

      const holderToken = await issueToken(harness.jwtService, holder.id);
      await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/handoff`)
        .set("Authorization", `Bearer ${holderToken}`)
        .send(baseHandoffBody(target.id))
        .expect(201);

      const outsiderToken = await issueToken(harness.jwtService, outsider.id);
      const res = await request(harness.app.getHttpServer())
        .get(`/tasks/${task.id}/handoff-packets`)
        .set("Authorization", `Bearer ${outsiderToken}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_VISIBILITY");
    });
  });

  // =====================================================================
  // [3.3-3] POST /handoff-packets/:id/acknowledge
  // =====================================================================
  describe("POST /handoff-packets/:id/acknowledge", () => {
    it("[正常] 接手人本人确认收到后 acknowledgedAt 写入", async () => {
      harness = await buildTestHarness();
      const holder = makeMember({ baseRole: "staff" });
      const target = makeMember({ baseRole: "staff" });
      const task = makeTask({ createdByMemberId: randomUUID() });
      harness.db.members.push(holder, target);
      harness.db.tasks.push(task);
      harness.db.taskAssignments.push(
        makeTaskAssignment({ taskId: task.id, inviteeMemberId: holder.id, confirmStatus: "confirmed" }),
      );

      const holderToken = await issueToken(harness.jwtService, holder.id);
      const createRes = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/handoff`)
        .set("Authorization", `Bearer ${holderToken}`)
        .send(baseHandoffBody(target.id))
        .expect(201);
      const packetId = createRes.body.handoffPacket.id;

      const targetToken = await issueToken(harness.jwtService, target.id);
      const ackRes = await request(harness.app.getHttpServer())
        .post(`/handoff-packets/${packetId}/acknowledge`)
        .set("Authorization", `Bearer ${targetToken}`)
        .expect(201);

      expect(ackRes.body.handoffPacket.acknowledgedAt).toBeTruthy();
    });

    it("[异常] 非接手人确认 → 403 FORBIDDEN_ROLE", async () => {
      harness = await buildTestHarness();
      const holder = makeMember({ baseRole: "staff" });
      const target = makeMember({ baseRole: "staff" });
      const outsider = makeMember({ baseRole: "staff" });
      const task = makeTask({ createdByMemberId: randomUUID() });
      harness.db.members.push(holder, target, outsider);
      harness.db.tasks.push(task);
      harness.db.taskAssignments.push(
        makeTaskAssignment({ taskId: task.id, inviteeMemberId: holder.id, confirmStatus: "confirmed" }),
      );

      const holderToken = await issueToken(harness.jwtService, holder.id);
      const createRes = await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/handoff`)
        .set("Authorization", `Bearer ${holderToken}`)
        .send(baseHandoffBody(target.id))
        .expect(201);
      const packetId = createRes.body.handoffPacket.id;

      const outsiderToken = await issueToken(harness.jwtService, outsider.id);
      const res = await request(harness.app.getHttpServer())
        .post(`/handoff-packets/${packetId}/acknowledge`)
        .set("Authorization", `Bearer ${outsiderToken}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("FORBIDDEN_ROLE");
    });
  });

  // =====================================================================
  // [3.3-4] GET /tasks/:id/holding-trace
  // =====================================================================
  describe("GET /tasks/:id/holding-trace", () => {
    it("[正常] 返回完整持有轨迹时间线（部长可查看任意任务）", async () => {
      harness = await buildTestHarness();
      const holder = makeMember({ baseRole: "staff" });
      const target = makeMember({ baseRole: "staff" });
      const deptHead = makeMember({ baseRole: "department_head" });
      const task = makeTask({ createdByMemberId: randomUUID() });
      harness.db.members.push(holder, target, deptHead);
      harness.db.tasks.push(task);
      harness.db.taskAssignments.push(
        makeTaskAssignment({ taskId: task.id, inviteeMemberId: holder.id, confirmStatus: "confirmed" }),
      );
      harness.db.taskStateLogs.push(makeTaskStateLog({ taskId: task.id }));

      const holderToken = await issueToken(harness.jwtService, holder.id);
      await request(harness.app.getHttpServer())
        .post(`/tasks/${task.id}/handoff`)
        .set("Authorization", `Bearer ${holderToken}`)
        .send(baseHandoffBody(target.id))
        .expect(201);

      const dhToken = await issueToken(harness.jwtService, deptHead.id);
      const res = await request(harness.app.getHttpServer())
        .get(`/tasks/${task.id}/holding-trace`)
        .set("Authorization", `Bearer ${dhToken}`)
        .expect(200);

      expect(res.body.data).toHaveLength(2);
      expect(res.body.data[0].holderMemberId).toBe(holder.id);
      expect(res.body.data[1].holderMemberId).toBe(target.id);
      expect(res.body.data[1].endAt).toBeNull();
    });
  });

  // -------------------------------------------------------------------
  // C-INPUT（docs/17 波C 表格）：4 个端点的 `:id` 此前零校验，非 UUID 字符串
  // 会被 `handoff.service.ts` 内部查询原样拼进 SQL 触发 Postgres 22P02 500。
  // -------------------------------------------------------------------
  describe("C-INPUT：非 UUID 路径参数 → 400", () => {
    it("[POST /tasks/:id/handoff] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const staff = makeMember();
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post("/tasks/not-a-uuid/handoff")
        .set("Authorization", `Bearer ${token}`)
        .send({
          toMemberId: randomUUID(),
          materialLocationUrl: "https://example.com/material",
          completedSummary: "已完成部分",
          remainingSummary: "剩余部分",
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[GET /tasks/:id/handoff-packets] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const staff = makeMember();
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .get("/tasks/not-a-uuid/handoff-packets")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[POST /handoff-packets/:id/acknowledge] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const staff = makeMember();
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post("/handoff-packets/not-a-uuid/acknowledge")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[GET /tasks/:id/holding-trace] 非 UUID → 400 VALIDATION_FAILED", async () => {
      harness = await buildTestHarness();
      const staff = makeMember();
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .get("/tasks/not-a-uuid/holding-trace")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });
  });
});
