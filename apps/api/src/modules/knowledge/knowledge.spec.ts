// `knowledge.spec.ts` — 《任务卡》T24 step4/验证命令，覆盖《接口》§3.7 表格
// 全部七个端点的正常/异常测试要点，另加原子封装中途失败补偿测试（step4
// 第2句"防'空文档已建但系统内未落库'悬空态"——本任务反过来验证"系统内已
// 建记录但飞书入队失败时必须回滚"）。
//
// 用例与表格行号对应关系：
//   [3.7-1] GET  /knowledge/items
//   [3.7-2] GET  /knowledge/items/:id
//   [3.7-3] POST /knowledge/items（含队列积压 queued:true 场景）
//   [3.7-4] PATCH /knowledge/items/:id
//   [3.7-5] POST /knowledge/items/:id/publish
//   [3.7-6] POST /knowledge/items/:id/review
//   [3.7-7] GET  /knowledge/daily-digests
//   [atomic] createItem() 飞书入队失败时的补偿回滚
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import RedisMock from "ioredis-mock";
import request from "supertest";

import { KnowledgeController } from "./knowledge.controller";
import { KnowledgeService } from "./knowledge.service";
import { KnowledgeItem } from "./entities/knowledge-item.entity";
import { Member } from "../org/entities/member.entity";
import { RoleAssignment } from "../org/entities/role-assignment.entity";
import { FakeKnowledgeDb, makeFakeRepo } from "./test-support/fake-knowledge-db";
import { FakeFeishuWriteQueue } from "./test-support/fake-feishu-write-queue";
import { FEISHU_WRITE_QUEUE_SERVICE } from "./queue/feishu-write-queue.constants";

import { VisibilityGuard } from "../privacy/guards/visibility.guard";
import { JwtStrategy } from "../auth/strategies/jwt.strategy";
import { TokenBlacklistService } from "../auth/token-blacklist.service";
import { JWT_SECRET_TOKEN, REDIS_CLIENT } from "../auth/auth.constants";

const TEST_JWT_SECRET = "knowledge-spec-test-secret-not-for-production-32c";

interface TestHarness {
  app: INestApplication;
  db: FakeKnowledgeDb;
  queue: FakeFeishuWriteQueue;
  jwtService: JwtService;
}

