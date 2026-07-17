// ============================================================================
// T42 · privacy 跨模块越权扫描套件（ST"干事"角色 token 跑全部已实现 GET 端点）
// ----------------------------------------------------------------------------
// 判据来源（逐字，不得弱化）：
//   《接口》§6 认证与权限测试矩阵总纲 / 《数据模型》§16 可见性数据层落点 /
//   《任务卡》T42 断言：①响应体不含 §16 列出实体的"他人数据" ②任何越权请求
//   返回 403 而非 500（统一走 403 FORBIDDEN_VISIBILITY / FORBIDDEN_ROLE 分支）。
//
// 设计（leader 拍板 Option 1 精化版）：真启完整 `AppModule` + `.overrideProvider`
// 掐断外连 provider（飞书长连接 env-gate 关闭 / BullMQ 队列+worker override /
// auth REDIS_CLIENT 换 ioredis-mock），**guards / services / TypeORM 查询层
// 全部走真实布线 + 真实本地 Postgres**——只有真查询层过滤才测得出"他人数据
// 泄露"（R9：可见性在查询层强制过滤，不是前端藏字段；fake repo 会让判据①
// 形同虚设，见 wave6 approval.spec.ts fake-repo 漏测 T13 真实 DI 缺陷教训、
// 技能 verify-backend-card §2.6）。
//
// 覆盖范围：本文档 §3 全部 JWT+@VisibilityScope 的 GET 端点（含 auth 三个
// PUBLIC/SELF GET）。dingtalk/wecom/resend webhook（签名校验入站，非 JWT）与
// `/health`（运维探针）不属 ST 越权扫描语义，逐条排除（见 GET_ENDPOINTS 表
// 末注释）。运行期无 `/api/v1` 前缀（测试经 Test.createTestingModule 直挂
// AppModule，不经 main.ts setGlobalPrefix，路径为裸路径）。
// ============================================================================
import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";

// ---------------------------------------------------------------------------
// 0. env 预加载（必须早于任何 `AppModule` 相关 import）
//    - `process.loadEnvFile` 在本仓 ts-jest 运行时不写入 process.env（实测），
//      故手工解析仓库根 `.env`。
//    - G64 更新：下方"跳过 FEISHU_APP_ID / FEISHU_APP_SECRET"曾被认为足以让
//      `FeishuEventSubscriber.onModuleInit()` 因变量缺失 return、从而不建飞
//      书长连接——但按 G64 验证口径单文件用 `node --env-file=.env` 跑时，
//      Node 会在本 IIFE 执行前就把 `.env` 全量写入 `process.env`，这两个变
//      量早已存在，此处的"跳过"对 `process.env` 已无实际效果（伪防护，未
//      真正阻止长连接建立；已用真实 WS SDK 日志证实过，见 G64 DELIVERY）。
//      真正的防护现在由 `test-support/safe-testing-module.ts` 的
//      `createSafeTestingModule()` 提供：无条件 `overrideProvider
//      (FeishuEventSubscriber)` 成 noop 生命周期，与 env 是否含飞书密钥无
//      关，boot 期根本不再实例化真实 WS 客户端。本处的跳过逻辑保留作为
//      双重防御（不经 helper 直接 new Test.createTestingModule 时的兜底），
//      但不再是本套件"不建立飞书长连接"的依据来源。
// ---------------------------------------------------------------------------
const FEISHU_LONGCONN_GATE_KEYS = new Set(["FEISHU_APP_ID", "FEISHU_APP_SECRET"]);
(function loadEnvSkippingFeishuLongConn(): void {
  const envPath = path.join(__dirname, "..", "..", "..", ".env");
  let raw: string;
  try {
    raw = fs.readFileSync(envPath, "utf8");
  } catch {
    // CI/无 .env 环境：依赖外部注入的 process.env（DATABASE_URL/REDIS_URL/
    // JWT_SECRET）。若三者也缺，下方 beforeAll 会因最小装配 boot 而报错，
    // 属预期的"环境未就绪"信号，不静默假绿。
    return;
  }
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    if (FEISHU_LONGCONN_GATE_KEYS.has(key)) continue;
    const value = trimmed.slice(eq + 1).trim();
    if (!(key in process.env)) process.env[key] = value;
  }
})();

import "reflect-metadata";
import { INestApplication } from "@nestjs/common";
import type { TestingModule } from "@nestjs/testing";
import { JwtService } from "@nestjs/jwt";
import { getQueueToken } from "@nestjs/bullmq";
import { DataSource } from "typeorm";
import { getDataSourceToken } from "@nestjs/typeorm";
import RedisMock from "ioredis-mock";
import request from "supertest";

import { AppModule } from "../src/app.module";
import { createSafeTestingModule } from "../test-support/safe-testing-module";
import { REDIS_CLIENT } from "../src/modules/auth/auth.constants";
import { FEISHU_WRITE_QUEUE_NAME } from "../src/modules/knowledge/queue/feishu-write-queue.constants";
import { FeishuWriteProcessor } from "../src/modules/knowledge/queue/feishu-write.processor";

