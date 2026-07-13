// `approval.spec.ts` — 《任务卡》T13 step5，覆盖 `ApprovalRecord` 状态机与
// `ApprovalService`/`ApprovalController` 全部登记场景，N≥8：
//   1. 立项审批（严格部长）：部长通过成功；指导老师/主席代审被拒绝（trap-4）
//   2. 立项审批：部长驳回（rejected）
//   3. 交付单审：公差任务单审通过
//   4. 创意视频双审：两项都通过 → 双审齐全
//   5. 创意视频双审：只过一项 → 未齐全（不得误判完成）
//   6. 指导老师不可用时主席代审
//   7. 返工触发（rework_required 仅交付审核可用）
//   8. 48 小时超时升级（`ApprovalEscalationEvent` + 真实 `EscalationRecord`
//      落库，fin6 对接 T34 `EscalationService.checkAndEscalate()`）
//   9. `GET /approvals`：按 subjectType+subjectId 查询审批历史（HTTP 层）
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import RedisMock from "ioredis-mock";
import request from "supertest";

import { ApprovalController } from "./approval.controller";
import { ApprovalService, ApprovalStrictApproverViolationError } from "./approval.service";
import {
  ApprovalChairDeputyFlagIllegalError,
  ApprovalCommentRequiredError,
  ApprovalIllegalDecisionError,
} from "./approval-state-machine";
import { ApprovalRecord } from "./entities/approval-record.entity";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { FakeApprovalDb, makeFakeRepo } from "./test-support/fake-approval-db";

import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { JwtStrategy } from "../auth/strategies/jwt.strategy";
import { TokenBlacklistService } from "../auth/token-blacklist.service";
import { JWT_SECRET_TOKEN, REDIS_CLIENT } from "../auth/auth.constants";

// fin6 对接：`ApprovalService` 现注入真实 `EscalationService`（48 小时超时
// 升级落库/发通知），本 harness 需装配其完整依赖面（同
// `../notification/notification.spec.ts` 既有 harness 手法）。
import { ImAccountBinding } from "../org/entities/im-account-binding.entity";
import { Task } from "../task/entities/task.entity";
import { TaskType } from "../task/entities/task-type.entity";
import { NotificationRule } from "../notification/entities/notification-rule.entity";
import { NotificationRecord } from "../notification/entities/notification-record.entity";
import { EscalationRecord } from "../notification/entities/escalation-record.entity";
import { EscalationService } from "../notification/escalation/escalation.service";
import { NotificationService } from "../notification/notification.service";
import { RulesEngineService } from "../notification/rules-engine/rules-engine.service";
import { QuietHoursService } from "../notification/quiet-hours/quiet-hours.service";
import { DailyDigestBufferService } from "../notification/quiet-hours/daily-digest-buffer.service";
import { IM_CHANNEL_REGISTRY } from "../notification/channels/im-channel.registry";
import { notificationDeliveryTestProviders } from "../notification/test-support/notification-delivery-test.providers";

const TEST_JWT_SECRET = "approval-spec-test-secret-not-for-production-use-32c";

interface TestHarness {
  app: INestApplication;
  db: FakeApprovalDb;
  approvalService: ApprovalService;
  escalationService: EscalationService;
  jwtService: JwtService;
}