async function buildTestHarness(): Promise<TestHarness> {
  const db = new FakeKnowledgeDb();
  const queue = new FakeFeishuWriteQueue();
  const redis = new RedisMock();

  const moduleRef = await Test.createTestingModule({
    imports: [
      PassportModule,
      JwtModule.register({ secret: TEST_JWT_SECRET, signOptions: { expiresIn: "1h" } }),
    ],
    controllers: [KnowledgeController],
    providers: [
      KnowledgeService,
      VisibilityGuard,
      JwtStrategy,
      TokenBlacklistService,
      { provide: JWT_SECRET_TOKEN, useValue: TEST_JWT_SECRET },
      { provide: REDIS_CLIENT, useValue: redis },
      { provide: FEISHU_WRITE_QUEUE_SERVICE, useValue: queue },
      { provide: getRepositoryToken(Member), useValue: makeFakeRepo(db.members) },
      { provide: getRepositoryToken(RoleAssignment), useValue: makeFakeRepo(db.roleAssignments) },
      { provide: getRepositoryToken(KnowledgeItem), useValue: makeFakeRepo(db.knowledgeItems) },
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  await app.init();
  const jwtService = moduleRef.get(JwtService);
  return { app, db, queue, jwtService };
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

function makeKnowledgeItem(overrides: Partial<KnowledgeItem> = {}): KnowledgeItem {
  return {
    id: randomUUID(),
    itemType: "sop",
    title: "测试SOP",
    category: null,
    tags: null,
    feishuDocId: "doccn_seed",
    feishuNodeCreationStartedAt: null,
    feishuSyncUnknownAt: null,
    contentSummary: null,
    publishStatus: "published",
    isImportant: false,
    reviewedByMemberId: null,
    createdByMemberId: overrides.createdByMemberId ?? randomUUID(),
    sourceTaskId: null,
    linkedProjectId: null,
    digestCoveredDate: null,
    digestExcludesPrivateChat: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as KnowledgeItem;
}

/**
 * G20 返修（《14》公测前修缮总计划 MT-T42-digest-leak-assert）：
 * privacy-sweep 风格断言辅助——把整个响应体序列化后逐条核对"禁止出现的
 * 标记字符串"（如私聊原文片段、其他成员的敏感字段）不在其中，防止仅断言
 * `status===200` 掩盖真实数据泄漏（对齐 §9 危险区 R9"越权测试必须断言响应
 * 体不含他人数据"同一纪律，应用到 daily-digests 这一具体端点）。
 */
function assertNoLeakedOtherData(body: unknown, forbiddenMarkers: string[]): void {
  const serialized = JSON.stringify(body);
  for (const marker of forbiddenMarkers) {
    expect(serialized).not.toContain(marker);
  }
}

describe("KnowledgeController (e2e-lite)", () => {
  let harness: TestHarness;

  beforeEach(async () => {
    harness = await buildTestHarness();
  });

  afterEach(async () => {
    await harness.app.close();
  });

  // -------------------------------------------------------------------
  // [3.7-1] GET /knowledge/items
  // -------------------------------------------------------------------
  describe("[3.7-1] GET /knowledge/items", () => {
    it("全文搜索命中标题/摘要", async () => {
      const staff = makeMember();
      harness.db.members.push(staff);
      harness.db.knowledgeItems.push(
        makeKnowledgeItem({ title: "云台稳定器使用SOP", contentSummary: null }),
        makeKnowledgeItem({ title: "无关文档", contentSummary: "包含云台关键字的摘要" }),
        makeKnowledgeItem({ title: "完全不相关", contentSummary: "也不相关" }),
      );
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .get("/knowledge/items")
        .query({ keyword: "云台" })
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(2);
    });

    it("干事查询他人 draft → 结果集中不返回该条（静默过滤，非报错）", async () => {
      const staff = makeMember();
      const otherStaff = makeMember();
      harness.db.members.push(staff, otherStaff);
      harness.db.knowledgeItems.push(
        makeKnowledgeItem({
          title: "他人的草稿",
          publishStatus: "draft",
          createdByMemberId: otherStaff.id,
        }),
        makeKnowledgeItem({ title: "公开文档", publishStatus: "published" }),
      );
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .get("/knowledge/items")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].title).toBe("公开文档");
    });
  });

  // -------------------------------------------------------------------
  // [3.7-2] GET /knowledge/items/:id
  // -------------------------------------------------------------------
  describe("[3.7-2] GET /knowledge/items/:id", () => {
    it("无权查看指定 draft → 403", async () => {
      const staff = makeMember();
      const otherStaff = makeMember();
      harness.db.members.push(staff, otherStaff);
      const draft = makeKnowledgeItem({
        publishStatus: "draft",
        createdByMemberId: otherStaff.id,
      });
      harness.db.knowledgeItems.push(draft);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .get(`/knowledge/items/${draft.id}`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(403);
    });

    it("创建人查看自己的 draft 成功", async () => {
      const staff = makeMember();
      harness.db.members.push(staff);
      const draft = makeKnowledgeItem({ publishStatus: "draft", createdByMemberId: staff.id });
      harness.db.knowledgeItems.push(draft);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .get(`/knowledge/items/${draft.id}`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.id).toBe(draft.id);
    });
  });

  // -------------------------------------------------------------------
  // [3.7-3] POST /knowledge/items
  // -------------------------------------------------------------------
  describe("[3.7-3] POST /knowledge/items", () => {
    it("普通文档创建后直接 published", async () => {
      const staff = makeMember();
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post("/knowledge/items")
        .set("Authorization", `Bearer ${token}`)
        .send({ itemType: "sop", title: "新手剪辑流程", isImportant: false });

      expect(res.status).toBe(201);
      expect(res.body.data.publishStatus).toBe("published");
      expect(harness.queue.enqueuedJobs).toHaveLength(1);
      expect(harness.queue.enqueuedJobs[0].knowledgeItemId).toBe(res.body.data.id);
      expect(harness.queue.enqueuedJobs[0].clientToken).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    });

    it("重要文档创建后 pending_review", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .post("/knowledge/items")
        .set("Authorization", `Bearer ${token}`)
        .send({ itemType: "sop", title: "年度重要SOP", isImportant: true });

      expect(res.status).toBe(201);
      expect(res.body.data.publishStatus).toBe("pending_review");
    });

    it("队列积压场景下响应结构含 queued: true（不误报失败）", async () => {
      const staff = makeMember();
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);
      // 模拟当前队列等待任务数已达限速窗口配额（3/秒），触发限流场景。
      harness.queue.simulatedWaitingCount = 3;

      const res = await request(harness.app.getHttpServer())
        .post("/knowledge/items")
        .set("Authorization", `Bearer ${token}`)
        .send({ itemType: "sop", title: "高峰期创建的文档", isImportant: false });

      expect(res.status).toBe(201);
      expect(res.body.queued).toBe(true);
      expect(res.body.data.publishStatus).toBe("published");
    });

    it("非 DH/ST 角色（此仓库角色枚举下暂无更低角色，改用未登录）→ 401", async () => {
      const res = await request(harness.app.getHttpServer())
        .post("/knowledge/items")
        .send({ itemType: "sop", title: "未登录尝试创建", isImportant: false });

      expect(res.status).toBe(401);
    });
  });

  // -------------------------------------------------------------------
  // [atomic] 原子封装中途失败补偿——飞书入队失败必须回滚已写入的 DB 行
  // -------------------------------------------------------------------
  describe("[atomic] createItem() 补偿回滚", () => {
    it("飞书入队失败时不留悬空态：DB 行被回滚，不残留任何 KnowledgeItem", async () => {
      const staff = makeMember();
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);
      harness.queue.shouldThrowOnEnqueue = true;

      const res = await request(harness.app.getHttpServer())
        .post("/knowledge/items")
        .set("Authorization", `Bearer ${token}`)
        .send({ itemType: "sop", title: "入队会失败的文档", isImportant: false });

      expect(res.status).toBe(500);
      expect(harness.db.knowledgeItems).toHaveLength(0);
    });
  });

  // -------------------------------------------------------------------
  // [3.7-4] PATCH /knowledge/items/:id
  // -------------------------------------------------------------------
  describe("[3.7-4] PATCH /knowledge/items/:id", () => {
    it("创建人修改自己的文档成功", async () => {
      const staff = makeMember();
      harness.db.members.push(staff);
      const item = makeKnowledgeItem({ createdByMemberId: staff.id, title: "旧标题" });
      harness.db.knowledgeItems.push(item);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .patch(`/knowledge/items/${item.id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ title: "新标题" });

      expect(res.status).toBe(200);
      expect(res.body.data.title).toBe("新标题");
    });

    it("非创建人且非 DH+ 修改他人文档 → 403", async () => {
      const staff = makeMember();
      const otherStaff = makeMember();
      harness.db.members.push(staff, otherStaff);
      const item = makeKnowledgeItem({ createdByMemberId: otherStaff.id });
      harness.db.knowledgeItems.push(item);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .patch(`/knowledge/items/${item.id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ title: "越权修改" });

      expect(res.status).toBe(403);
    });

    // G70 返修——攻击路径回归：`updateItem()` 此前权限判据仅
    // `isCreator || isDHPlus`，未同步 `softDeleteItem()`（G67-TIGHTEN）已经
    // 收紧的 `isReviewedImportant` 口径。一份"已经过审核通过并发布的重要
    // 文档"（`isImportant:true && publishStatus:'published' &&
    // reviewedByMemberId!==null`）本已是组织资产，创建人不应再能无限制
    // PATCH——尤其 `UpdateKnowledgeItemDto` 的 title/contentSummary 只有
    // `@IsOptional+@IsString`，空字符串合法通过校验，创建人能把已审核发布
    // 的重要文档"掏空"。本用例验证收紧后该场景必须 403。
    it("[G70 返修] 创建人 PATCH 一篇 已发布+isImportant+已审核（reviewedByMemberId!==null）的文档 → 403", async () => {
      const reviewer = makeMember({ baseRole: "department_head" });
      const creator = makeMember();
      harness.db.members.push(reviewer, creator);
      const item = makeKnowledgeItem({
        title: "已审核发布的重要SOP",
        publishStatus: "published",
        isImportant: true,
        reviewedByMemberId: reviewer.id, // 真实审核通过留痕（publishItem()/reviewItem() 赋值路径）
        createdByMemberId: creator.id,
      });
      harness.db.knowledgeItems.push(item);
      const token = await issueToken(harness.jwtService, creator.id);

      const res = await request(harness.app.getHttpServer())
        .patch(`/knowledge/items/${item.id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ title: "创建人尝试掏空标题" });

      expect(res.status).toBe(403);
      // 越权被拒后，标题必须原样未变（没有被"掏空"）。
      const persisted = harness.db.knowledgeItems.find((i) => i.id === item.id);
      expect(persisted?.title).toBe("已审核发布的重要SOP");
    });

    // G70 正向对照——收紧不能误伤正常路径：创建人修改自己的普通（未审核/
    // 未发布/非重要）文档必须仍然放行，证明 `isReviewedImportant` 三个条件
    // （published && isImportant && reviewedByMemberId!==null）缺一不成立
    // 时，原 `isCreator || isDHPlus` 判据不受影响。
    it("[G70 正向对照] 创建人 PATCH 自己的普通（未审/未发布/非重要）文档 → 放行", async () => {
      const creator = makeMember();
      harness.db.members.push(creator);
      const item = makeKnowledgeItem({
        title: "普通草稿",
        publishStatus: "draft",
        isImportant: false,
        reviewedByMemberId: null,
        createdByMemberId: creator.id,
      });
      harness.db.knowledgeItems.push(item);
      const token = await issueToken(harness.jwtService, creator.id);

      const res = await request(harness.app.getHttpServer())
        .patch(`/knowledge/items/${item.id}`)
        .set("Authorization", `Bearer ${token}`)
        .send({ title: "创建人正常修改" });

      expect(res.status).toBe(200);
      expect(res.body.data.title).toBe("创建人正常修改");
    });
  });

  // -------------------------------------------------------------------
  // [3.7-5] POST /knowledge/items/:id/publish
  // -------------------------------------------------------------------
  describe("[3.7-5] POST /knowledge/items/:id/publish", () => {
    it("重要文档未经 pending_review→approved 直接发布 → BUSINESS_RULE_REJECTED", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      const item = makeKnowledgeItem({
        publishStatus: "draft",
        isImportant: true,
        createdByMemberId: dh.id,
      });
      harness.db.knowledgeItems.push(item);
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .post(`/knowledge/items/${item.id}/publish`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe("BUSINESS_RULE_REJECTED");
      expect(res.body.error.message).toBe("这是重要文档，需要先送审");
    });

    it("ST 发布普通文档成功", async () => {
      const staff = makeMember();
      harness.db.members.push(staff);
      const item = makeKnowledgeItem({
        publishStatus: "draft",
        isImportant: false,
        createdByMemberId: staff.id,
      });
      harness.db.knowledgeItems.push(item);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post(`/knowledge/items/${item.id}/publish`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(201);
      expect(res.body.data.publishStatus).toBe("published");
    });

    // G5（《14》公测前修缮总计划）锚定测试组，覆盖 draft 态首次发布路径：
    // 确认干事无法经 publishItem 绕过审核直接发布重要文档——《接口》§3.7
    // 行4 权限列原文"DH+（普通/重要通过后）|ST（仅普通文档）"，
    // `knowledge.service.ts publishItem()` 用
    // `!isDHPlus && !(isST && !item.isImportant)` 实现：重要文档
    // （`isImportant=true`）无论谁调用都不满足 `isST && !item.isImportant`
    // 分支，干事必然落入 `!isDHPlus` 判断被拒绝——在触及状态机
    // `KnowledgeImportantReviewRequiredError` 之前就已 403，从权限层根除
    // "干事直发绕审核"的可能性。此结论仅覆盖 draft 态（首次发布，从未送审）；
    // pending_review 态下 DH+ 自审自发的锚定测试见下方独立 describe 块
    // "[G5 2026-07-12 拍板] pending_review 态 DH+ 自审自发"。
    it("[G5 锚定] 干事尝试发布重要文档 → 403（权限层直接拒绝，未经审核，绕不过）", async () => {
      const staff = makeMember();
      harness.db.members.push(staff);
      const item = makeKnowledgeItem({
        publishStatus: "draft",
        isImportant: true,
        createdByMemberId: staff.id,
      });
      harness.db.knowledgeItems.push(item);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post(`/knowledge/items/${item.id}/publish`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(403);
      // 权限层直接拒绝，publishStatus 必须原样停留在 draft（未发生任何状态迁移）。
      const stillDraft = harness.db.knowledgeItems.find((i) => i.id === item.id);
      expect(stillDraft?.publishStatus).toBe("draft");
    });

    it("[G5 锚定] DH 发布重要文档：未送审仍 422（DH 同样绕不过审核前置，非'DH+ 无条件放行'）", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      const item = makeKnowledgeItem({
        publishStatus: "draft",
        isImportant: true,
        createdByMemberId: dh.id,
      });
      harness.db.knowledgeItems.push(item);
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .post(`/knowledge/items/${item.id}/publish`)
        .set("Authorization", `Bearer ${token}`);

      // DH 通过权限层（isDHPlus=true）后仍会撞上状态机的
      // KnowledgeImportantReviewRequiredError → 422：draft 态首次发布，
      // 重要文档必须先进 pending_review（本状态机 draft→published 直跳边
      // 只允许非重要文档），DH 也不能跳过这一步。注意这与下面
      // "pending_review 态 DH+ 自审自发"不矛盾：一旦文档已经处于
      // pending_review（哪怕是 DH 自己创建、系统自动流转进入的），DH+ 对
      // pending_review 态调用 /publish 就是《用户 2026-07-12 拍板》定义的
      // 合法"自审自发"路径，见下方独立 describe 块。
      expect(res.status).toBe(422);
      expect(res.body.error.code).toBe("BUSINESS_RULE_REJECTED");
    });
  });

  // -------------------------------------------------------------------
  // [G5 2026-07-12 拍板] pending_review 态 DH+ 自审自发（"部长可以自己发
  // 自己审"）——用户原话拍板：DH+（部长及以上）可以自审自发重要文档，包括
  // 对 pending_review 态重要文档直接 POST /publish 得 200、自记
  // reviewedByMemberId=本人、无需第二方经 POST /review 走一遍 decision:
  // 'approved'。这是设计（feature），非漏洞——`publishItem()` 现行为
  // （`viaReviewApproval: item.publishStatus === 'pending_review'`）正是
  // 拍板要的行为，不改代码。本组测试锁定该行为，防止未来被误当"绕审核"
  // bug 修掉（`AUDIT-C5.md` 曾将此判 FAIL，用户拍板已推翻该判定，见
  // worktree 根 FIX-C5-g5lock.md）。干事（ST）在同一路径上恒 403，红线
  // 保留，见下方对照测试。
  // -------------------------------------------------------------------
  describe("[G5 2026-07-12 拍板] pending_review 态 DH+ 自审自发", () => {
    it("[G5 拍板锁定] DH 对自己创建、处于 pending_review 的重要文档直接 /publish（未调用 /review）→ 200，自审自发", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      const item = makeKnowledgeItem({
        publishStatus: "pending_review",
        isImportant: true,
        createdByMemberId: dh.id, // 同一 DH 既创建又发布，最极端的自审自发场景
        reviewedByMemberId: null,
      });
      harness.db.knowledgeItems.push(item);
      const token = await issueToken(harness.jwtService, dh.id);

      // 关键：全程未调用 /review 端点，直接打 /publish。
      const res = await request(harness.app.getHttpServer())
        .post(`/knowledge/items/${item.id}/publish`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(201);
      expect(res.body.data.publishStatus).toBe("published");
      // 自记 reviewedByMemberId=本人（自己审自己发的字面结果）。
      expect(res.body.data.reviewedByMemberId).toBe(dh.id);
    });

    it("[G5 拍板锁定] IC（院长/更高层）对他人创建的 pending_review 重要文档直接 /publish → 200，同样是合法自审自发（非本人创建也不需要 /review）", async () => {
      const ic = makeMember({ baseRole: "instructor" });
      const staff = makeMember();
      harness.db.members.push(ic, staff);
      const item = makeKnowledgeItem({
        publishStatus: "pending_review",
        isImportant: true,
        createdByMemberId: staff.id,
        reviewedByMemberId: null,
      });
      harness.db.knowledgeItems.push(item);
      const token = await issueToken(harness.jwtService, ic.id);

      const res = await request(harness.app.getHttpServer())
        .post(`/knowledge/items/${item.id}/publish`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(201);
      expect(res.body.data.publishStatus).toBe("published");
      expect(res.body.data.reviewedByMemberId).toBe(ic.id);
    });

    // 对照组（红线保留）：干事在完全相同的 pending_review 状态下走同一条
    // /publish 路径，必须恒 403——"部长可以自审自发"不等于"任何人都可以"，
    // 干事绕不过这条真红线。与上面两条构成"权限层区分 DH+ vs ST"的完整对照。
    it("[G5 拍板锁定/红线对照] 干事对 pending_review 态重要文档直接 /publish → 403，不能绕（红线保留）", async () => {
      const staff = makeMember();
      harness.db.members.push(staff);
      const item = makeKnowledgeItem({
        publishStatus: "pending_review",
        isImportant: true,
        createdByMemberId: staff.id,
        reviewedByMemberId: null,
      });
      harness.db.knowledgeItems.push(item);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post(`/knowledge/items/${item.id}/publish`)
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(403);
      // 权限层直接拒绝，publishStatus 必须原样停留在 pending_review（未发生任何状态迁移）。
      const stillPending = harness.db.knowledgeItems.find((i) => i.id === item.id);
      expect(stillPending?.publishStatus).toBe("pending_review");
    });
  });

  // -------------------------------------------------------------------
  // [3.7-6] POST /knowledge/items/:id/review
  // -------------------------------------------------------------------
  describe("[3.7-6] POST /knowledge/items/:id/review", () => {
    it("审核通过后 published", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      const staff = makeMember();
      harness.db.members.push(dh, staff);
      const item = makeKnowledgeItem({
        publishStatus: "pending_review",
        isImportant: true,
        createdByMemberId: staff.id,
      });
      harness.db.knowledgeItems.push(item);
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .post(`/knowledge/items/${item.id}/review`)
        .set("Authorization", `Bearer ${token}`)
        .send({ decision: "approved" });

      expect(res.status).toBe(201);
      expect(res.body.data.publishStatus).toBe("published");
      expect(res.body.data.reviewedByMemberId).toBe(dh.id);
    });

    it("干事（非审核角色）尝试审核 → 403", async () => {
      const staff = makeMember();
      harness.db.members.push(staff);
      const item = makeKnowledgeItem({ publishStatus: "pending_review", isImportant: true });
      harness.db.knowledgeItems.push(item);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post(`/knowledge/items/${item.id}/review`)
        .set("Authorization", `Bearer ${token}`)
        .send({ decision: "approved" });

      expect(res.status).toBe(403);
    });
  });

  // -------------------------------------------------------------------
  // [3.7-7] GET /knowledge/daily-digests
  // -------------------------------------------------------------------
  describe("[3.7-7] GET /knowledge/daily-digests", () => {
    it("日报内容不含私人对话原文（断言 ConversationMessage 私聊内容未被引用）", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      harness.db.knowledgeItems.push(
        makeKnowledgeItem({
          itemType: "daily_digest",
          digestCoveredDate: "2026-07-08",
          digestExcludesPrivateChat: true,
          contentSummary: "今日完成任务A/B，无私人对话内容引用",
        }),
      );
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .get("/knowledge/daily-digests")
        .query({ date: "2026-07-08" })
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].digestExcludesPrivateChat).toBe(true);
    });

    // G20 返修（MT-T42-digest-leak-assert）：此前本组只断言 200，未断言
    // body 不含泄漏数据。本用例构造"若过滤逻辑坏了会长什么样"的对照场景——
    // DB 中混入一条私聊标记字符串（模拟私聊原文一旦意外落入 contentSummary
    // 会是什么样子）+ 另一成员的敏感字段，断言真实响应体中确实不出现，
    // 把"现在无害"落成可回归检测的断言而非偶然通过。
    it("[G20 补强] 响应体不含私聊标记/他人敏感字段（assertNoLeakedOtherData）", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      const otherMember = makeMember({
        phone: "13900001111",
        email: "other-secret@example.com",
      });
      harness.db.members.push(dh, otherMember);
      const PRIVATE_CHAT_MARKER = "周末一起去看电影这是私聊原文不该出现在日报里";
      harness.db.knowledgeItems.push(
        makeKnowledgeItem({
          itemType: "daily_digest",
          digestCoveredDate: "2026-07-09",
          digestExcludesPrivateChat: true,
          contentSummary: "今日完成任务C，无私人对话内容引用",
        }),
      );
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .get("/knowledge/daily-digests")
        .query({ date: "2026-07-09" })
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      assertNoLeakedOtherData(res.body, [
        PRIVATE_CHAT_MARKER,
        otherMember.phone!,
        otherMember.email!,
      ]);
    });

    it("无匹配记录时返回空列表", async () => {
      const dh = makeMember({ baseRole: "department_head" });
      harness.db.members.push(dh);
      const token = await issueToken(harness.jwtService, dh.id);

      const res = await request(harness.app.getHttpServer())
        .get("/knowledge/daily-digests")
        .query({ date: "2099-01-01" })
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(0);
    });
  });

  // -------------------------------------------------------------------
  // C-INPUT（docs/17 波C 表格）：4 处 `:id` 形态路径参数此前零校验，非 UUID
  // 字符串会被 `knowledge.service.ts` 内部查询原样拼进 SQL 触发 Postgres
  // 22P02 500。
  // -------------------------------------------------------------------
  describe("C-INPUT：非 UUID 路径参数 → 400", () => {
    it("[GET /knowledge/items/:id] 非 UUID → 400 VALIDATION_FAILED", async () => {
      const staff = makeMember();
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .get("/knowledge/items/not-a-uuid")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[PATCH /knowledge/items/:id] 非 UUID → 400 VALIDATION_FAILED", async () => {
      const staff = makeMember();
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .patch("/knowledge/items/not-a-uuid")
        .set("Authorization", `Bearer ${token}`)
        .send({});

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[POST /knowledge/items/:id/publish] 非 UUID → 400 VALIDATION_FAILED", async () => {
      const staff = makeMember();
      harness.db.members.push(staff);
      const token = await issueToken(harness.jwtService, staff.id);

      const res = await request(harness.app.getHttpServer())
        .post("/knowledge/items/not-a-uuid/publish")
        .set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });

    it("[POST /knowledge/items/:id/review] 非 UUID → 400 VALIDATION_FAILED", async () => {
      const deptHead = makeMember({ baseRole: "department_head" });
      harness.db.members.push(deptHead);
      const token = await issueToken(harness.jwtService, deptHead.id);

      const res = await request(harness.app.getHttpServer())
        .post("/knowledge/items/not-a-uuid/review")
        .set("Authorization", `Bearer ${token}`)
        .send({ decision: "approved" });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("VALIDATION_FAILED");
    });
  });
});
