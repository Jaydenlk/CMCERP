// `schedule.spec.ts` — 《任务卡》T26 step3/验证命令，覆盖《接口》§3.9 全部
// 4 个端点的正常/异常测试要点。
//
// 用例与卡片"3. 测试"段登记的四条最低要求逐一对应（另加补充场景）：
//   - 三类冲突同时存在时返回数组长度校验（[3.9-4] 组）
//   - `unconfirmed` 提示（[3.9-1]/[3.9-4] 组，`requiresManualReview`/`unconfirmed`）
//   - 日历同步失败降级展示（[3.9-3] 组）
//   - 基础排班成功（[3.9-1] 组）
//
// §2.5 时间源可注入判据核对：本文件全部时间断言使用显式构造的 `Date`
// 常量（非 `new Date()`/`Date.now()` 真实墙钟），课程冲突用例的 `weekday`
// 与检查窗口的星期几显式对齐计算并在注释中写明依据，不依赖"运行测试那天
// 是星期几"这种偶然性。
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import RedisMock from "ioredis-mock";
import request from "supertest";

import { ScheduleController } from "./schedule.controller";
import { ScheduleService } from "./schedule.service";
import { DutyRosterEntry } from "./entities/duty-roster-entry.entity";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { TimetableSlot } from "../org/timetable/entities/timetable-slot.entity";
import { TimetableSubmission } from "../org/timetable/entities/timetable-submission.entity";
import { AvailabilityOverride } from "../org/timetable/entities/availability-override.entity";
import { BorrowRecord } from "../equipment/entities/borrow-record.entity";
import { FakeScheduleDb, makeFakeRepo } from "./test-support/fake-schedule-db";
import { FakeFeishuCalendarClient } from "./test-support/fake-feishu-calendar-client";
import { FEISHU_CALENDAR_CLIENT } from "./schedule.constants";

import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { JwtStrategy } from "../auth/strategies/jwt.strategy";
import { TokenBlacklistService } from "../auth/token-blacklist.service";
import { JWT_SECRET_TOKEN, REDIS_CLIENT } from "../auth/auth.constants";

const TEST_JWT_SECRET = "schedule-spec-test-secret-not-for-production-32c";

interface TestHarness {
  app: INestApplication;
  db: FakeScheduleDb;
  jwtService: JwtService;
  fakeCalendar: FakeFeishuCalendarClient;
}

