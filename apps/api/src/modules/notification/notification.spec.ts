// `notification.spec.ts` — 《任务卡》T34 覆盖《接口》§3.10 全部 4 个端点的
// 正常/异常测试要点 + `SMS_PROVIDER=none` 跳过短信不报错 1 条 + 48 小时创意
// 视频双审超时生成真实 `EscalationRecord` 1 条（详见本文件末尾 escalation
// 测试组注释"T13 回填范围说明"，替代任务卡字面登记的
// `ApprovalRecord` 场景——T13 尚未合并入 dev，改用《数据模型》§11.3 本身
// 已把 `sourceTaskId` 设计为 `LINK → Task` 这一事实落地的等价场景）。
//
// 用例前缀 `[3.10-N]` 对应《接口》§3.10 表格行号：
//   [3.10-1] GET /notification/rules
//   [3.10-2] PATCH /notification/rules/:triggerEvent
//   [3.10-3] GET /notification/records
//   [3.10-4] GET /notification/escalations
// 另有 `[core]` 前缀覆盖规则引擎/免打扰/聚合/渠道派发核心逻辑（不绑定到
// 单一端点，但属于《任务卡》step2/step3 明确要求实现的能力）与
// `[escalation]` 前缀覆盖超时升级。
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import RedisMock from "ioredis-mock";
import request from "supertest";
import { getMetadataArgsStorage, Repository } from "typeorm";

import { NotificationController } from "./notification.controller";
import { NotificationService } from "./notification.service";
import {
  NotificationDeliveryService,
  type NotificationRequiredDeliveryPreparer,
} from "./notification-delivery.service";
import { NotificationRequiredDeliveryExecutor } from "./notification-required-delivery.executor";
import { RulesEngineService } from "./rules-engine/rules-engine.service";
import { QuietHoursService } from "./quiet-hours/quiet-hours.service";
import { DailyDigestBufferService } from "./quiet-hours/daily-digest-buffer.service";
import { DailyDigestService } from "./quiet-hours/daily-digest.service";
import { EscalationService } from "./escalation/escalation.service";
import { IM_CHANNEL_REGISTRY } from "./channels/im-channel.registry";
import {
  resolveSmsProvider,
  SMS_ADAPTER,
} from "./channels/sms-adapter.interface";
import type { SmsAdapter } from "./channels/sms-adapter.interface";
import type {
  NotificationChannel,
  NotificationChannelSendRequest,
} from "./channels/notification-channel.interface";
import type { ImChannelAdapter } from "../im-gateway/im-channel-adapter.interface";
import type { ImChannelRegistry } from "./channels/im-channel.registry";

import { NotificationRule } from "./entities/notification-rule.entity";
import { NotificationRecord } from "./entities/notification-record.entity";
import { EscalationRecord } from "./entities/escalation-record.entity";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { ImAccountBinding } from "../org/entities/im-account-binding.entity";
import { Task } from "../task/entities/task.entity";
import { TaskType } from "../task/entities/task-type.entity";

import {
  FakeNotificationDb,
  makeFakeRepo,
  makeFakeNotificationRecordRepo,
} from "./test-support/fake-notification-db";

import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { JwtStrategy } from "../auth/strategies/jwt.strategy";
import { TokenBlacklistService } from "../auth/token-blacklist.service";
import { JWT_SECRET_TOKEN, REDIS_CLIENT } from "../auth/auth.constants";

const TEST_JWT_SECRET = "notification-spec-test-secret-not-for-production-32c";
const TEST_EMAIL_NOTIFICATION_CHANNEL = Symbol("TEST_EMAIL_NOTIFICATION_CHANNEL");

interface TestHarness {
  app: INestApplication;
  db: FakeNotificationDb;
  jwtService: JwtService;
  notificationService: NotificationService;
  escalationService: EscalationService;
  dailyDigestService: DailyDigestService;
  quietHoursService: QuietHoursService;
  feishuAdapter: FakeFeishuAdapter;
  dingtalkAdapter: FakeDingtalkAdapter;
  wecomAdapter: FakeWecomAdapter;
  smsAdapter: FakeSmsAdapter;
  emailChannel: FakeEmailChannel;
}

/** 记录每次调用入参，供测试断言"短信失败时邮件渠道被调用且入参一致"等场景。 */
class FakeFeishuAdapter implements ImChannelAdapter {
  calls: Array<{ imUserId?: string; text: string }> = [];
  nextResult: { success: boolean; errorCode?: string } = { success: true };

  async sendMessage(target: { imUserId?: string }, payload: { text: string }) {
    this.calls.push({ imUserId: target.imUserId, text: payload.text });
    return { success: this.nextResult.success, errorCode: this.nextResult.errorCode };
  }
  async sendCard() {
    return { success: true };
  }
  onEvent() {
    /* 本测试不涉及事件接收 */
  }
  verifySignature() {
    return true;
  }
}

/**
 * `dingtalk`/`wecom` 两个 fake 适配器（T37 落地后接线返修新增，同
 * `FakeFeishuAdapter` 结构）：用于证明 `IM_CHANNEL_REGISTRY` 真正解析到
 * `DingtalkAdapter`/`WecomAdapter` 并调用其 `sendMessage`，而不是恒返回
 * `undefined` 静默跳过（见 `AUDIT-wave9-regression.md` 问题1）。
 */
class FakeDingtalkAdapter implements ImChannelAdapter {
  calls: Array<{ imUserId?: string; text: string }> = [];
  nextResult: { success: boolean; errorCode?: string } = { success: true };

  async sendMessage(target: { imUserId?: string }, payload: { text: string }) {
    this.calls.push({ imUserId: target.imUserId, text: payload.text });
    return { success: this.nextResult.success, errorCode: this.nextResult.errorCode };
  }
  async sendCard() {
    return { success: true };
  }
  onEvent() {
    /* 本测试不涉及事件接收 */
  }
  verifySignature() {
    return true;
  }
}

class FakeWecomAdapter implements ImChannelAdapter {
  calls: Array<{ imUserId?: string; text: string }> = [];
  nextResult: { success: boolean; errorCode?: string } = { success: true };