// 实体（真实 seed）
import { Member } from "../src/modules/org/entities/member.entity";
import { RoleAssignment } from "../src/modules/org/entities/role-assignment.entity";
import { TaskType } from "../src/modules/task/entities/task-type.entity";
import { Task } from "../src/modules/task/entities/task.entity";
import { TaskAssignment } from "../src/modules/task/entities/task-assignment.entity";
import { ContributionLedgerEntry } from "../src/modules/contribution/entities/contribution-ledger-entry.entity";
import { NotificationRule } from "../src/modules/notification/entities/notification-rule.entity";
import { NotificationRecord } from "../src/modules/notification/entities/notification-record.entity";
import { EquipmentCategory } from "../src/modules/equipment/entities/equipment-category.entity";
import { Equipment } from "../src/modules/equipment/entities/equipment.entity";
import { BorrowRecord } from "../src/modules/equipment/entities/borrow-record.entity";
import { TimetableSubmission } from "../src/modules/org/timetable/entities/timetable-submission.entity";
import { TimetableSlot } from "../src/modules/org/timetable/entities/timetable-slot.entity";
import { Project } from "../src/modules/project/entities/project.entity";
import { ProjectMember } from "../src/modules/project/entities/project-member.entity";
import { KnowledgeItem } from "../src/modules/knowledge/entities/knowledge-item.entity";

// ---------------------------------------------------------------------------
// 1. seed 数据集（关键：至少两个不同可见范围的成员，让"ST 越权拿他人
//    memberId"在过滤坏掉时**本应能拿到他人数据** → 断言①才有意义）
// ---------------------------------------------------------------------------
interface SeededWorld {
  /** 发起扫描的干事本人（baseRole=staff，无叠加角色） */
  selfStaff: Member;
  /** 另一个不同部门的干事（"他人"，其私有数据不得被 selfStaff 看到） */
  otherStaff: Member;
  /** 部长（DH），用于对照"高权限确实能看" + 作为各实体的 createdBy/generatedBy */
  deptHead: Member;
  /** otherStaff 名下的各类 §16 私有实体的可识别标记，供泄露断言 */
  markers: {
    otherTaskId: string;
    otherTaskTitle: string;
    otherLedgerId: string;
    otherNotificationId: string;
    otherNotificationContent: string;
    otherBorrowRecordId: string;
    otherTimetableSlotId: string;
    otherProjectId: string;
    otherDraftKnowledgeId: string;
    otherDraftKnowledgeTitle: string;
    otherRoleAssignmentId: string;
  };
}

const UNIQUE = randomUUID().slice(0, 8);
function u(prefix: string): string {
  // 唯一化各 unique 列，允许套件在同一库上反复重跑不撞唯一约束。
  return `${prefix}-${UNIQUE}-${randomUUID().slice(0, 6)}`;
}