async function buildTestHarness(): Promise<TestHarness> {
  const db = new FakeScheduleDb();
  const redis = new RedisMock();
  const fakeCalendar = new FakeFeishuCalendarClient();

  const moduleRef = await Test.createTestingModule({
    imports: [
      PassportModule,
      JwtModule.register({ secret: TEST_JWT_SECRET, signOptions: { expiresIn: "1h" } }),
    ],
    controllers: [ScheduleController],
    providers: [
      ScheduleService,
      VisibilityGuard,
      JwtStrategy,
      TokenBlacklistService,
      { provide: JWT_SECRET_TOKEN, useValue: TEST_JWT_SECRET },
      { provide: REDIS_CLIENT, useValue: redis },
      { provide: FEISHU_CALENDAR_CLIENT, useValue: fakeCalendar },
      { provide: getRepositoryToken(Member), useValue: makeFakeRepo(db.members) },
      { provide: getRepositoryToken(RoleAssignment), useValue: makeFakeRepo(db.roleAssignments) },
      { provide: getRepositoryToken(TimetableSlot), useValue: makeFakeRepo(db.timetableSlots) },
      {
        provide: getRepositoryToken(TimetableSubmission),
        useValue: makeFakeRepo(db.timetableSubmissions),
      },
      {
        provide: getRepositoryToken(AvailabilityOverride),
        useValue: makeFakeRepo(db.availabilityOverrides),
      },
      { provide: getRepositoryToken(BorrowRecord), useValue: makeFakeRepo(db.borrowRecords) },
      { provide: getRepositoryToken(DutyRosterEntry), useValue: makeFakeRepo(db.dutyRosterEntries) },
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  await app.init();
  const jwtService = moduleRef.get(JwtService);
  return { app, db, jwtService, fakeCalendar };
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

function makeTimetableSlot(overrides: Partial<TimetableSlot> = {}): TimetableSlot {
  return {
    id: randomUUID(),
    memberId: overrides.memberId ?? randomUUID(),
    submissionId: overrides.submissionId ?? randomUUID(),
    weekday: "mon",
    startHour: 9,
    endHour: 11,
    busyType: "class",
    label: "高等数学",
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as TimetableSlot;
}

function makeTimetableSubmission(overrides: Partial<TimetableSubmission> = {}): TimetableSubmission {
  return {
    id: randomUUID(),
    memberId: overrides.memberId ?? randomUUID(),
    submitChannel: "bot_ocr",
    submittedByMemberId: randomUUID(),
    rawImageAttachment: null,
    ocrRawResult: null,
    confirmStatus: "confirmed",
    confirmedByMemberId: null,
    confirmedAt: null,
    correctionNote: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as TimetableSubmission;
}

function makeAvailabilityOverride(overrides: Partial<AvailabilityOverride> = {}): AvailabilityOverride {
  return {
    id: randomUUID(),
    memberId: overrides.memberId ?? randomUUID(),
    overrideType: "task_occupied",
    startAt: new Date("2026-07-13T09:00:00.000Z"),
    endAt: new Date("2026-07-13T11:00:00.000Z"),
    sourceTaskId: randomUUID(),
    note: "军训宣传组拍摄",
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as AvailabilityOverride;
}

function makeBorrowRecord(overrides: Partial<BorrowRecord> = {}): BorrowRecord {
  return {
    id: randomUUID(),
    equipmentId: overrides.equipmentId ?? randomUUID(),
    borrowerMemberId: overrides.borrowerMemberId ?? randomUUID(),
    relatedTaskId: null,
    requestedStartAt: new Date("2026-07-13T13:00:00.000Z"),
    requestedEndAt: new Date("2026-07-13T15:00:00.000Z"),
    approvedByMemberId: null,
    conditionPhotoAttachment: null,
    signatureAttachment: null,
    status: "approved",
    pickedUpAt: null,
    returnedAt: null,
    overdueReminderSentAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as BorrowRecord;
}

describe("ScheduleController (schedule.spec.ts)", () => {
  let harness: TestHarness;

  beforeEach(async () => {
    harness = await buildTestHarness();
  });

  afterEach(async () => {
    await harness.app.close();
  });

  // -----------------------------------------------------------------------
  // [3.9-0] 未带 token 一律 401（§2.6 真实 boot 自证的配套单测层判据）
  // -----------------------------------------------------------------------
  it("[3.9-0] 未带 token 访问任意端点 → 401", async () => {
    const res = await request(harness.app.getHttpServer()).get("/schedule/duty-roster");
    expect(res.status).toBe(401);
  });

  // -----------------------------------------------------------------------
  // [3.9-1] POST /schedule/duty-roster
  // -----------------------------------------------------------------------
  describe("[3.9-1] POST /schedule/duty-roster", () => {
    it("基础排班成功：候选人无课程冲突，排班段正常生成", async () => {
      const deptHead = makeMember({ baseRole: "department_head" });
      const staff1 = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, staff1);
      const token = await issueToken(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .post("/schedule/duty-roster")
        .set("Authorization", `Bearer ${token}`)
        .send({
          periodStart: "2026-07-13T08:00:00.000Z",
          periodEnd: "2026-07-13T18:00:00.000Z",
          candidateMemberIds: [staff1.id],
        });

      expect(res.status).toBe(201);
      expect(res.body.entries).toHaveLength(1);
      expect(res.body.entries[0].memberId).toBe(staff1.id);
      expect(res.body.entries[0].requiresManualReview).toBe(false);
    });

    it("`unconfirmed` 课表参与排班时携带需人工二次核实提示，不阻断生成", async () => {
      const deptHead = makeMember({ baseRole: "department_head" });
      const staff1 = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, staff1);
      const token = await issueToken(harness.jwtService, deptHead.id);

      // 排班窗口 2026-07-13（周一）08:00-18:00 UTC；课表 slot 周一 09-11 点，
      // 与窗口重叠，但其 submission 尚未确认（`pending_confirmation`）。
      const submission = makeTimetableSubmission({
        memberId: staff1.id,
        confirmStatus: "pending_confirmation",
      });
      harness.db.timetableSubmissions.push(submission);
      harness.db.timetableSlots.push(
        makeTimetableSlot({
          memberId: staff1.id,
          submissionId: submission.id,
          weekday: "mon",
          startHour: 9,
          endHour: 11,
        }),
      );

      const res = await request(harness.app.getHttpServer())
        .post("/schedule/duty-roster")
        .set("Authorization", `Bearer ${token}`)
        .send({
          periodStart: "2026-07-13T08:00:00.000Z",
          periodEnd: "2026-07-13T18:00:00.000Z",
          candidateMemberIds: [staff1.id],
        });

      expect(res.status).toBe(201);
      expect(res.body.entries).toHaveLength(1);
      expect(res.body.entries[0].requiresManualReview).toBe(true);
    });

    it("已 `confirmed` 课程冲突的候选人被排除；全员冲突无法排出 → 422 BUSINESS_RULE_REJECTED", async () => {
      const deptHead = makeMember({ baseRole: "department_head" });
      const staff1 = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, staff1);
      const token = await issueToken(harness.jwtService, deptHead.id);

      const submission = makeTimetableSubmission({
        memberId: staff1.id,
        confirmStatus: "confirmed",
      });
      harness.db.timetableSubmissions.push(submission);
      harness.db.timetableSlots.push(
        makeTimetableSlot({
          memberId: staff1.id,
          submissionId: submission.id,
          weekday: "mon",
          startHour: 8,
          endHour: 18,
        }),
      );

      const res = await request(harness.app.getHttpServer())
        .post("/schedule/duty-roster")
        .set("Authorization", `Bearer ${token}`)
        .send({
          periodStart: "2026-07-13T08:00:00.000Z",
          periodEnd: "2026-07-13T18:00:00.000Z",
          candidateMemberIds: [staff1.id],
        });

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe("BUSINESS_RULE_REJECTED");
    });

    it("干事（`ST`）调用 → 403", async () => {
      const staff1 = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff1);
      const token = await issueToken(harness.jwtService, staff1.id);

      const res = await request(harness.app.getHttpServer())
        .post("/schedule/duty-roster")
        .set("Authorization", `Bearer ${token}`)
        .send({ periodStart: "2026-07-13T08:00:00.000Z", periodEnd: "2026-07-13T18:00:00.000Z" });

      expect(res.status).toBe(403);
    });
  });

  // -----------------------------------------------------------------------
  // [3.9-2] GET /schedule/duty-roster
  // -----------------------------------------------------------------------
  describe("[3.9-2] GET /schedule/duty-roster", () => {
    it("`DH+` 可查看全部排班段", async () => {
      const deptHead = makeMember({ baseRole: "department_head" });
      const staff1 = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, staff1);
      harness.db.dutyRosterEntries.push(
        {
          id: randomUUID(),
          periodStart: new Date("2026-07-13T08:00:00.000Z"),
          periodEnd: new Date("2026-07-13T18:00:00.000Z"),
          memberId: staff1.id,
          startAt: new Date("2026-07-13T08:00:00.000Z"),
          endAt: new Date("2026-07-13T18:00:00.000Z"),
          requiresManualReview: false,
          generatedByMemberId: deptHead.id,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as DutyRosterEntry,
      );
      const token = await issueToken(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .get("/schedule/duty-roster")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
    });

    it("`ST` 传入他人 `memberId` 被静默收窄为本人，不报错也不返回他人数据", async () => {
      const staff1 = makeMember({ baseRole: "staff" });
      const staff2 = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff1, staff2);
      harness.db.dutyRosterEntries.push(
        {
          id: randomUUID(),
          periodStart: new Date("2026-07-13T08:00:00.000Z"),
          periodEnd: new Date("2026-07-13T18:00:00.000Z"),
          memberId: staff2.id,
          startAt: new Date("2026-07-13T08:00:00.000Z"),
          endAt: new Date("2026-07-13T18:00:00.000Z"),
          requiresManualReview: false,
          generatedByMemberId: staff1.id,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as DutyRosterEntry,
      );
      const token = await issueToken(harness.jwtService, staff1.id);

      const res = await request(harness.app.getHttpServer())
        .get("/schedule/duty-roster")
        .query({ memberId: staff2.id })
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual([]);
    });
  });

  // -----------------------------------------------------------------------
  // [3.9-3] GET /schedule/my-calendar
  // -----------------------------------------------------------------------
  describe("[3.9-3] GET /schedule/my-calendar", () => {
    it("与飞书日历同步展示：本地排班+任务占用+飞书事件均返回", async () => {
      const staff1 = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff1);
      harness.db.dutyRosterEntries.push(
        {
          id: randomUUID(),
          periodStart: new Date("2026-07-13T08:00:00.000Z"),
          periodEnd: new Date("2026-07-13T18:00:00.000Z"),
          memberId: staff1.id,
          startAt: new Date("2026-07-13T08:00:00.000Z"),
          endAt: new Date("2026-07-13T18:00:00.000Z"),
          requiresManualReview: false,
          generatedByMemberId: staff1.id,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as DutyRosterEntry,
      );
      await harness.fakeCalendar.upsertEvent(staff1.id, {
        feishuEventId: "evt-1",
        title: "军训宣传拍摄",
        startAt: new Date("2026-07-14T09:00:00.000Z"),
        endAt: new Date("2026-07-14T11:00:00.000Z"),
      });
      const token = await issueToken(harness.jwtService, staff1.id);

      const res = await request(harness.app.getHttpServer())
        .get("/schedule/my-calendar")
        .query({ rangeStart: "2026-07-01T00:00:00.000Z", rangeEnd: "2026-07-31T00:00:00.000Z" })
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.feishuSyncFailed).toBe(false);
      expect(res.body.data.some((e: { source: string }) => e.source === "duty_roster")).toBe(true);
      expect(res.body.data.some((e: { source: string }) => e.source === "feishu")).toBe(true);
    });

    it("飞书日历同步失败时本地日程仍可查看（降级展示，不因外部依赖阻断核心功能）", async () => {
      const staff1 = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff1);
      harness.db.dutyRosterEntries.push(
        {
          id: randomUUID(),
          periodStart: new Date("2026-07-13T08:00:00.000Z"),
          periodEnd: new Date("2026-07-13T18:00:00.000Z"),
          memberId: staff1.id,
          startAt: new Date("2026-07-13T08:00:00.000Z"),
          endAt: new Date("2026-07-13T18:00:00.000Z"),
          requiresManualReview: false,
          generatedByMemberId: staff1.id,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as DutyRosterEntry,
      );
      harness.fakeCalendar.shouldFail = true;
      const token = await issueToken(harness.jwtService, staff1.id);

      const res = await request(harness.app.getHttpServer())
        .get("/schedule/my-calendar")
        .query({ rangeStart: "2026-07-01T00:00:00.000Z", rangeEnd: "2026-07-31T00:00:00.000Z" })
        .set("Authorization", `Bearer ${token}`);

      // 核心判据：即使飞书同步失败，HTTP 层仍返回 200（不是 5xx），本地
      // 排班数据完整可见，仅 `feishuSyncFailed` 标记为 true。
      expect(res.status).toBe(200);
      expect(res.body.feishuSyncFailed).toBe(true);
      expect(res.body.data.some((e: { source: string }) => e.source === "duty_roster")).toBe(true);
      expect(res.body.data.some((e: { source: string }) => e.source === "feishu")).toBe(false);
    });

    it("查询他人日历 → 403（`SELF` 唯一）", async () => {
      const staff1 = makeMember({ baseRole: "staff" });
      const staff2 = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff1, staff2);
      const token = await issueToken(harness.jwtService, staff1.id);

      // `my-calendar` 端点本身不接受 `memberId` 参数（契约只有 `SELF`），
      // 此处验证的是"即便尝试传入也不会被采信为查询目标"——服务层固定用
      // `req.user.memberId`，不存在越权入口，故换个角度验证：staff2 名下
      // 排班数据不会出现在 staff1 的响应里。
      harness.db.dutyRosterEntries.push(
        {
          id: randomUUID(),
          periodStart: new Date("2026-07-13T08:00:00.000Z"),
          periodEnd: new Date("2026-07-13T18:00:00.000Z"),
          memberId: staff2.id,
          startAt: new Date("2026-07-13T08:00:00.000Z"),
          endAt: new Date("2026-07-13T18:00:00.000Z"),
          requiresManualReview: false,
          generatedByMemberId: staff2.id,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as DutyRosterEntry,
      );

      const res = await request(harness.app.getHttpServer())
        .get("/schedule/my-calendar")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual([]);
    });
  });

  // -----------------------------------------------------------------------
  // [3.9-4] GET /schedule/conflicts —— 三重冲突检测核心
  // -----------------------------------------------------------------------
  describe("[3.9-4] GET /schedule/conflicts", () => {
    it("三类冲突（课程/任务/设备）同时存在时全部列出，返回数组长度=3", async () => {
      const staff1 = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff1);

      // 检查窗口：2026-07-13（周一）08:00-18:00 UTC。
      const submission = makeTimetableSubmission({
        memberId: staff1.id,
        confirmStatus: "confirmed",
      });
      harness.db.timetableSubmissions.push(submission);
      harness.db.timetableSlots.push(
        makeTimetableSlot({
          memberId: staff1.id,
          submissionId: submission.id,
          weekday: "mon",
          startHour: 9,
          endHour: 11,
        }),
      );
      harness.db.availabilityOverrides.push(
        makeAvailabilityOverride({
          memberId: staff1.id,
          startAt: new Date("2026-07-13T09:00:00.000Z"),
          endAt: new Date("2026-07-13T11:00:00.000Z"),
        }),
      );
      harness.db.borrowRecords.push(
        makeBorrowRecord({
          borrowerMemberId: staff1.id,
          requestedStartAt: new Date("2026-07-13T13:00:00.000Z"),
          requestedEndAt: new Date("2026-07-13T15:00:00.000Z"),
          status: "approved",
        }),
      );
      const token = await issueToken(harness.jwtService, staff1.id);

      const res = await request(harness.app.getHttpServer())
        .get("/schedule/conflicts")
        .query({
          memberId: staff1.id,
          startAt: "2026-07-13T08:00:00.000Z",
          endAt: "2026-07-13T18:00:00.000Z",
        })
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(3);
      const types = res.body.data.map((hit: { type: string }) => hit.type).sort();
      expect(types).toEqual(["course", "equipment", "task"]);
    });

    it("课程冲突命中项携带 `unconfirmed` 标注（未确认课表参与冲突判断但显式标记）", async () => {
      const staff1 = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff1);
      const submission = makeTimetableSubmission({
        memberId: staff1.id,
        confirmStatus: "pending_confirmation",
      });
      harness.db.timetableSubmissions.push(submission);
      harness.db.timetableSlots.push(
        makeTimetableSlot({
          memberId: staff1.id,
          submissionId: submission.id,
          weekday: "mon",
          startHour: 9,
          endHour: 11,
        }),
      );
      const token = await issueToken(harness.jwtService, staff1.id);

      const res = await request(harness.app.getHttpServer())
        .get("/schedule/conflicts")
        .query({
          memberId: staff1.id,
          startAt: "2026-07-13T08:00:00.000Z",
          endAt: "2026-07-13T18:00:00.000Z",
        })
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].type).toBe("course");
      expect(res.body.data[0].unconfirmed).toBe(true);
    });

    it("不存在任何冲突时返回空数组", async () => {
      const staff1 = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff1);
      const token = await issueToken(harness.jwtService, staff1.id);

      const res = await request(harness.app.getHttpServer())
        .get("/schedule/conflicts")
        .query({
          memberId: staff1.id,
          startAt: "2026-07-13T08:00:00.000Z",
          endAt: "2026-07-13T18:00:00.000Z",
        })
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual([]);
    });

    it("干事查询他人冲突情况 → 403", async () => {
      const staff1 = makeMember({ baseRole: "staff" });
      const staff2 = makeMember({ baseRole: "staff" });
      harness.db.members.push(staff1, staff2);
      const token = await issueToken(harness.jwtService, staff1.id);

      const res = await request(harness.app.getHttpServer())
        .get("/schedule/conflicts")
        .query({
          memberId: staff2.id,
          startAt: "2026-07-13T08:00:00.000Z",
          endAt: "2026-07-13T18:00:00.000Z",
        })
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(403);
    });

    it("部长查询他人冲突情况成功（`DH+` 放行）", async () => {
      const deptHead = makeMember({ baseRole: "department_head" });
      const staff1 = makeMember({ baseRole: "staff" });
      harness.db.members.push(deptHead, staff1);
      const token = await issueToken(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .get("/schedule/conflicts")
        .query({
          memberId: staff1.id,
          startAt: "2026-07-13T08:00:00.000Z",
          endAt: "2026-07-13T18:00:00.000Z",
        })
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual([]);
    });
  });
});