async function buildTestHarness(): Promise<TestHarness> {
  const db = new FakeApprovalDb();
  const redis = new RedisMock();

  const moduleRef = await Test.createTestingModule({
    imports: [
      PassportModule,
      JwtModule.register({ secret: TEST_JWT_SECRET, signOptions: { expiresIn: "1h" } }),
    ],
    controllers: [ApprovalController],
    providers: [
      ApprovalService,
      // fin6 对接：`ApprovalService` 构造函数现注入真实 `EscalationService`
      // （48 小时超时升级落库/发通知），装配其完整依赖面，非 mock。
      EscalationService,
      NotificationService,
      RulesEngineService,
      QuietHoursService,
      DailyDigestBufferService,
      VisibilityGuard,
      JwtStrategy,
      TokenBlacklistService,
      { provide: JWT_SECRET_TOKEN, useValue: TEST_JWT_SECRET },
      { provide: REDIS_CLIENT, useValue: redis },
      { provide: IM_CHANNEL_REGISTRY, useValue: { feishu: undefined } },
      ...notificationDeliveryTestProviders(),
      { provide: getRepositoryToken(Member), useValue: makeFakeRepo(db.members) },
      { provide: getRepositoryToken(RoleAssignment), useValue: makeFakeRepo(db.roleAssignments) },
      { provide: getRepositoryToken(ApprovalRecord), useValue: makeFakeRepo(db.approvalRecords) },
      { provide: getRepositoryToken(ImAccountBinding), useValue: makeFakeRepo(db.imAccountBindings) },
      { provide: getRepositoryToken(Task), useValue: makeFakeRepo(db.tasks) },
      { provide: getRepositoryToken(TaskType), useValue: makeFakeRepo(db.taskTypes) },
      {
        provide: getRepositoryToken(NotificationRule),
        useValue: makeFakeRepo(db.notificationRules),
      },
      {
        provide: getRepositoryToken(NotificationRecord),
        useValue: makeFakeRepo(db.notificationRecords),
      },
      {
        provide: getRepositoryToken(EscalationRecord),
        useValue: makeFakeRepo(db.escalationRecords),
      },
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  await app.init();
  const jwtService = moduleRef.get(JwtService);
  const approvalService = moduleRef.get(ApprovalService);
  const escalationService = moduleRef.get(EscalationService);
  return { app, db, approvalService, escalationService, jwtService };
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

describe("approval 模块（《数据模型》§13 审批域）", () => {
  let harness: TestHarness;

  afterEach(async () => {
    if (harness) {
      await harness.app.close();
    }
  });

  it("[正常+异常] 立项审批严格限定部长本人：部长审批通过成功；指导老师/主席代审被拒绝（trap-4）", async () => {
    harness = await buildTestHarness();
    const taskId = randomUUID();
    const deptHead = randomUUID();

    const approved = await harness.approvalService.create({
      subjectType: "task_self_creation",
      subjectId: taskId,
      reviewRound: "sole_by_department_head",
      approverMemberId: deptHead,
      decision: "approved",
      approverRoleCodes: ["DH"],
    });
    expect(approved.decision).toBe("approved");
    expect(approved.decidedAt).not.toBeNull();

    await expect(
      harness.approvalService.create({
        subjectType: "task_self_creation",
        subjectId: taskId,
        reviewRound: "sole_by_department_head",
        approverMemberId: randomUUID(),
        decision: "approved",
        approverRoleCodes: ["IC"],
      }),
    ).rejects.toBeInstanceOf(ApprovalStrictApproverViolationError);

    // fail closed：未提供 approverRoleCodes 时默认拒绝，不信任调用方"应该已检查过"。
    await expect(
      harness.approvalService.create({
        subjectType: "task_self_creation",
        subjectId: taskId,
        reviewRound: "sole_by_department_head",
        approverMemberId: randomUUID(),
        decision: "approved",
      }),
    ).rejects.toBeInstanceOf(ApprovalStrictApproverViolationError);
  });

  it("[正常] 立项审批部长驳回（rejected）", async () => {
    harness = await buildTestHarness();
    const taskId = randomUUID();
    const rejected = await harness.approvalService.create({
      subjectType: "task_self_creation",
      subjectId: taskId,
      reviewRound: "sole_by_department_head",
      approverMemberId: randomUUID(),
      decision: "rejected",
      comment: "补充的材料不完整，先驳回",
      approverRoleCodes: ["DH"],
    });
    expect(rejected.decision).toBe("rejected");

    await expect(
      harness.approvalService.create({
        subjectType: "task_self_creation",
        subjectId: taskId,
        reviewRound: "sole_by_department_head",
        approverMemberId: randomUUID(),
        decision: "rejected",
        approverRoleCodes: ["DH"],
      }),
    ).rejects.toBeInstanceOf(ApprovalCommentRequiredError);
  });

  it("[正常] 公差任务交付审核：单审通过（task_delivery_review，final_by_department_head）", async () => {
    harness = await buildTestHarness();
    const taskId = randomUUID();
    const record = await harness.approvalService.create({
      subjectType: "task_delivery_review",
      subjectId: taskId,
      reviewRound: "final_by_department_head",
      approverMemberId: randomUUID(),
      decision: "approved",
    });
    expect(record.decision).toBe("approved");
    expect(record.reviewRound).toBe("final_by_department_head");

    // 项目内任务的组长初审同样归口 task_delivery_review，两轮可并存。
    const initial = await harness.approvalService.create({
      subjectType: "task_delivery_review",
      subjectId: randomUUID(),
      reviewRound: "initial_by_project_leader",
      approverMemberId: randomUUID(),
      decision: "approved",
    });
    expect(initial.reviewRound).toBe("initial_by_project_leader");
  });

  it("[正常] 创意视频双审：部长+指导老师两项都通过后判定双审齐全", async () => {
    harness = await buildTestHarness();
    const taskId = randomUUID();
    await harness.approvalService.create({
      subjectType: "creative_video_dual_review",
      subjectId: taskId,
      reviewRound: "final_by_department_head",
      approverMemberId: randomUUID(),
      decision: "approved",
    });
    await harness.approvalService.create({
      subjectType: "creative_video_dual_review",
      subjectId: taskId,
      reviewRound: "final_by_instructor_or_chair_deputy",
      approverMemberId: randomUUID(),
      decision: "approved",
    });

    const complete = await harness.approvalService.evaluateCreativeVideoDualReviewCompletion(taskId);
    expect(complete).toBe(true);
  });

  it("[正常] 创意视频双审：仅部长通过、指导老师未审时判定未齐全（不得误判完成）", async () => {
    harness = await buildTestHarness();
    const taskId = randomUUID();
    await harness.approvalService.create({
      subjectType: "creative_video_dual_review",
      subjectId: taskId,
      reviewRound: "final_by_department_head",
      approverMemberId: randomUUID(),
      decision: "approved",
    });

    const complete = await harness.approvalService.evaluateCreativeVideoDualReviewCompletion(taskId);
    expect(complete).toBe(false);
    const missing = await harness.approvalService.getMissingCreativeVideoReviewRounds(taskId);
    expect(missing).toEqual(["final_by_instructor_or_chair_deputy"]);
  });

  it("[正常+异常] 指导老师不可用时主席代审：isChairDeputyForInstructor=true 合法且计入双审齐全；用于非法轮次被拒绝", async () => {
    harness = await buildTestHarness();
    const taskId = randomUUID();
    await harness.approvalService.create({
      subjectType: "creative_video_dual_review",
      subjectId: taskId,
      reviewRound: "final_by_department_head",
      approverMemberId: randomUUID(),
      decision: "approved",
    });
    const chairDeputyRecord = await harness.approvalService.create({
      subjectType: "creative_video_dual_review",
      subjectId: taskId,
      reviewRound: "final_by_instructor_or_chair_deputy",
      approverMemberId: randomUUID(),
      decision: "approved",
      isChairDeputyForInstructor: true,
    });
    expect(chairDeputyRecord.isChairDeputyForInstructor).toBe(true);
    expect(await harness.approvalService.evaluateCreativeVideoDualReviewCompletion(taskId)).toBe(true);

    await expect(
      harness.approvalService.create({
        subjectType: "creative_video_dual_review",
        subjectId: randomUUID(),
        reviewRound: "final_by_department_head",
        approverMemberId: randomUUID(),
        decision: "approved",
        isChairDeputyForInstructor: true,
      }),
    ).rejects.toBeInstanceOf(ApprovalChairDeputyFlagIllegalError);
  });

  it("[正常+异常] 返工触发：rework_required 仅交付审核两类 subjectType 可用，立项审批/设备借用禁止", async () => {
    harness = await buildTestHarness();
    const rework = await harness.approvalService.create({
      subjectType: "task_delivery_review",
      subjectId: randomUUID(),
      reviewRound: "final_by_department_head",
      approverMemberId: randomUUID(),
      decision: "rework_required",
      comment: "画面构图需调整",
    });
    expect(rework.decision).toBe("rework_required");

    await expect(
      harness.approvalService.create({
        subjectType: "task_self_creation",
        subjectId: randomUUID(),
        reviewRound: "sole_by_department_head",
        approverMemberId: randomUUID(),
        decision: "rework_required",
        comment: "不适用",
        approverRoleCodes: ["DH"],
      }),
    ).rejects.toBeInstanceOf(ApprovalIllegalDecisionError);

    await expect(
      harness.approvalService.create({
        subjectType: "equipment_borrow",
        subjectId: randomUUID(),
        reviewRound: "sole_by_equipment_manager_or_department_head",
        approverMemberId: randomUUID(),
        decision: "rework_required",
        comment: "不适用",
      }),
    ).rejects.toBeInstanceOf(ApprovalIllegalDecisionError);

    await expect(
      harness.approvalService.create({
        subjectType: "task_delivery_review",
        subjectId: randomUUID(),
        reviewRound: "final_by_department_head",
        approverMemberId: randomUUID(),
        decision: "rework_required",
      }),
    ).rejects.toBeInstanceOf(ApprovalCommentRequiredError);
  });

  it("[正常+异常] 48 小时超时升级：创意视频双审未齐全且超时触发 ApprovalEscalationEvent 并真实写入 EscalationRecord（fin6 对接）；未超时/已齐全不触发、不落库", async () => {
    harness = await buildTestHarness();
    const now = new Date("2026-07-03T12:00:00.000Z");
    const chair = randomUUID();
    // `EscalationService.checkAndEscalate()` 经 `NotificationService.notify()`
    // 派发通知，`creative_video_dual_review_timeout` 复用 `task_review`
    // 触发事件（见 `escalation.service.ts` `ESCALATION_TRIGGER_EVENT_MAP`）。
    harness.db.notificationRules.push({
      id: randomUUID(),
      triggerEvent: "task_review",
      recipientRoleScope: ["assignee"],
      channelsInOrder: ["in_app"],
      quietHoursRespected: true,
      aggregationMode: "realtime",
      createdAt: new Date(),
      updatedAt: new Date(),
    } as never);

    const overdueIncompleteTaskId = randomUUID();
    await harness.approvalService.create({
      subjectType: "creative_video_dual_review",
      subjectId: overdueIncompleteTaskId,
      reviewRound: "final_by_department_head",
      approverMemberId: randomUUID(),
      decision: "approved",
    });

    const notYetOverdueTaskId = randomUUID();

    const overdueCompleteTaskId = randomUUID();
    await harness.approvalService.create({
      subjectType: "creative_video_dual_review",
      subjectId: overdueCompleteTaskId,
      reviewRound: "final_by_department_head",
      approverMemberId: randomUUID(),
      decision: "approved",
    });
    await harness.approvalService.create({
      subjectType: "creative_video_dual_review",
      subjectId: overdueCompleteTaskId,
      reviewRound: "final_by_instructor_or_chair_deputy",
      approverMemberId: randomUUID(),
      decision: "approved",
    });

    const events = await harness.approvalService.scanOverdueCreativeVideoReviews(
      [
        {
          taskId: overdueIncompleteTaskId,
          enteredPendingReviewAt: new Date(now.getTime() - 49 * 60 * 60 * 1000),
          escalatedToMemberId: chair,
        },
        {
          taskId: notYetOverdueTaskId,
          enteredPendingReviewAt: new Date(now.getTime() - 2 * 60 * 60 * 1000),
          escalatedToMemberId: chair,
        },
        {
          taskId: overdueCompleteTaskId,
          enteredPendingReviewAt: new Date(now.getTime() - 50 * 60 * 60 * 1000),
          escalatedToMemberId: chair,
        },
      ],
      now,
    );

    expect(events).toHaveLength(1);
    expect(events[0]?.taskId).toBe(overdueIncompleteTaskId);
    expect(events[0]?.missingReviewRounds).toEqual(["final_by_instructor_or_chair_deputy"]);
    expect(events[0]?.hoursOverdue).toBeGreaterThanOrEqual(48);

    // fin6 对接锚定断言：真实 EscalationRecord 落库（不是仅内存事件/仅日志），
    // 且只为真正超时未齐全的那一条任务生成，未超时/已齐全的两条均不落库。
    expect(harness.db.escalationRecords).toHaveLength(1);
    const persisted = harness.db.escalationRecords[0];
    expect(persisted?.sourceTaskId).toBe(overdueIncompleteTaskId);
    expect(persisted?.sourceType).toBe("creative_video_dual_review_timeout");
    expect(persisted?.escalatedToMemberId).toBe(chair);
    expect(persisted?.thresholdHours).toBe(48);
  });

  it("[正常] GET /approvals 按 subjectType+subjectId 查询审批历史", async () => {
    harness = await buildTestHarness();
    const deptHead = makeMember({ baseRole: "department_head" });
    harness.db.members.push(deptHead);
    const taskId = randomUUID();
    await harness.approvalService.create({
      subjectType: "task_delivery_review",
      subjectId: taskId,
      reviewRound: "final_by_department_head",
      approverMemberId: deptHead.id,
      decision: "approved",
    });

    const token = await issueToken(harness.jwtService, deptHead.id);
    const res = await request(harness.app.getHttpServer())
      .get("/approvals")
      .query({ subjectType: "task_delivery_review", subjectId: taskId })
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].decision).toBe("approved");
    expect(res.body.data[0].reviewRound).toBe("final_by_department_head");
  });
});