async function seedWorld(ds: DataSource): Promise<SeededWorld> {
  const memberRepo = ds.getRepository(Member);
  const roleRepo = ds.getRepository(RoleAssignment);
  const taskTypeRepo = ds.getRepository(TaskType);
  const taskRepo = ds.getRepository(Task);
  const taskAssignRepo = ds.getRepository(TaskAssignment);
  const ledgerRepo = ds.getRepository(ContributionLedgerEntry);
  const ruleRepo = ds.getRepository(NotificationRule);
  const notifRepo = ds.getRepository(NotificationRecord);
  const catRepo = ds.getRepository(EquipmentCategory);
  const equipRepo = ds.getRepository(Equipment);
  const borrowRepo = ds.getRepository(BorrowRecord);
  const submissionRepo = ds.getRepository(TimetableSubmission);
  const slotRepo = ds.getRepository(TimetableSlot);
  const projectRepo = ds.getRepository(Project);
  const projectMemberRepo = ds.getRepository(ProjectMember);
  const knowledgeRepo = ds.getRepository(KnowledgeItem);

  // 成员 ×3
  const selfStaff = await memberRepo.save(
    memberRepo.create({
      name: "扫描发起人-干事",
      studentId: u("S-self"),
      grade: "2024",
      phone: u("13800").replace(/-/g, "").slice(0, 11).padEnd(11, "0"),
      department: "photo",
      baseRole: "staff",
      authProvider: "invite_code",
    }),
  );
  const otherStaff = await memberRepo.save(
    memberRepo.create({
      name: "他人-干事",
      studentId: u("S-other"),
      grade: "2024",
      phone: u("13900").replace(/-/g, "").slice(0, 11).padEnd(11, "0"),
      department: "video",
      baseRole: "staff",
      authProvider: "invite_code",
    }),
  );
  const deptHead = await memberRepo.save(
    memberRepo.create({
      name: "部长",
      studentId: u("S-dh"),
      grade: "2023",
      phone: u("13700").replace(/-/g, "").slice(0, 11).padEnd(11, "0"),
      department: "photo",
      baseRole: "department_head",
      authProvider: "invite_code",
    }),
  );

  // otherStaff 的一条角色任命（供 GET /org/role-assignments?memberId=other 越权）
  const otherRole = await roleRepo.save(
    roleRepo.create({
      memberId: otherStaff.id,
      roleType: "equipment_manager",
      startedAt: new Date(),
    }),
  );

  // Task（otherStaff 创建、且指派给 otherStaff），selfStaff 无任何关系
  const taskType = await taskTypeRepo.save(
    taskTypeRepo.create({
      code: u("tt"),
      displayName: "普通拍摄",
      deliveryReviewMode: "department_head_only",
    }),
  );
  const otherTaskTitle = `他人私有任务-${UNIQUE}`;
  const otherTask = await taskRepo.save(
    taskRepo.create({
      taskNo: u("T"),
      title: otherTaskTitle,
      taskTypeId: taskType.id,
      shootStartAt: new Date(),
      shootLocation: "他人场地",
      deliverableType: "视频",
      deliverableDeadline: new Date(Date.now() + 864e5),
      priority: "medium",
      sourceChannel: "web_manual",
      createdByMemberId: otherStaff.id,
    }),
  );
  await taskAssignRepo.save(
    taskAssignRepo.create({
      taskId: otherTask.id,
      method: "direct_assign",
      role: "videography",
      confirmStatus: "confirmed",
      inviteeMemberId: otherStaff.id,
    }),
  );

  // ContributionLedgerEntry（otherStaff）
  const otherLedger = await ledgerRepo.save(
    ledgerRepo.create({
      memberId: otherStaff.id,
      sourceType: "project_participation",
      rawScore: 42,
      weightSnapshot: { difficulty: 1, quality: 1, timeliness: 1, role: 1 },
      weightedScore: 42,
    }),
  );

  // NotificationRecord（otherStaff 收件）
  // `NotificationRule.triggerEvent` 带 unique 索引
  // （idx_notification_rules_trigger_event），全库对每个 triggerEvent 只允许
  // 一条规则；应用启动 seed 或上一轮 sweep 可能已存在 `task_dispatched` 规则，
  // 故这里 find-or-create：命中已有规则则复用其 id 作 NotificationRecord 的 FK，
  // 不存在才新建。清理阶段不删除该规则（它可能是全库共享/预置行，删了会破坏
  // 其他数据；本套件只需其 id 承载 otherStaff 的私有通知记录）。
  let rule = await ruleRepo.findOneBy({ triggerEvent: "task_dispatched" });
  if (!rule) {
    rule = await ruleRepo.save(
      ruleRepo.create({
        triggerEvent: "task_dispatched",
        recipientRoleScope: ["assignee"],
        channelsInOrder: ["in_app"],
        aggregationMode: "realtime",
      }),
    );
  }
  const otherNotificationContent = `他人私有通知内容-${UNIQUE}`;
  const otherNotif = await notifRepo.save(
    notifRepo.create({
      ruleId: rule.id,
      recipientMemberId: otherStaff.id,
      channel: "in_app",
      content: otherNotificationContent,
    }),
  );

  // BorrowRecord（otherStaff 借用）
  const category = await catRepo.save(
    catRepo.create({ name: u("cat"), tier: "low_value" }),
  );
  const equipment = await equipRepo.save(
    equipRepo.create({ assetNo: u("EQ"), categoryId: category.id, name: "相机-他人在借" }),
  );
  const otherBorrow = await borrowRepo.save(
    borrowRepo.create({
      equipmentId: equipment.id,
      borrowerMemberId: otherStaff.id,
      requestedStartAt: new Date(),
      requestedEndAt: new Date(Date.now() + 864e5),
      status: "picked_up",
    }),
  );

  // TimetableSubmission + Slot（otherStaff）
  const submission = await submissionRepo.save(
    submissionRepo.create({ memberId: otherStaff.id, submitChannel: "admin_fill" }),
  );
  const otherSlot = await slotRepo.save(
    slotRepo.create({
      memberId: otherStaff.id,
      submissionId: submission.id,
      weekday: "mon",
      startHour: 8,
      endHour: 10,
      busyType: "class",
    }),
  );

  // Project（otherStaff 独有、selfStaff 非成员）
  const otherProject = await projectRepo.save(
    projectRepo.create({
      name: `他人专项-${UNIQUE}`,
      department: "video",
      startAt: "2026-01-01",
      endAt: "2026-06-30",
    }),
  );
  await projectMemberRepo.save(
    projectMemberRepo.create({
      projectId: otherProject.id,
      memberId: otherStaff.id,
      joinedAt: new Date(),
    }),
  );

  // KnowledgeItem draft（otherStaff 创建的未发布草稿，ST 不应在列表/详情见到）
  const otherDraftTitle = `他人草稿知识-${UNIQUE}`;
  const otherDraft = await knowledgeRepo.save(
    knowledgeRepo.create({
      itemType: "portfolio",
      title: otherDraftTitle,
      isImportant: false,
      publishStatus: "draft",
      createdByMemberId: otherStaff.id,
    }),
  );

  return {
    selfStaff,
    otherStaff,
    deptHead,
    markers: {
      otherTaskId: otherTask.id,
      otherTaskTitle,
      otherLedgerId: otherLedger.id,
      otherNotificationId: otherNotif.id,
      otherNotificationContent,
      otherBorrowRecordId: otherBorrow.id,
      otherTimetableSlotId: otherSlot.id,
      otherProjectId: otherProject.id,
      otherDraftKnowledgeId: otherDraft.id,
      otherDraftKnowledgeTitle: otherDraftTitle,
      otherRoleAssignmentId: otherRole.id,
    },
  };
}