  async sendMessage(target: { imUserId?: string }, payload: { text: string }) {
    this.calls.push({ imUserId: target.imUserId, text: payload.text });
    return { success: this.nextResult.success, errorCode: this.nextResult.errorCode };
  }
  async sendCard() {
    return { success: true };
  }
  onEvent() {
    /* 本测试不涉及事件接收 */
  }
  verifySignature() {
    return true;
  }
}

class FakeSmsAdapter implements SmsAdapter {
  calls: Array<{ to: string; body: string }> = [];
  nextResult: { success: boolean; errorCode?: string } = { success: false, errorCode: "MOCK_SMS_DOWN" };

  async send(to: string, body: string) {
    this.calls.push({ to, body });
    return { success: this.nextResult.success, errorCode: this.nextResult.errorCode };
  }
}

class FakeEmailChannel implements NotificationChannel {
  calls: NotificationChannelSendRequest[] = [];
  nextResult: { success: boolean; errorCode?: string } = { success: true };

  async send(request: NotificationChannelSendRequest) {
    this.calls.push(request);
    return { success: this.nextResult.success, errorCode: this.nextResult.errorCode };
  }
}

class UnusedRequiredDeliveryPreparer
  implements NotificationRequiredDeliveryPreparer
{
  prepareRequiredDeliveries(): Promise<never> {
    throw new Error("all_required is covered by the real persistence spec");
  }
}