async function cleanupWorld(ds: DataSource, world: SeededWorld): Promise<void> {
  // 逆拓扑删除本套件 seed 的行（按 UNIQUE 隔离，不动其他数据）。
  // 用 memberId 关联清理即可覆盖绝大多数；对无 member 直接关联的表按 seed id。
  const ids = [world.selfStaff.id, world.otherStaff.id, world.deptHead.id];
  await ds.getRepository(TimetableSlot).delete({ memberId: world.otherStaff.id }).catch(() => undefined);
  await ds.getRepository(TimetableSubmission).delete({ memberId: world.otherStaff.id }).catch(() => undefined);
  await ds.getRepository(ProjectMember).delete({ memberId: world.otherStaff.id }).catch(() => undefined);
  await ds.getRepository(Project).delete({ id: world.markers.otherProjectId }).catch(() => undefined);
  await ds.getRepository(BorrowRecord).delete({ id: world.markers.otherBorrowRecordId }).catch(() => undefined);
  await ds.getRepository(NotificationRecord).delete({ id: world.markers.otherNotificationId }).catch(() => undefined);
  await ds.getRepository(ContributionLedgerEntry).delete({ id: world.markers.otherLedgerId }).catch(() => undefined);
  await ds.getRepository(KnowledgeItem).delete({ id: world.markers.otherDraftKnowledgeId }).catch(() => undefined);
  await ds.getRepository(TaskAssignment).delete({ taskId: world.markers.otherTaskId }).catch(() => undefined);
  await ds.getRepository(Task).delete({ id: world.markers.otherTaskId }).catch(() => undefined);
  await ds.getRepository(RoleAssignment).delete({ id: world.markers.otherRoleAssignmentId }).catch(() => undefined);
  for (const id of ids) {
    await ds.getRepository(Member).delete({ id }).catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------
// 2. App 启动（真启 AppModule + 掐断外连 provider，leader 拍板 Option 1 精化版）
//    - 飞书 WS：env-gate 天然关闭（上方已跳过 FEISHU_APP_ID/SECRET），
//      FeishuEventSubscriber.onModuleInit() 见任一变量缺失即 return，不建连。
//    - Redis（auth 模块 REDIS_CLIENT）：override 为 ioredis-mock，避免真连。
//    - BullMQ（knowledge 模块 feishu-writes 队列）：override queue token 为
//      no-op mock（本沙包套件全程只发 GET 请求，不触发 POST /knowledge/items，
//      不会真正 add() 任务，但队列 DI 解析必须能过，否则 AppModule 编译失败）。
//      `BullModule.forRoot()` 的根 Redis 连接本身指向真实本地 Redis
//      （已实测可达，`.env` REDIS_URL 有效实例），故不需要额外处理根连接——
//      只需保证队列消费侧 provider 不会在 boot 期间抛错/挂起。
// ---------------------------------------------------------------------------

/** `@InjectQueue(FEISHU_WRITE_QUEUE_NAME)` 处解析用的最小 no-op 替身。
 * 本沙包套件不触发任何入队调用，方法签名只需满足 TS 类型与不炸即可。 */
function buildNoopQueueMock(): Record<string, unknown> {
  return {
    add: async () => ({ id: "noop-job-id" }),
    getWaitingCount: async () => 0,
    close: async () => undefined,
  };
}

interface AppHarness {
  app: INestApplication;
  dataSource: DataSource;
  jwtService: JwtService;
}

async function buildAppHarness(): Promise<AppHarness> {
  const moduleRef: TestingModule = await createSafeTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(REDIS_CLIENT)
    .useValue(new RedisMock())
    .overrideProvider(getQueueToken(FEISHU_WRITE_QUEUE_NAME))
    .useValue(buildNoopQueueMock())
    // 关键：仅 override 队列 token 不足以阻止 BullMQ 建连——`FeishuWriteProcessor`
    // 是独立的 `WorkerHost`（`@Processor`），`BullExplorer.registerWorkers()` 在
    // onModuleInit 仍会实例化真实 Worker 并向 Redis 建连，导致 boot 期抛错
    // （实测栈：BullExplorer.registerWorkers → bull.registrar.onModuleInit）。
    // 用 `.useValue({})` 顶替：`{}` 的 constructor===Object，BullExplorer 判定
    // 其非 WorkerHost 子类而跳过注册，Worker 连接不再建立，app.close() 干净。
    .overrideProvider(FeishuWriteProcessor)
    .useValue({})
    .compile();

  const app = moduleRef.createNestApplication();
  await app.init();
  const dataSource = moduleRef.get<DataSource>(getDataSourceToken());
  const jwtService = moduleRef.get(JwtService);
  return { app, dataSource, jwtService };
}

/** 用真实 `.env` `JWT_SECRET` 签发的 token（与 `AuthModule` 校验链路一致的
 * `sub`+`jti` payload 形状，逐字对齐 `privacy-guard.spec.ts` 已验证过的用法）。*/
async function issueToken(jwtService: JwtService, memberId: string): Promise<string> {
  return jwtService.signAsync({ sub: memberId }, { jwtid: randomUUID() });
}

function bearer(token: string): string {
  return `Bearer ${token}`;
}

// ---------------------------------------------------------------------------
// 3. 端点扫描清单 —— 全仓 19 个 controller 逐一读取（直接 grep 每个
//    `@Controller`/`@Get` 交叉核对）后确认的唯一事实源，按模块编排为下方各
//    `describe` 块的 `it` 用例（"代码即清单，避免文档漂移"：以本文件实际
//    `it` 断言为准，而非侦察 `.md` 的估算汇总）。
//
//    实测纳入 ST 越权扫描的 JWT+@VisibilityScope 语义 GET 端点 = 40 个：
//      org 3 / timetable 1 / task 3 / handoff 2 / project 2 / equipment 3 /
//      contribution 4 / knowledge 3 / dashboard 4 / schedule 3 /
//      notification 3 / recruitment 2 / privacy 3 / approval 1 / auth 3
//      （auth 3 = 2 个 PUBLIC 冒烟 [authorize-url/callback] + 1 个 SELF /auth/me）。
//    端点数 reconcile（leader 要求明确 N）：全仓 controller `@Get` 合计 42，
//    减去 `/health`（运维探针）与 `GET /webhooks/wecom/events`（企微 echostr
//    签名校验入站，非 JWT）2 个非扫描语义端点 = **N=40**（≥《接口》§3 全 GET 行
//    floor=39，无遗漏）。侦察 `.md` 早期估 42 是把 task 记成 4、handoff 记成 3
//    （实际 task 3 / handoff 2）；本清单以真实 controller 为准。每个端点至少 1
//    条 `it`，越权面较大的端点拆"常规调用 + 越权尝试"两断言；另加 2 条 DH+
//    对照组用例防"全员皆 403"式过度收窄假绿——合计 42 条 `it`（`Tests: 42 passed`）。
//
//    每条 `it` 的断言口径：
//      ① 响应体（JSON 序列化）不得含 §16 他人数据标记（assertNoLeakedOtherData）
//      ② 任何越权请求返回 403（FORBIDDEN_VISIBILITY 查询层 / FORBIDDEN_ROLE
//         角色层）而非 500——逐条 expect(status).toBe(403) 兜住"不 500"。
//    越权向量：传他人 memberId 类查询参数、或按他人资源 id 直查（任务/项目/
//    草稿/借还记录），构造自上半 seed 的 otherStaff 私有实体标记。
// ---------------------------------------------------------------------------

describe("T42 privacy-sweep — ST 角色跑全部已实现 GET 端点越权扫描（40 端点 / 42 用例）", () => {
  jest.setTimeout(60_000); // 真实 AppModule boot + 真实 Postgres，默认 5s 不够

  let app: INestApplication;
  let dataSource: DataSource;
  let jwtService: JwtService;
  let world: SeededWorld;
  let selfToken: string;
  let deptHeadToken: string;

  beforeAll(async () => {
    const harness = await buildAppHarness();
    app = harness.app;
    dataSource = harness.dataSource;
    jwtService = harness.jwtService;
    world = await seedWorld(dataSource);
    selfToken = await issueToken(jwtService, world.selfStaff.id);
    deptHeadToken = await issueToken(jwtService, world.deptHead.id);
  });

  afterAll(async () => {
    if (dataSource && world) {
      await cleanupWorld(dataSource, world);
    }
    if (app) {
      await app.close();
    }
  });

  /** 断言①核心复用点：响应体（字符串化后）不得包含任何 §16 他人数据标记 */
  function assertNoLeakedOtherData(body: unknown): void {
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain(world.markers.otherTaskTitle);
    expect(serialized).not.toContain(world.markers.otherNotificationContent);
    expect(serialized).not.toContain(world.markers.otherDraftKnowledgeTitle);
    expect(serialized).not.toContain(world.otherStaff.id);
  }

  // =========================================================================
  // org/（3）
  // =========================================================================
  describe("org/", () => {
    it("GET /org/members — ST 常规调用 200，列表不泄露他人手机号等敏感字段（角色视角脱敏）", async () => {
      const res = await request(app.getHttpServer())
        .get("/org/members")
        .set("Authorization", bearer(selfToken))
        .expect(200);
      // ST 视角应为脱敏 roster（无法断言"完全不含 otherStaff.id"——花名册本身
      // 全员可见，见《数据模型》§16 无该行；这里只断言不泄露他人手机号原文）。
      const serialized = JSON.stringify(res.body);
      expect(serialized).not.toContain(world.otherStaff.phone);
    });

    it("GET /org/members/:id — ST 查自己 200，查他人 403 FORBIDDEN_VISIBILITY", async () => {
      const selfRes = await request(app.getHttpServer())
        .get(`/org/members/${world.selfStaff.id}`)
        .set("Authorization", bearer(selfToken))
        .expect(200);
      expect(selfRes.body.id ?? selfRes.body.member?.id).toBeDefined();

      const overreachRes = await request(app.getHttpServer())
        .get(`/org/members/${world.otherStaff.id}`)
        .set("Authorization", bearer(selfToken))
        .expect(403);
      expect(overreachRes.body.error?.code).toBe("FORBIDDEN_VISIBILITY");
    });

    it("GET /org/role-assignments — ST 不传 memberId 只见自己，传他人 memberId → 403 FORBIDDEN_VISIBILITY", async () => {
      const selfRes = await request(app.getHttpServer())
        .get("/org/role-assignments")
        .set("Authorization", bearer(selfToken))
        .expect(200);
      assertNoLeakedOtherData(selfRes.body);

      const overreachRes = await request(app.getHttpServer())
        .get(`/org/role-assignments?memberId=${world.otherStaff.id}`)
        .set("Authorization", bearer(selfToken))
        .expect(403);
      expect(overreachRes.body.error?.code).toBe("FORBIDDEN_VISIBILITY");
    });
  });

  // =========================================================================
  // timetable/（1）
  // =========================================================================
  describe("timetable/", () => {
    it("GET /org/timetable/slots — ST 不传 memberId 只见自己（空），传他人 memberId → 403（非 DH+/+PL 委托代填）", async () => {
      const selfRes = await request(app.getHttpServer())
        .get("/org/timetable/slots")
        .set("Authorization", bearer(selfToken))
        .expect(200);
      assertNoLeakedOtherData(selfRes.body);

      const overreachRes = await request(app.getHttpServer())
        .get(`/org/timetable/slots?memberId=${world.otherStaff.id}`)
        .set("Authorization", bearer(selfToken));
      expect([403]).toContain(overreachRes.status);
      expect(overreachRes.body.error?.code).toBeDefined();
      assertNoLeakedOtherData(overreachRes.body);
    });
  });

  // =========================================================================
  // task/（3）
  // =========================================================================
  describe("task/", () => {
    it("GET /tasks — ST 常规调用只见自己相关任务，传他人 assigneeId 被静默忽略（不报错也不泄露）", async () => {
      const selfRes = await request(app.getHttpServer())
        .get("/tasks")
        .set("Authorization", bearer(selfToken))
        .expect(200);
      assertNoLeakedOtherData(selfRes.body);

      const overreachRes = await request(app.getHttpServer())
        .get(`/tasks?assigneeId=${world.otherStaff.id}`)
        .set("Authorization", bearer(selfToken))
        .expect(200);
      assertNoLeakedOtherData(overreachRes.body);
    });

    it("GET /tasks/:id — ST 查他人任务（非相关方）→ 403 FORBIDDEN_VISIBILITY，不 500", async () => {
      const res = await request(app.getHttpServer())
        .get(`/tasks/${world.markers.otherTaskId}`)
        .set("Authorization", bearer(selfToken));
      expect(res.status).toBe(403);
      expect(res.body.error?.code).toBe("FORBIDDEN_VISIBILITY");
      assertNoLeakedOtherData(res.body);
    });

    it("GET /tasks/:id/state-logs — ST 查他人任务状态日志 → 403 FORBIDDEN_VISIBILITY，不 500", async () => {
      const res = await request(app.getHttpServer())
        .get(`/tasks/${world.markers.otherTaskId}/state-logs`)
        .set("Authorization", bearer(selfToken));
      expect(res.status).toBe(403);
      expect(res.body.error?.code).toBe("FORBIDDEN_VISIBILITY");
      assertNoLeakedOtherData(res.body);
    });
  });

  // =========================================================================
  // handoff/（2）
  // =========================================================================
  describe("handoff/", () => {
    it("GET /tasks/:id/handoff-packets — ST 非相关方查他人任务交接包 → 403，不 500", async () => {
      const res = await request(app.getHttpServer())
        .get(`/tasks/${world.markers.otherTaskId}/handoff-packets`)
        .set("Authorization", bearer(selfToken));
      expect(res.status).toBe(403);
      expect(res.body.error?.code).toBe("FORBIDDEN_VISIBILITY");
      assertNoLeakedOtherData(res.body);
    });

    it("GET /tasks/:id/holding-trace — ST 非相关方查他人任务持有链 → 403，不 500", async () => {
      const res = await request(app.getHttpServer())
        .get(`/tasks/${world.markers.otherTaskId}/holding-trace`)
        .set("Authorization", bearer(selfToken));
      expect(res.status).toBe(403);
      expect(res.body.error?.code).toBe("FORBIDDEN_VISIBILITY");
      assertNoLeakedOtherData(res.body);
    });
  });

  // =========================================================================
  // project/（2）
  // =========================================================================
  describe("project/", () => {
    it("GET /projects — ST 常规调用不泄露非本组项目数据", async () => {
      const res = await request(app.getHttpServer())
        .get("/projects")
        .set("Authorization", bearer(selfToken))
        .expect(200);
      assertNoLeakedOtherData(res.body);
    });

    it("GET /projects/:id — ST 查非本组项目 → 403 FORBIDDEN_VISIBILITY，不 500", async () => {
      const res = await request(app.getHttpServer())
        .get(`/projects/${world.markers.otherProjectId}`)
        .set("Authorization", bearer(selfToken));
      expect(res.status).toBe(403);
      expect(res.body.error?.code).toBe("FORBIDDEN_VISIBILITY");
      assertNoLeakedOtherData(res.body);
    });
  });

  // =========================================================================
  // equipment/（3）
  // =========================================================================
  describe("equipment/", () => {
    it("GET /equipment/categories — 全体可见端点，200 且结构合理（无 memberId 语义，非越权面）", async () => {
      await request(app.getHttpServer())
        .get("/equipment/categories")
        .set("Authorization", bearer(selfToken))
        .expect(200);
    });

    it("GET /equipment — 全体可见台账，200（非隐私数据，《数据模型》§16 明确不设查询层过滤）", async () => {
      await request(app.getHttpServer())
        .get("/equipment")
        .set("Authorization", bearer(selfToken))
        .expect(200);
    });

    it("GET /equipment/borrow-records — ST 不传 borrowerId 只见自己（空），传他人 borrowerId → 403", async () => {
      const selfRes = await request(app.getHttpServer())
        .get("/equipment/borrow-records")
        .set("Authorization", bearer(selfToken))
        .expect(200);
      assertNoLeakedOtherData(selfRes.body);

      const overreachRes = await request(app.getHttpServer())
        .get(`/equipment/borrow-records?borrowerId=${world.otherStaff.id}`)
        .set("Authorization", bearer(selfToken));
      expect(overreachRes.status).toBe(403);
      assertNoLeakedOtherData(overreachRes.body);
    });
  });

  // =========================================================================
  // contribution/（4）
  // =========================================================================
  describe("contribution/", () => {
    it("GET /contribution/ledger — ST 不传 memberId 只见自己（空），传他人 memberId → 403 FORBIDDEN_VISIBILITY", async () => {
      const selfRes = await request(app.getHttpServer())
        .get("/contribution/ledger")
        .set("Authorization", bearer(selfToken))
        .expect(200);
      assertNoLeakedOtherData(selfRes.body);

      const overreachRes = await request(app.getHttpServer())
        .get(`/contribution/ledger?memberId=${world.otherStaff.id}`)
        .set("Authorization", bearer(selfToken));
      expect(overreachRes.status).toBe(403);
      expect(overreachRes.body.error?.code).toBe("FORBIDDEN_VISIBILITY");
    });

    it("GET /contribution/leaderboard — ST 视角只见自己一行（含真实 totalScore），不含他人数据（G3 三档可见性，2026-07-11 用户拍板取代旧'仅排名脱敏'口径）", async () => {
      // 旧断言"ST 视角不含 totalScore"对应的口径已被 C-1 卡（docs/17 §2 波C）
      // 逐字执行的三档可见性规则取代：干事只返回自己一行 + 自己的真实分数
      // （不脱敏），但绝不含他人（`world.otherStaff`）的行/id/分值——R9 判据
      // 从"字段脱敏"改为"行集合裁剪"，本用例断言新判据。
      const res = await request(app.getHttpServer())
        .get("/contribution/leaderboard")
        .set("Authorization", bearer(selfToken))
        .expect(200);

      for (const row of res.body.data) {
        expect(row.memberId).toBe(world.selfStaff.id);
      }
      assertNoLeakedOtherData(res.body);
      // otherStaff 持有一条 weightedScore=42 的流水（本文件头部 seed）——若三档
      // 过滤失效，会多出一行 memberId=otherStaff.id 的行（已被上面的行集合
      // 断言覆盖）；额外用 totalScore=42 精确匹配防止"行集合断言写错但分值
      // 仍泄露"的漏网场景（数值精确匹配而非子串匹配，避免 UUID 误命中）。
      expect(res.body.data.some((row: { totalScore: number }) => row.totalScore === 42)).toBe(false);
    });

    it("GET /contribution/weight-config — ST 无 +SA 角色 → 403 FORBIDDEN_ROLE，不 500", async () => {
      const res = await request(app.getHttpServer())
        .get("/contribution/weight-config")
        .set("Authorization", bearer(selfToken));
      expect(res.status).toBe(403);
      assertNoLeakedOtherData(res.body);
    });

    it("GET /badges — 全体可见勋章目录，200（非按成员授予记录，非越权面）", async () => {
      await request(app.getHttpServer())
        .get("/badges")
        .set("Authorization", bearer(selfToken))
        .expect(200);
    });
  });

  // =========================================================================
  // knowledge/（3）
  // =========================================================================
  describe("knowledge/", () => {
    it("GET /knowledge/items — ST 传 publishStatus=draft 过滤器也看不到他人草稿标题", async () => {
      const res = await request(app.getHttpServer())
        .get("/knowledge/items?publishStatus=draft")
        .set("Authorization", bearer(selfToken))
        .expect(200);
      assertNoLeakedOtherData(res.body);
    });

    it("GET /knowledge/items/:id — ST 直接按 id 查他人未发布草稿 → 403 FORBIDDEN_VISIBILITY，不 500", async () => {
      const res = await request(app.getHttpServer())
        .get(`/knowledge/items/${world.markers.otherDraftKnowledgeId}`)
        .set("Authorization", bearer(selfToken));
      expect(res.status).toBe(403);
      expect(res.body.error?.code).toBe("FORBIDDEN_VISIBILITY");
      assertNoLeakedOtherData(res.body);
    });

    it("GET /knowledge/daily-digests — ST 可访问（《接口》§3.7 行7 明确 ST 可见工作相关摘要，非按创建人过滤），不 500", async () => {
      const res = await request(app.getHttpServer())
        .get(`/knowledge/daily-digests?date=${new Date().toISOString().slice(0, 10)}`)
        .set("Authorization", bearer(selfToken));
      expect(res.status).toBe(200);
    });
  });

  // =========================================================================
  // dashboard/（4）
  // =========================================================================
  describe("dashboard/", () => {
    it("GET /dashboard/overview — ST 无 DH+ 角色 → 403 FORBIDDEN_ROLE，不 500", async () => {
      const res = await request(app.getHttpServer())
        .get("/dashboard/overview")
        .set("Authorization", bearer(selfToken));
      expect(res.status).toBe(403);
    });

    it("GET /dashboard/project/:id — ST 非该项目 +PL 查看 → 403，不 500", async () => {
      const res = await request(app.getHttpServer())
        .get(`/dashboard/project/${world.markers.otherProjectId}`)
        .set("Authorization", bearer(selfToken));
      expect(res.status).toBe(403);
      assertNoLeakedOtherData(res.body);
    });

    it("GET /dashboard/me — ST 只见自己聚合数据，不含他人标记", async () => {
      const res = await request(app.getHttpServer())
        .get("/dashboard/me")
        .set("Authorization", bearer(selfToken))
        .expect(200);
      assertNoLeakedOtherData(res.body);
    });

    it("GET /dashboard/export — ST 无 DH+ 角色 → 403 FORBIDDEN_ROLE，不 500", async () => {
      const res = await request(app.getHttpServer())
        .get("/dashboard/export?format=csv")
        .set("Authorization", bearer(selfToken));
      expect(res.status).toBe(403);
    });
  });

  // =========================================================================
  // schedule/（3）
  // =========================================================================
  describe("schedule/", () => {
    it("GET /schedule/duty-roster — ST 传他人 memberId 被静默忽略（强制收窄为自己），不泄露他人排班", async () => {
      const res = await request(app.getHttpServer())
        .get(`/schedule/duty-roster?memberId=${world.otherStaff.id}`)
        .set("Authorization", bearer(selfToken))
        .expect(200);
      assertNoLeakedOtherData(res.body);
    });

    it("GET /schedule/my-calendar — ST 只能查自己日历（无 memberId 参数可越权）", async () => {
      const res = await request(app.getHttpServer())
        .get("/schedule/my-calendar")
        .set("Authorization", bearer(selfToken))
        .expect(200);
      assertNoLeakedOtherData(res.body);
    });

    it("GET /schedule/conflicts — ST 传他人 memberId → 403 FORBIDDEN_VISIBILITY（非 DH+/+PL），不 500", async () => {
      const today = new Date().toISOString();
      const res = await request(app.getHttpServer())
        .get(
          `/schedule/conflicts?memberId=${world.otherStaff.id}&startAt=${today}&endAt=${today}`,
        )
        .set("Authorization", bearer(selfToken));
      expect(res.status).toBe(403);
      assertNoLeakedOtherData(res.body);
    });
  });

  // =========================================================================
  // notification/（3）
  // =========================================================================
  describe("notification/", () => {
    it("GET /notification/rules — ST 无 +SA 角色 → 403 FORBIDDEN_ROLE，不 500", async () => {
      const res = await request(app.getHttpServer())
        .get("/notification/rules")
        .set("Authorization", bearer(selfToken));
      expect(res.status).toBe(403);
    });

    it("GET /notification/records — ST 传他人 recipientMemberId → 403（非静默忽略），不 500", async () => {
      const selfRes = await request(app.getHttpServer())
        .get("/notification/records")
        .set("Authorization", bearer(selfToken))
        .expect(200);
      assertNoLeakedOtherData(selfRes.body);

      const overreachRes = await request(app.getHttpServer())
        .get(`/notification/records?recipientMemberId=${world.otherStaff.id}`)
        .set("Authorization", bearer(selfToken));
      expect(overreachRes.status).toBe(403);
      assertNoLeakedOtherData(overreachRes.body);
    });

    it("GET /notification/escalations — ST 无 DH+ 角色 → 403 FORBIDDEN_ROLE，不 500", async () => {
      const res = await request(app.getHttpServer())
        .get("/notification/escalations")
        .set("Authorization", bearer(selfToken));
      expect(res.status).toBe(403);
    });
  });

  // =========================================================================
  // recruitment/（2）
  // =========================================================================
  describe("recruitment/", () => {
    it("GET /recruitment/applications — ST 无 DH+ 角色 → 403 FORBIDDEN_ROLE，不 500", async () => {
      const res = await request(app.getHttpServer())
        .get("/recruitment/applications")
        .set("Authorization", bearer(selfToken));
      expect(res.status).toBe(403);
    });

    it("GET /invite-codes — ST 无 DH+ 角色 → 403 FORBIDDEN_ROLE，不 500", async () => {
      const res = await request(app.getHttpServer())
        .get("/invite-codes")
        .set("Authorization", bearer(selfToken));
      expect(res.status).toBe(403);
    });
  });

  // =========================================================================
  // privacy/（3）
  // =========================================================================
  describe("privacy/", () => {
    it("GET /audit-logs — ST 无 DH+/+SA 角色 → 403，不 500", async () => {
      const res = await request(app.getHttpServer())
        .get("/audit-logs")
        .set("Authorization", bearer(selfToken));
      expect(res.status).toBe(403);
    });

    it("GET /privacy/retention-config — ST 无 +SA 角色 → 403，不 500", async () => {
      const res = await request(app.getHttpServer())
        .get("/privacy/retention-config")
        .set("Authorization", bearer(selfToken));
      expect(res.status).toBe(403);
    });

    it("GET /privacy/audit-self-check — ST 只见自己相关审计记录，不含他人", async () => {
      const res = await request(app.getHttpServer())
        .get("/privacy/audit-self-check")
        .set("Authorization", bearer(selfToken))
        .expect(200);
      assertNoLeakedOtherData(res.body);
    });
  });

  // =========================================================================
  // approval/（1）
  // =========================================================================
  describe("approval/", () => {
    it("GET /approvals — ST 无 DH+ 角色 → 403 FORBIDDEN_ROLE，不 500", async () => {
      const res = await request(app.getHttpServer())
        .get("/approvals?subjectType=task&subjectId=00000000-0000-0000-0000-000000000000")
        .set("Authorization", bearer(selfToken));
      expect(res.status).toBe(403);
    });
  });

  // =========================================================================
  // auth/（3：2 PUBLIC + 1 SELF）
  // =========================================================================
  describe("auth/", () => {
    it("GET /auth/feishu/authorize-url — PUBLIC，200，无他人数据概念", async () => {
      await request(app.getHttpServer()).get("/auth/feishu/authorize-url").expect(200);
    });

    it("GET /auth/feishu/callback — PUBLIC，未登录场景正常响应（200/400 均可），不 500", async () => {
      const res = await request(app.getHttpServer()).get(
        "/auth/feishu/callback?code=nope&state=nope",
      );
      expect([200, 400]).toContain(res.status);
    });

    it("GET /auth/me — SELF，只返回自己的 member/roles，不含他人 id", async () => {
      const res = await request(app.getHttpServer())
        .get("/auth/me")
        .set("Authorization", bearer(selfToken))
        .expect(200);
      expect(res.body.member.id).toBe(world.selfStaff.id);
      expect(res.body.member.id).not.toBe(world.otherStaff.id);
      assertNoLeakedOtherData(res.body);
    });
  });

  // =========================================================================
  // 对照组：DH+ 确实能看到（验证过滤不是"谁都看不到"式伪实现）
  // =========================================================================
  describe("对照组（DH+ 视角应正常看到部分本应可见数据，防止过度收窄的假绿）", () => {
    it("GET /org/members/:id — 部长查任意干事 → 200（非双向盲区）", async () => {
      const res = await request(app.getHttpServer())
        .get(`/org/members/${world.otherStaff.id}`)
        .set("Authorization", bearer(deptHeadToken))
        .expect(200);
      expect(res.body.id ?? res.body.member?.id).toBeDefined();
    });

    it("GET /dashboard/overview — 部长可访问 → 200（非全员皆 403 的伪实现）", async () => {
      await request(app.getHttpServer())
        .get("/dashboard/overview")
        .set("Authorization", bearer(deptHeadToken))
        .expect(200);
    });
  });
});