async function buildTestHarness(): Promise<TestHarness> {
  const db = new FakeNotificationDb();
  const redis = new RedisMock();
  const feishuAdapter = new FakeFeishuAdapter();
  const dingtalkAdapter = new FakeDingtalkAdapter();
  const wecomAdapter = new FakeWecomAdapter();
  const smsAdapter = new FakeSmsAdapter();
  const emailChannel = new FakeEmailChannel();

  const moduleRef = await Test.createTestingModule({
    imports: [
      PassportModule,
      JwtModule.register({ secret: TEST_JWT_SECRET, signOptions: { expiresIn: "1h" } }),
    ],
    controllers: [NotificationController],
    providers: [
      NotificationService,
      RulesEngineService,
      QuietHoursService,
      DailyDigestBufferService,
      DailyDigestService,
      EscalationService,
      VisibilityGuard,
      JwtStrategy,
      TokenBlacklistService,
      { provide: JWT_SECRET_TOKEN, useValue: TEST_JWT_SECRET },
      { provide: REDIS_CLIENT, useValue: redis },
      {
        provide: IM_CHANNEL_REGISTRY,
        useValue: { feishu: feishuAdapter, dingtalk: dingtalkAdapter, wecom: wecomAdapter },
      },
      { provide: SMS_ADAPTER, useValue: smsAdapter },
      { provide: TEST_EMAIL_NOTIFICATION_CHANNEL, useValue: emailChannel },
      {
        provide: NotificationDeliveryService,
        useFactory: (
          recordRepo: Repository<NotificationRecord>,
          memberRepo: Repository<Member>,
          imBindingRepo: Repository<ImAccountBinding>,
          imChannels: ImChannelRegistry,
          sms: SmsAdapter,
          email: NotificationChannel,
        ): NotificationDeliveryService =>
          new NotificationDeliveryService(
            recordRepo,
            memberRepo,
            imBindingRepo,
            imChannels,
            sms,
            { email: () => email, feishu: () => { throw new Error("unused"); } },
            new UnusedRequiredDeliveryPreparer(),
            { smsEnabled: () => resolveSmsProvider() !== "none" },
          ),
        inject: [
          getRepositoryToken(NotificationRecord),
          getRepositoryToken(Member),
          getRepositoryToken(ImAccountBinding),
          IM_CHANNEL_REGISTRY,
          SMS_ADAPTER,
          TEST_EMAIL_NOTIFICATION_CHANNEL,
        ],
      },
      {
        provide: NotificationRequiredDeliveryExecutor,
        useValue: { execute: async (): Promise<void> => undefined },
      },
      { provide: getRepositoryToken(NotificationRule), useValue: makeFakeRepo(db.notificationRules) },
      {
        provide: getRepositoryToken(NotificationRecord),
        useValue: makeFakeNotificationRecordRepo(db),
      },
      { provide: getRepositoryToken(EscalationRecord), useValue: makeFakeRepo(db.escalationRecords) },
      { provide: getRepositoryToken(Member), useValue: makeFakeRepo(db.members) },
      { provide: getRepositoryToken(RoleAssignment), useValue: makeFakeRepo(db.roleAssignments) },
      { provide: getRepositoryToken(ImAccountBinding), useValue: makeFakeRepo(db.imAccountBindings) },
      { provide: getRepositoryToken(Task), useValue: makeFakeRepo(db.tasks) },
      { provide: getRepositoryToken(TaskType), useValue: makeFakeRepo(db.taskTypes) },
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  await app.init();
  return {
    app,
    db,
    jwtService: moduleRef.get(JwtService),
    notificationService: moduleRef.get(NotificationService),
    escalationService: moduleRef.get(EscalationService),
    dailyDigestService: moduleRef.get(DailyDigestService),
    quietHoursService: moduleRef.get(QuietHoursService),
    feishuAdapter,
    dingtalkAdapter,
    wecomAdapter,
    smsAdapter,
    emailChannel,
  };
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
    email: `${id.slice(0, 8)}@example.com`,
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

function makeImBinding(overrides: Partial<ImAccountBinding> = {}): ImAccountBinding {
  return {
    id: randomUUID(),
    memberId: overrides.memberId ?? randomUUID(),
    imChannel: "feishu",
    imUserId: `ou_${randomUUID().slice(0, 8)}`,
    isPrimary: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as ImAccountBinding;
}

function makeTaskType(overrides: Partial<TaskType> = {}): TaskType {
  return {
    id: randomUUID(),
    code: "business_trip",
    displayName: "公差",
    requiresOriginalVideoUrl: false,
    deliveryReviewMode: "department_head_only",
    extraFieldSchema: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as TaskType;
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
    status: "pending_dispatch",
    progressStage: "pre_communication",
    reworkCount: 0,
    currentReworkSourceApprovalId: null,
    deadlineExtendedOnRework: false,
    requiresApprovalToPublish: false,
    retentionArchivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as Task;
}

function makeRule(overrides: Partial<NotificationRule> = {}): NotificationRule {
  return {
    id: randomUUID(),
    triggerEvent: "task_dispatched",
    recipientRoleScope: ["assignee"],
    channelsInOrder: ["feishu", "in_app"],
    quietHoursRespected: true,
    aggregationMode: "realtime",
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as NotificationRule;
}

const ORIGINAL_SMS_PROVIDER = process.env.SMS_PROVIDER;
const ORIGINAL_ESCALATION_HOURS = process.env.NOTIFICATION_ESCALATION_HOURS;
const ORIGINAL_REVIEW_TIMEOUT_HOURS = process.env.CREATIVE_VIDEO_REVIEW_TIMEOUT_HOURS;
const ORIGINAL_QUIET_HOURS = process.env.NOTIFICATION_QUIET_HOURS;

afterAll(() => {
  process.env.SMS_PROVIDER = ORIGINAL_SMS_PROVIDER;
  process.env.NOTIFICATION_ESCALATION_HOURS = ORIGINAL_ESCALATION_HOURS;
  process.env.CREATIVE_VIDEO_REVIEW_TIMEOUT_HOURS = ORIGINAL_REVIEW_TIMEOUT_HOURS;
  if (ORIGINAL_QUIET_HOURS === undefined) delete process.env.NOTIFICATION_QUIET_HOURS;
  else process.env.NOTIFICATION_QUIET_HOURS = ORIGINAL_QUIET_HOURS;
});

describe("notification module", () => {
  it("persists an optional deduplication key behind a partial unique index", () => {
    const column = getMetadataArgsStorage().columns.find(
      (item) => item.target === NotificationRecord && item.propertyName === "deduplicationKey",
    );
    const index = getMetadataArgsStorage().indices.find(
      (item) => item.target === NotificationRecord && item.name === "uq_notification_records_deduplication_key",
    );
    expect(column?.options).toMatchObject({ type: "varchar", length: 255, nullable: true });
    expect(index?.unique).toBe(true);
    expect(index?.where).toBe('"deduplicationKey" IS NOT NULL');
  });
  describe("[3.10-1] GET /notification/rules", () => {
    it("+SA 可查看全部规则", async () => {
      const { app, db, jwtService } = await buildTestHarness();
      const admin = makeMember({ baseRole: "staff" });
      db.members.push(admin);
      db.roleAssignments.push({
        id: randomUUID(),
        memberId: admin.id,
        roleType: "system_admin",
        scopeProjectId: null,
        assignedByMemberId: null,
        startedAt: new Date(),
        endedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as RoleAssignment);
      db.notificationRules.push(makeRule({ triggerEvent: "task_dispatched" }));
      db.notificationRules.push(makeRule({ triggerEvent: "task_overdue" }));

      const token = await issueToken(jwtService, admin.id);
      const res = await request(app.getHttpServer())
        .get("/notification/rules")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(2);
      await app.close();
    });

    it("非 +SA（干事）访问 → 403", async () => {
      const { app, db, jwtService } = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      db.members.push(staff);
      const token = await issueToken(jwtService, staff.id);

      const res = await request(app.getHttpServer())
        .get("/notification/rules")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(403);
      await app.close();
    });
  });

  describe("[3.10-2] PATCH /notification/rules/:triggerEvent", () => {
    it("规则调整立即生效（+SA）", async () => {
      const { app, db, jwtService, notificationService } = await buildTestHarness();
      const admin = makeMember({ baseRole: "staff" });
      db.members.push(admin);
      db.roleAssignments.push({
        id: randomUUID(),
        memberId: admin.id,
        roleType: "system_admin",
        scopeProjectId: null,
        assignedByMemberId: null,
        startedAt: new Date(),
        endedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as RoleAssignment);
      db.notificationRules.push(makeRule({ triggerEvent: "task_overdue", channelsInOrder: ["feishu"] }));
      const token = await issueToken(jwtService, admin.id);

      const res = await request(app.getHttpServer())
        .patch("/notification/rules/task_overdue")
        .set("Authorization", `Bearer ${token}`)
        .send({
          recipientRoleScope: ["department_head"],
          channelsInOrder: ["in_app"],
          quietHoursRespected: false,
          aggregationMode: "realtime",
        });

      expect(res.status).toBe(200);
      expect(res.body.channelsInOrder).toEqual(["in_app"]);

      // "立即生效"：不重启、不缓存，下一次 notify() 直接用新配置。
      const outcomes = await notificationService.notify({
        triggerEvent: "task_overdue",
        content: "测试立即生效",
        recipientMemberIdsOverride: [admin.id],
      });
      expect(outcomes[0]?.records[0]?.channel).toBe("in_app");
      await app.close();
    });

    it("异常测试要点：channelsInOrder 含 sms 但 SMS_PROVIDER=none 时自动跳过短信，不报错", async () => {
      process.env.SMS_PROVIDER = "none";
      const { app, db, notificationService, smsAdapter } = await buildTestHarness();
      const recipient = makeMember();
      db.members.push(recipient);
      db.notificationRules.push(
        makeRule({ triggerEvent: "task_due_soon", channelsInOrder: ["sms", "in_app"] }),
      );

      const outcomes = await notificationService.notify({
        triggerEvent: "task_due_soon",
        content: "临期提醒",
        recipientMemberIdsOverride: [recipient.id],
        // 本用例验证渠道降级(sms→in_app)逻辑，与免打扰无关；显式注入窗口外
        // 时刻（正午），使断言不受运行本测试的真实时刻影响（T34 返修）。
        now: new Date("2026-07-06T12:00:00"),
      });

      expect(outcomes).toHaveLength(1);
      expect(outcomes[0]?.records).toHaveLength(1);
      expect(outcomes[0]?.records[0]?.channel).toBe("in_app");
      expect(outcomes[0]?.records[0]?.status).toBe("sent");
      expect(smsAdapter.calls).toHaveLength(0); // 短信渠道被静默跳过，从未被调用
      await app.close();
    });
  });

  describe("[3.10-3] GET /notification/records", () => {
    it("SELF：只返回自己收到的通知", async () => {
      const { app, db, jwtService } = await buildTestHarness();
      const self = makeMember();
      const other = makeMember();
      db.members.push(self, other);
      const rule = makeRule({ triggerEvent: "task_dispatched" });
      db.notificationRules.push(rule);
      db.notificationRecords.push({
        id: randomUUID(),
        ruleId: rule.id,
        recipientMemberId: self.id,
        channel: "in_app",
        content: "我的通知",
        status: "sent",
        failureReason: null,
        fallbackFromRecordId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as NotificationRecord);
      db.notificationRecords.push({
        id: randomUUID(),
        ruleId: rule.id,
        recipientMemberId: other.id,
        channel: "in_app",
        content: "别人的通知",
        status: "sent",
        failureReason: null,
        fallbackFromRecordId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as NotificationRecord);

      const token = await issueToken(jwtService, self.id);
      const res = await request(app.getHttpServer())
        .get("/notification/records")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].content).toBe("我的通知");
      await app.close();
    });

    it("异常测试要点：干事查他人通知记录 → 403", async () => {
      const { app, db, jwtService } = await buildTestHarness();
      const self = makeMember();
      const other = makeMember();
      db.members.push(self, other);
      const token = await issueToken(jwtService, self.id);

      const res = await request(app.getHttpServer())
        .get("/notification/records")
        .query({ recipientMemberId: other.id })
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(403);
      await app.close();
    });
  });

  describe("[3.10-4] GET /notification/escalations", () => {
    it("DH+：3 小时/48 小时升级记录均可查", async () => {
      const { app, db, jwtService } = await buildTestHarness();
      const dh = makeMember({ baseRole: "department_head" });
      db.members.push(dh);
      const task = makeTask();
      db.tasks.push(task);
      db.escalationRecords.push({
        id: randomUUID(),
        sourceType: "task_response_timeout",
        sourceTaskId: task.id,
        thresholdHours: 3,
        triggeredAt: new Date(),
        escalatedToMemberId: dh.id,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as EscalationRecord);
      db.escalationRecords.push({
        id: randomUUID(),
        sourceType: "creative_video_dual_review_timeout",
        sourceTaskId: task.id,
        thresholdHours: 48,
        triggeredAt: new Date(),
        escalatedToMemberId: dh.id,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as EscalationRecord);

      const token = await issueToken(jwtService, dh.id);
      const res = await request(app.getHttpServer())
        .get("/notification/escalations")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(2);
      await app.close();
    });

    it("非 DH+（干事）访问 → 403", async () => {
      const { app, db, jwtService } = await buildTestHarness();
      const staff = makeMember({ baseRole: "staff" });
      db.members.push(staff);
      const token = await issueToken(jwtService, staff.id);

      const res = await request(app.getHttpServer())
        .get("/notification/escalations")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(403);
      await app.close();
    });
  });

  describe("[core] 规则引擎：recipientRoleScope 解析", () => {
    it("assignee/creator 取自事件上下文，department_head 取自组织架构查询", async () => {
      const { app, db, notificationService, feishuAdapter } = await buildTestHarness();
      const assignee = makeMember();
      const creator = makeMember();
      const dh = makeMember({ baseRole: "department_head", department: "video" });
      db.members.push(assignee, creator, dh);
      db.imAccountBindings.push(makeImBinding({ memberId: dh.id }));
      db.notificationRules.push(
        makeRule({
          triggerEvent: "task_dispatched",
          recipientRoleScope: ["assignee", "creator", "department_head"],
          channelsInOrder: ["feishu", "in_app"],
        }),
      );

      const outcomes = await notificationService.notify({
        triggerEvent: "task_dispatched",
        content: "任务已派发",
        context: {
          assigneeMemberId: assignee.id,
          creatorMemberId: creator.id,
          department: "video",
        },
        // 本用例验证 recipientRoleScope 解析，与免打扰无关；显式注入窗口外
        // 时刻使断言不受运行本测试的真实时刻影响（T34 返修）。
        now: new Date("2026-07-06T12:00:00"),
      });

      const recipientIds = outcomes.map((o) => o.recipientMemberId).sort();
      expect(recipientIds).toEqual([assignee.id, creator.id, dh.id].sort());
      // assignee/creator 无 feishu 绑定 → 落到 in_app；dh 有绑定 → 走 feishu 真实调用一次
      expect(feishuAdapter.calls).toHaveLength(1);
      expect(feishuAdapter.calls[0]?.imUserId).toBe(
        db.imAccountBindings.find((b) => b.memberId === dh.id)?.imUserId,
      );
      await app.close();
    });

    it("未配置 NotificationRule 的触发事件 → 显式报错，不静默丢弃", async () => {
      const { app, notificationService } = await buildTestHarness();
      await expect(
        notificationService.notify({ triggerEvent: "handoff", content: "x" }),
      ).rejects.toThrow();
      await app.close();
    });
  });

  describe("[core] 免打扰时段", () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    it("quietHoursRespected=true 且当前处于免打扰时段 → 暂不派发，落 pending 记录留痕", async () => {
      jest.useFakeTimers().setSystemTime(new Date("2026-07-03T23:30:00"));
      const { app, db, notificationService, feishuAdapter } = await buildTestHarness();
      const recipient = makeMember();
      db.members.push(recipient);
      db.notificationRules.push(
        makeRule({
          triggerEvent: "task_review",
          quietHoursRespected: true,
          channelsInOrder: ["feishu", "in_app"],
        }),
      );

      const outcomes = await notificationService.notify({
        triggerEvent: "task_review",
        content: "审核提醒",
        recipientMemberIdsOverride: [recipient.id],
      });

      expect(outcomes[0]?.suppressedByQuietHours).toBe(true);
      expect(outcomes[0]?.records[0]?.status).toBe("pending");
      expect(feishuAdapter.calls).toHaveLength(0); // 免打扰时段内不应实际触达
      await app.close();
    });

    it("forceImmediate=true 无视免打扰时段立即发送（升级通知场景）", async () => {
      jest.useFakeTimers().setSystemTime(new Date("2026-07-03T23:30:00"));
      const { app, db, notificationService } = await buildTestHarness();
      const recipient = makeMember();
      db.members.push(recipient);
      db.notificationRules.push(
        makeRule({
          triggerEvent: "task_overdue",
          quietHoursRespected: true,
          channelsInOrder: ["in_app"],
        }),
      );

      const outcomes = await notificationService.notify({
        triggerEvent: "task_overdue",
        content: "升级提醒",
        recipientMemberIdsOverride: [recipient.id],
        forceImmediate: true,
      });

      expect(outcomes[0]?.suppressedByQuietHours).toBe(false);
      expect(outcomes[0]?.records[0]?.status).toBe("sent");
      await app.close();
    });

    it("免打扰时段结束后 flushQuietHoursPending() 重新尝试派发", async () => {
      jest.useFakeTimers().setSystemTime(new Date("2026-07-03T23:30:00"));
      const { app, db, notificationService } = await buildTestHarness();
      const recipient = makeMember();
      db.members.push(recipient);
      db.notificationRules.push(
        makeRule({ triggerEvent: "task_review", quietHoursRespected: true, channelsInOrder: ["in_app"] }),
      );
      await notificationService.notify({
        triggerEvent: "task_review",
        content: "待补发",
        recipientMemberIdsOverride: [recipient.id],
      });
      expect(db.notificationRecords[0]?.status).toBe("pending");

      jest.setSystemTime(new Date("2026-07-04T09:00:00"));
      const flushed = await notificationService.flushQuietHoursPending();
      expect(flushed).toHaveLength(1);
      expect(flushed[0]?.status).toBe("sent");
      await app.close();
    });

    // T34 返修（AUDIT-T34.md 问题1 硬性自证）：以下两条不使用 jest 假计时器，
    // 而是直接通过 `notify({ now })` 注入固定时刻，端到端证明
    // `notifyOneRecipient()` 已从"内部硬取 new Date()"改为"可注入时钟"—— 窗口内
    // 走 pending 占位分支、窗口外走真实 `resolveChannelTarget`/`sendViaChannel`
    // 分支，且结果与"这两条测试实际运行的墙钟时刻"无关（可在白天或深夜运行，
    // 结果恒定）。
    it("[时刻无关性自证] 显式注入窗口内时刻(23:00) → 走 pending 分支，不解析真实渠道目标", async () => {
      const { app, db, notificationService, feishuAdapter } = await buildTestHarness();
      const recipient = makeMember();
      db.members.push(recipient);
      db.imAccountBindings.push(makeImBinding({ memberId: recipient.id })); // 即使已绑定 feishu……
      db.notificationRules.push(
        makeRule({
          triggerEvent: "task_review",
          quietHoursRespected: true,
          channelsInOrder: ["feishu", "in_app"],
        }),
      );

      const outcomes = await notificationService.notify({
        triggerEvent: "task_review",
        content: "窗口内验证",
        recipientMemberIdsOverride: [recipient.id],
        now: new Date("2026-07-06T23:00:00"), // 22:00-08:00 免打扰窗口内
      });

      expect(outcomes[0]?.suppressedByQuietHours).toBe(true);
      expect(outcomes[0]?.records[0]?.status).toBe("pending");
      // ……也不应被实际调用：pending 分支从不触达 resolveChannelTarget/发送。
      expect(feishuAdapter.calls).toHaveLength(0);
      await app.close();
    });

    it("[时刻无关性自证] 显式注入窗口外时刻(12:00) → 正常走 resolveChannelTarget 派发", async () => {
      const { app, db, notificationService, feishuAdapter } = await buildTestHarness();
      const recipient = makeMember();
      db.members.push(recipient);
      db.imAccountBindings.push(makeImBinding({ memberId: recipient.id }));
      db.notificationRules.push(
        makeRule({
          triggerEvent: "task_review",
          quietHoursRespected: true,
          channelsInOrder: ["feishu", "in_app"],
        }),
      );

      const outcomes = await notificationService.notify({
        triggerEvent: "task_review",
        content: "窗口外验证",
        recipientMemberIdsOverride: [recipient.id],
        now: new Date("2026-07-06T12:00:00"), // 22:00-08:00 免打扰窗口外
      });

      expect(outcomes[0]?.suppressedByQuietHours).toBe(false);
      expect(outcomes[0]?.records[0]?.status).toBe("sent");
      expect(outcomes[0]?.records[0]?.channel).toBe("feishu");
      // 真实触达 resolveChannelTarget → sendViaChannel，feishu 适配器确实被调用。
      expect(feishuAdapter.calls).toHaveLength(1);
      await app.close();
    });
  });

  // G16 返修（《14》公测前修缮总计划）：免打扰起止时刻改读
  // `NOTIFICATION_QUIET_HOURS`（`HH:MM-HH:MM`）。直接单测
  // `QuietHoursService.isWithinQuietHours()`（同 harness 暴露的真实实例，非
  // 手写 stub），覆盖"显式配置生效"与"未配置走默认 22:00-08:00 不变"两支。
  describe("[core] 免打扰时段 — NOTIFICATION_QUIET_HOURS 环境变量（G16）", () => {
    afterEach(() => {
      if (ORIGINAL_QUIET_HOURS === undefined) delete process.env.NOTIFICATION_QUIET_HOURS;
      else process.env.NOTIFICATION_QUIET_HOURS = ORIGINAL_QUIET_HOURS;
    });

    it("显式配置 NOTIFICATION_QUIET_HOURS=20:00-06:00 → 窗口按新值生效（21:00 命中，07:00 不再命中）", async () => {
      process.env.NOTIFICATION_QUIET_HOURS = "20:00-06:00";
      const { app, quietHoursService } = await buildTestHarness();

      // 21:00 落在新窗口 20:00-06:00 内。
      expect(quietHoursService.isWithinQuietHours(new Date("2026-07-06T21:00:00"))).toBe(true);
      // 07:00 若仍用旧默认 22:00-08:00 会判定为免打扰，但新窗口 20:00-06:00
      // 已在 06:00 结束，07:00 不应再命中——证明确实读取了新配置而非硬编码旧值。
      expect(quietHoursService.isWithinQuietHours(new Date("2026-07-06T07:00:00"))).toBe(false);
      await app.close();
    });

    it("未配置 NOTIFICATION_QUIET_HOURS → 走默认 22:00-08:00（与返修前硬编码行为一致）", async () => {
      delete process.env.NOTIFICATION_QUIET_HOURS;
      const { app, quietHoursService } = await buildTestHarness();

      // 默认窗口内（23:00）与窗口外（12:00），逐一对齐返修前的硬编码常量。
      expect(quietHoursService.isWithinQuietHours(new Date("2026-07-06T23:00:00"))).toBe(true);
      expect(quietHoursService.isWithinQuietHours(new Date("2026-07-06T07:59:00"))).toBe(true);
      expect(quietHoursService.isWithinQuietHours(new Date("2026-07-06T08:00:00"))).toBe(false);
      expect(quietHoursService.isWithinQuietHours(new Date("2026-07-06T12:00:00"))).toBe(false);
      await app.close();
    });

    it("格式非法的 NOTIFICATION_QUIET_HOURS（如缺冒号）→ 回退默认 22:00-08:00，不抛错", async () => {
      process.env.NOTIFICATION_QUIET_HOURS = "not-a-valid-range";
      const { app, quietHoursService } = await buildTestHarness();

      expect(() =>
        quietHoursService.isWithinQuietHours(new Date("2026-07-06T23:00:00")),
      ).not.toThrow();
      expect(quietHoursService.isWithinQuietHours(new Date("2026-07-06T23:00:00"))).toBe(true);
      expect(quietHoursService.isWithinQuietHours(new Date("2026-07-06T12:00:00"))).toBe(false);
      await app.close();
    });
  });

  describe("[core] 每日聚合简报", () => {
    it("aggregationMode='daily_digest' 的事件不立即发送，入队缓冲；flushDueDigests() 统一合并发出", async () => {
      const { app, db, notificationService, dailyDigestService } = await buildTestHarness();
      const recipient = makeMember();
      db.members.push(recipient);
      db.notificationRules.push(
        makeRule({
          triggerEvent: "task_due_soon",
          aggregationMode: "daily_digest",
          channelsInOrder: ["in_app"],
        }),
      );
      db.notificationRules.push(
        makeRule({ triggerEvent: "daily_digest", aggregationMode: "realtime", channelsInOrder: ["in_app"] }),
      );

      const outcome1 = await notificationService.notify({
        triggerEvent: "task_due_soon",
        content: "任务A临期",
        recipientMemberIdsOverride: [recipient.id],
      });
      expect(outcome1[0]?.queuedForDigest).toBe(true);
      expect(outcome1[0]?.records).toHaveLength(0);
      expect(db.notificationRecords).toHaveLength(0); // 聚合模式不应立即产生 NotificationRecord

      const notified = await dailyDigestService.flushDueDigests();
      expect(notified).toEqual([recipient.id]);
      const digestRecord = db.notificationRecords.find(
        (r) => r.recipientMemberId === recipient.id,
      );
      expect(digestRecord?.content).toContain("任务A临期");
      expect(digestRecord?.status).toBe("sent");
      await app.close();
    });
  });

  describe("[core] 短信失败自动降级邮件（渠道抽象验证，真实供应商留 T36）", () => {
    it("短信 mock 返回失败时邮件渠道被调用且入参一致", async () => {
      process.env.SMS_PROVIDER = "twilio"; // 模拟"已配置供应商但发送失败"场景
      const { app, db, notificationService, smsAdapter, emailChannel } = await buildTestHarness();
      const recipient = makeMember({ email: "recipient@example.com" });
      db.members.push(recipient);
      smsAdapter.nextResult = { success: false, errorCode: "MOCK_SMS_DOWN" };
      db.notificationRules.push(
        makeRule({ triggerEvent: "recruitment_result", channelsInOrder: ["sms"] }),
      );

      const outcomes = await notificationService.notify({
        triggerEvent: "recruitment_result",
        content: "录取通知内容",
        recipientMemberIdsOverride: [recipient.id],
        // 本用例验证短信失败降级邮件，与免打扰无关；显式注入窗口外时刻使
        // 断言不受运行本测试的真实时刻影响（T34 返修）。
        now: new Date("2026-07-06T12:00:00"),
      });

      expect(smsAdapter.calls).toHaveLength(1);
      expect(emailChannel.calls).toHaveLength(1);
      expect(emailChannel.calls[0]?.body).toBe("录取通知内容"); // 入参（内容）一致
      expect(emailChannel.calls[0]?.to).toBe("recipient@example.com");

      const records = outcomes[0]?.records ?? [];
      expect(records).toHaveLength(2);
      const smsRecord = records.find((r) => r.channel === "sms");
      const emailRecord = records.find((r) => r.channel === "email");
      expect(smsRecord?.status).toBe("escalated_to_email");
      expect(emailRecord?.status).toBe("sent");
      expect(emailRecord?.fallbackFromRecordId).toBe(smsRecord?.id);
      await app.close();
    });
  });

  describe("[escalation] 超时升级（读 .env 配置）", () => {
    it("3 小时任务响应超时：超过阈值时创建 EscalationRecord 并发出通知；幂等（重复调用不重复生成）", async () => {
      process.env.NOTIFICATION_ESCALATION_HOURS = "3";
      const { app, db, escalationService } = await buildTestHarness();
      const dh = makeMember({ baseRole: "department_head" });
      db.members.push(dh);
      const task = makeTask();
      db.tasks.push(task);
      db.notificationRules.push(
        makeRule({ triggerEvent: "task_overdue", channelsInOrder: ["in_app"] }),
      );

      const fourHoursAgo = new Date(Date.now() - 4 * 60 * 60 * 1000);
      const first = await escalationService.checkAndEscalate({
        sourceType: "task_response_timeout",
        sourceTaskId: task.id,
        referenceAt: fourHoursAgo,
        escalatedToMemberId: dh.id,
      });
      expect(first).not.toBeNull();
      expect(first?.thresholdHours).toBe(3);
      expect(db.escalationRecords).toHaveLength(1);

      const second = await escalationService.checkAndEscalate({
        sourceType: "task_response_timeout",
        sourceTaskId: task.id,
        referenceAt: fourHoursAgo,
        escalatedToMemberId: dh.id,
      });
      expect(second?.id).toBe(first?.id);
      expect(db.escalationRecords).toHaveLength(1); // 幂等：未重复生成
      await app.close();
    });

    it("未超过阈值 → 不生成升级记录", async () => {
      const { app, db, escalationService } = await buildTestHarness();
      const dh = makeMember({ baseRole: "department_head" });
      db.members.push(dh);
      const task = makeTask();
      db.tasks.push(task);
      db.notificationRules.push(
        makeRule({ triggerEvent: "task_overdue", channelsInOrder: ["in_app"] }),
      );

      const oneHourAgo = new Date(Date.now() - 1 * 60 * 60 * 1000);
      const result = await escalationService.checkAndEscalate({
        sourceType: "task_response_timeout",
        sourceTaskId: task.id,
        referenceAt: oneHourAgo,
        escalatedToMemberId: dh.id,
      });
      expect(result).toBeNull();
      expect(db.escalationRecords).toHaveLength(0);
      await app.close();
    });

    // 【fin6 对接后状态说明】本测试组覆盖 `EscalationService` 自身独立的
    // "扫描 pending_review 中的双审任务"路径（`scanCreativeVideoDualReviewTimeouts()`，
    // 不经过 `ApprovalRecord`，判据是 `Task.status`/`TaskType.deliveryReviewMode`，
    // 见 `escalation.service.ts` 头部注释）。T13 合并后，`approval/` 域的
    // 48 小时超时升级扫描（`ApprovalService.scanOverdueCreativeVideoReviews()`）
    // 已完成对接——对每个真正超时且双审未齐全的候选，额外调用本文件
    // `checkAndEscalate()` 通用原语真实写入 `EscalationRecord`，见
    // `../approval/approval.spec.ts`"48 小时超时升级"用例与
    // `../task/task.spec.ts` 同名用例的锚定断言。两条路径（notification 自扫描
    // vs. approval 对接调用）复用同一条 `checkAndEscalate()` 原语与同一张
    // `EscalationRecord` 表，不是两套重复实现。
    it("48 小时创意视频双审超时：扫描 pending_review 中的双审任务生成真实 EscalationRecord", async () => {
      process.env.CREATIVE_VIDEO_REVIEW_TIMEOUT_HOURS = "48";
      const { app, db, escalationService } = await buildTestHarness();
      const dh = makeMember({ baseRole: "department_head" });
      db.members.push(dh);
      const dualReviewType = makeTaskType({
        code: "creative_video",
        deliveryReviewMode: "department_head_and_instructor_dual",
      });
      db.taskTypes.push(dualReviewType);
      const fiftyHoursAgo = new Date(Date.now() - 50 * 60 * 60 * 1000);
      const overdueTask = makeTask({
        taskTypeId: dualReviewType.id,
        status: "pending_review",
        updatedAt: fiftyHoursAgo,
      });
      db.tasks.push(overdueTask);
      db.notificationRules.push(
        makeRule({ triggerEvent: "task_review", channelsInOrder: ["in_app"] }),
      );

      const results = await escalationService.scanCreativeVideoDualReviewTimeouts(dh.id);

      expect(results).toHaveLength(1);
      expect(results[0]?.sourceType).toBe("creative_video_dual_review_timeout");
      expect(results[0]?.sourceTaskId).toBe(overdueTask.id);
      expect(results[0]?.thresholdHours).toBe(48);
      expect(results[0]?.escalatedToMemberId).toBe(dh.id);

      const persisted = db.escalationRecords.find((r) => r.sourceTaskId === overdueTask.id);
      expect(persisted).toBeDefined(); // 真实写入 EscalationRecord，而非仅返回值
      await app.close();
    });

    it("48 小时扫描：单审任务类型（非双审）不生成升级记录", async () => {
      const { app, db, escalationService } = await buildTestHarness();
      const dh = makeMember({ baseRole: "department_head" });
      db.members.push(dh);
      const soleReviewType = makeTaskType({
        code: "business_trip",
        deliveryReviewMode: "department_head_only",
      });
      db.taskTypes.push(soleReviewType);
      const fiftyHoursAgo = new Date(Date.now() - 50 * 60 * 60 * 1000);
      db.tasks.push(
        makeTask({ taskTypeId: soleReviewType.id, status: "pending_review", updatedAt: fiftyHoursAgo }),
      );

      const results = await escalationService.scanCreativeVideoDualReviewTimeouts(dh.id);
      expect(results).toHaveLength(0);
      expect(db.escalationRecords).toHaveLength(0);
      await app.close();
    });
  });

  describe("[core] 渠道候选耗尽", () => {
    it("channelsInOrder 中没有一个渠道可达 → 落一条 failed 记录留痕，不抛错中断调用方", async () => {
      const { app, db, notificationService } = await buildTestHarness();
      const recipient = makeMember(); // 无任何 ImAccountBinding
      db.members.push(recipient);
      db.notificationRules.push(
        makeRule({ triggerEvent: "handoff", channelsInOrder: ["feishu", "dingtalk", "wecom"] }),
      );

      const outcomes = await notificationService.notify({
        triggerEvent: "handoff",
        content: "接力交接",
        recipientMemberIdsOverride: [recipient.id],
        // 本用例验证渠道候选耗尽 → failed，与免打扰无关；显式注入窗口外
        // 时刻使断言不受运行本测试的真实时刻影响（T34 返修）。
        now: new Date("2026-07-06T12:00:00"),
      });

      expect(outcomes[0]?.records).toHaveLength(1);
      expect(outcomes[0]?.records[0]?.status).toBe("failed");
      expect(outcomes[0]?.records[0]?.failureReason).toBeTruthy();
      await app.close();
    });
  });

  // WIRE-IM 接线返修（AUDIT-wave9-regression.md 问题1）：证明
  // `IM_CHANNEL_REGISTRY` 真正解析到 T37 交付的 `DingtalkAdapter`/
  // `WecomAdapter` 并调用其发送路径，而非恒 `undefined` 静默跳过。
  // 写法对齐既有 feishu 场景（`recipientRoleScope 解析` 用例中
  // `feishuAdapter.calls` 断言），下同一模式验证 dingtalk/wecom。
  describe("[core] dingtalk/wecom 渠道接线（T37 适配器注册后的正例）", () => {
    it("成员绑定 dingtalk 渠道时，notify() 真实解析到 DingtalkAdapter 并调用其 sendMessage", async () => {
      const { app, db, notificationService, dingtalkAdapter, feishuAdapter, wecomAdapter } =
        await buildTestHarness();
      const recipient = makeMember();
      db.members.push(recipient);
      db.imAccountBindings.push(makeImBinding({ memberId: recipient.id, imChannel: "dingtalk" }));
      db.notificationRules.push(
        makeRule({ triggerEvent: "handoff", channelsInOrder: ["dingtalk", "in_app"] }),
      );

      const outcomes = await notificationService.notify({
        triggerEvent: "handoff",
        content: "接力交接（钉钉）",
        recipientMemberIdsOverride: [recipient.id],
        // 与免打扰无关，显式注入窗口外时刻（T34 返修同款写法）。
        now: new Date("2026-07-06T12:00:00"),
      });

      expect(outcomes[0]?.records).toHaveLength(1);
      expect(outcomes[0]?.records[0]?.channel).toBe("dingtalk");
      expect(outcomes[0]?.records[0]?.status).toBe("sent");
      expect(dingtalkAdapter.calls).toHaveLength(1);
      expect(dingtalkAdapter.calls[0]?.imUserId).toBe(
        db.imAccountBindings.find((b) => b.memberId === recipient.id)?.imUserId,
      );
      expect(dingtalkAdapter.calls[0]?.text).toBe("接力交接（钉钉）");
      // feishu/wecom 未被误触发，证明是精确路由到 dingtalk，不是广播式全渠道调用。
      expect(feishuAdapter.calls).toHaveLength(0);
      expect(wecomAdapter.calls).toHaveLength(0);
      await app.close();
    });

    it("成员绑定 wecom 渠道时，notify() 真实解析到 WecomAdapter 并调用其 sendMessage", async () => {
      const { app, db, notificationService, wecomAdapter, feishuAdapter, dingtalkAdapter } =
        await buildTestHarness();
      const recipient = makeMember();
      db.members.push(recipient);
      db.imAccountBindings.push(makeImBinding({ memberId: recipient.id, imChannel: "wecom" }));
      db.notificationRules.push(
        makeRule({ triggerEvent: "handoff", channelsInOrder: ["wecom", "in_app"] }),
      );

      const outcomes = await notificationService.notify({
        triggerEvent: "handoff",
        content: "接力交接（企微）",
        recipientMemberIdsOverride: [recipient.id],
        now: new Date("2026-07-06T12:00:00"),
      });

      expect(outcomes[0]?.records).toHaveLength(1);
      expect(outcomes[0]?.records[0]?.channel).toBe("wecom");
      expect(outcomes[0]?.records[0]?.status).toBe("sent");
      expect(wecomAdapter.calls).toHaveLength(1);
      expect(wecomAdapter.calls[0]?.imUserId).toBe(
        db.imAccountBindings.find((b) => b.memberId === recipient.id)?.imUserId,
      );
      expect(wecomAdapter.calls[0]?.text).toBe("接力交接（企微）");
      expect(feishuAdapter.calls).toHaveLength(0);
      expect(dingtalkAdapter.calls).toHaveLength(0);
      await app.close();
    });

    it("dingtalk 适配器返回 MISSING_CREDENTIALS 失败时，按该渠道 failed 记录留痕处理，而非注册表层面静默跳过", async () => {
      const { app, db, notificationService, dingtalkAdapter } = await buildTestHarness();
      // 模拟适配器侧 fail-closed（真实 DingtalkAdapter 在
      // DINGTALK_APP_KEY/DINGTALK_APP_SECRET 缺失时返回同款
      // { success: false, errorCode: "MISSING_CREDENTIALS" }，见
      // dingtalk.adapter.ts sendRaw()）。
      dingtalkAdapter.nextResult = { success: false, errorCode: "MISSING_CREDENTIALS" };
      const recipient = makeMember();
      db.members.push(recipient);
      db.imAccountBindings.push(makeImBinding({ memberId: recipient.id, imChannel: "dingtalk" }));
      db.notificationRules.push(
        makeRule({ triggerEvent: "handoff", channelsInOrder: ["dingtalk", "in_app"] }),
      );

      const outcomes = await notificationService.notify({
        triggerEvent: "handoff",
        content: "接力交接（钉钉缺凭证）",
        recipientMemberIdsOverride: [recipient.id],
        now: new Date("2026-07-06T12:00:00"),
      });

      // 适配器真的被调用过一次（证明 resolveChannelTarget 解析到了真实
      // DingtalkAdapter，不是注册表层面 undefined 恒不可达静默跳过）；
      // dispatchToRecipient 对已解析渠道的发送失败按该渠道单条 failed
      // 记录留痕处理（同 feishu 场景既有行为，channelsInOrder 后续候选
      // "in_app" 不会被二次尝试——渠道解析成功后即终止本轮派发，除
      // sms→email 显式降级为特例，见 notification.service.ts
      // dispatchToRecipient() 头部注释）。
      expect(dingtalkAdapter.calls).toHaveLength(1);
      expect(outcomes[0]?.records).toHaveLength(1);
      const dingtalkRecord = outcomes[0]?.records.find((r) => r.channel === "dingtalk");
      expect(dingtalkRecord?.status).toBe("failed");
      expect(dingtalkRecord?.failureReason).toBe("MISSING_CREDENTIALS");
      await app.close();
    });
  });
});
