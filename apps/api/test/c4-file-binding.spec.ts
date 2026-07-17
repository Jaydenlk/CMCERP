// ============================================================================
// C-4 返修（AUDIT-C4 FAIL 根因回归）——`bindToEntity()` 真实业务路径接线。
// ----------------------------------------------------------------------------
// 背景：`AUDIT-C4.md` 独立审计发现 `equipment.service.ts`/`timetable.service.ts`/
// `contribution.service.ts` 三处业务接线此前只调用 `FilesService.assertFileExists()`
// 校验存在性，从未调用 `bindToEntity()` 写 `uploaded_files.entityType`/`entityId`，
// 导致 R9"对关联业务实体有可见权限的成员可下载"这条授权分支在生产环境永远
// 拿不到匹配行、恒 403（功能性拒绝漏洞，非越权漏洞）。`files.spec.ts` 里的
// R9 断言全部靠手动 poke `fileRow.entityType`/`entityId` 到 fake DB 绕过了真实
// 绑定路径，测试验证的是"如果绑定发生了权限判断对不对"，从未验证"绑定真的
// 会发生"——这正是本文件要补的缺口。
//
// 设计（同 `privacy-sweep.spec.ts` Option 1 精化版）：真启完整 `AppModule` +
// 真实本地 Postgres/Redis + 真实 HTTP（supertest），只 override 外连
// provider（飞书 WS env-gate 天然关闭 / BullMQ 队列 no-op / auth REDIS_CLIENT
// 换 ioredis-mock）。全程走真实业务创建端点（`POST /files` → `POST
// /equipment/borrow-records` / `POST /org/timetable/submissions` / `POST
// /badges`），不手动摆 DB 行，用真实 `DataSource` 查库核实绑定结果，再用
// 真实 `GET /files/:id` HTTP 请求核实下载鉴权结果。
// ============================================================================
import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";

const FEISHU_LONGCONN_GATE_KEYS = new Set(["FEISHU_APP_ID", "FEISHU_APP_SECRET"]);
(function loadEnvSkippingFeishuLongConn(): void {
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
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    if (FEISHU_LONGCONN_GATE_KEYS.has(key)) continue;
    const value = trimmed.slice(eq + 1).trim();
    if (!(key in process.env)) process.env[key] = value;
  }
})();

import "reflect-metadata";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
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

import { Member } from "../src/modules/org/entities/member.entity";
import { RoleAssignment } from "../src/modules/org/entities/role-assignment.entity";
import { EquipmentCategory } from "../src/modules/equipment/entities/equipment-category.entity";
import { Equipment } from "../src/modules/equipment/entities/equipment.entity";
import { BorrowRecord } from "../src/modules/equipment/entities/borrow-record.entity";
import { TimetableSubmission } from "../src/modules/org/timetable/entities/timetable-submission.entity";
import { Badge } from "../src/modules/contribution/entities/badge.entity";
import { UploadedFile } from "../src/modules/files/entities/uploaded-file.entity";

const UNIQUE = randomUUID().slice(0, 8);
function u(prefix: string): string {
  return `${prefix}-${UNIQUE}-${randomUUID().slice(0, 6)}`;
}

function pngBuffer(): Buffer {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from(`fake-png-body-${UNIQUE}`),
  ]);
}

function buildNoopQueueMock(): Record<string, unknown> {
  return {
    add: async () => ({ id: "noop-job-id" }),
    getWaitingCount: async () => 0,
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
    .overrideProvider(FeishuWriteProcessor)
    .useValue({})
    .compile();

  const app = moduleRef.createNestApplication();
  await app.init();
  const dataSource = moduleRef.get<DataSource>(getDataSourceToken());
  const jwtService = moduleRef.get(JwtService);
  return { app, dataSource, jwtService };
}

async function issueToken(jwtService: JwtService, memberId: string): Promise<string> {
  return jwtService.signAsync({ sub: memberId }, { jwtid: randomUUID() });
}

function bearer(token: string): string {
  return `Bearer ${token}`;
}

let phoneSeq = 0;
// `UNIQUE` 转成 8 位数字前缀（跨套件并发跑时不同进程的 `UNIQUE` 不同，天然
// 隔离），后接 3 位自增序号，合计 11 位——不依赖字符串截断，杜绝碰撞
// （`phone` 全库唯一索引，见 `member.entity.ts`）。
const PHONE_PREFIX = String(parseInt(UNIQUE, 16) % 100000000).padStart(8, "0");
function nextPhone(): string {
  phoneSeq += 1;
  return `1${PHONE_PREFIX}${String(phoneSeq).padStart(2, "0")}`.slice(0, 11);
}

async function makeMember(
  ds: DataSource,
  overrides: Partial<Member> = {},
): Promise<Member> {
  const repo = ds.getRepository(Member);
  return repo.save(
    repo.create({
      name: overrides.name ?? "C4绑定回归-成员",
      studentId: u("S"),
      grade: "2024",
      phone: nextPhone(),
      department: "video",
      baseRole: "staff",
      authProvider: "invite_code",
      ...overrides,
    }),
  );
}

describe("C-4 返修 — bindToEntity() 真实业务路径回归（真 boot + 真 HTTP + 真 DB）", () => {
  jest.setTimeout(60_000);

  let app: INestApplication;
  let dataSource: DataSource;
  let jwtService: JwtService;
  let uploadDir: string;

  const seededMemberIds: string[] = [];
  const seededCategoryIds: string[] = [];
  const seededEquipmentIds: string[] = [];
  const seededBorrowRecordIds: string[] = [];
  const seededSubmissionIds: string[] = [];
  const seededBadgeIds: string[] = [];
  const seededFileIds: string[] = [];

  beforeAll(async () => {
    uploadDir = mkdtempSync(path.join(tmpdir(), "mediahub-c4-binding-test-"));
    process.env.UPLOAD_DIR = uploadDir;
    const harness = await buildAppHarness();
    app = harness.app;
    dataSource = harness.dataSource;
    jwtService = harness.jwtService;
  });

  afterAll(async () => {
    // 逆拓扑清理本套件写入的行，不动其他并行数据（同 privacy-sweep.spec.ts
    // 既有清理手法：按本套件生成的 id 精确 delete，不做全表清空）。
    for (const id of seededBadgeIds) {
      await dataSource.getRepository(Badge).delete({ id }).catch(() => undefined);
    }
    for (const id of seededSubmissionIds) {
      await dataSource
        .getRepository(TimetableSubmission)
        .delete({ id })
        .catch(() => undefined);
    }
    for (const id of seededBorrowRecordIds) {
      await dataSource.getRepository(BorrowRecord).delete({ id }).catch(() => undefined);
    }
    for (const id of seededEquipmentIds) {
      await dataSource.getRepository(Equipment).delete({ id }).catch(() => undefined);
    }
    for (const id of seededCategoryIds) {
      await dataSource.getRepository(EquipmentCategory).delete({ id }).catch(() => undefined);
    }
    for (const id of seededFileIds) {
      await dataSource.getRepository(UploadedFile).delete({ id }).catch(() => undefined);
    }
    for (const id of seededMemberIds) {
      await dataSource.getRepository(Member).delete({ id }).catch(() => undefined);
    }
    if (app) await app.close();
    rmSync(uploadDir, { recursive: true, force: true });
    delete process.env.UPLOAD_DIR;
  });

  async function uploadRealFile(memberId: string): Promise<string> {
    const token = await issueToken(jwtService, memberId);
    const res = await request(app.getHttpServer())
      .post("/files")
      .set("Authorization", bearer(token))
      .attach("file", pngBuffer(), { filename: `${u("photo")}.png`, contentType: "image/png" });
    expect(res.status).toBe(201);
    const fileId: string = res.body.fileId;
    seededFileIds.push(fileId);
    return fileId;
  }

  // -------------------------------------------------------------------
  // 场景 1：borrow_record —— 器材管理员（+EM）真实绑定后可下载
  // -------------------------------------------------------------------
  it("[真实端到端] 上传→POST /equipment/borrow-records 引用 fileId→查库 entityType/entityId 非 NULL→器材管理员 GET /files/:id 200", async () => {
    const uploader = await makeMember(dataSource, { baseRole: "staff" });
    const equipmentManager = await makeMember(dataSource, { baseRole: "staff" });
    const bystander = await makeMember(dataSource, { baseRole: "staff" });
    seededMemberIds.push(uploader.id, equipmentManager.id, bystander.id);

    const roleRepo = dataSource.getRepository(RoleAssignment);
    const roleAssignment = await roleRepo.save(
      roleRepo.create({
        memberId: equipmentManager.id,
        roleType: "equipment_manager",
        startedAt: new Date(),
      }),
    );

    const catRepo = dataSource.getRepository(EquipmentCategory);
    const category = await catRepo.save(catRepo.create({ name: u("cat"), tier: "low_value" }));
    seededCategoryIds.push(category.id);
    const equipRepo = dataSource.getRepository(Equipment);
    const equipment = await equipRepo.save(
      equipRepo.create({ assetNo: u("EQ"), categoryId: category.id, name: "C4绑定回归-相机" }),
    );
    seededEquipmentIds.push(equipment.id);

    const fileId = await uploadRealFile(uploader.id);

    const uploaderToken = await issueToken(jwtService, uploader.id);
    const createRes = await request(app.getHttpServer())
      .post("/equipment/borrow-records")
      .set("Authorization", bearer(uploaderToken))
      .send({
        equipmentId: equipment.id,
        requestedStartAt: "2026-09-01T09:00:00.000Z",
        requestedEndAt: "2026-09-01T11:00:00.000Z",
        conditionPhotoAttachment: [fileId],
      });
    expect(createRes.status).toBe(201);
    const borrowRecordId: string = createRes.body.borrowRecord.id;
    seededBorrowRecordIds.push(borrowRecordId);

    // 真查库：绑定必须真的发生了（不是 fake-poke，是 REST 端点触发的真实
    // service 逻辑写入）。
    const fileRow = await dataSource.getRepository(UploadedFile).findOneBy({ id: fileId });
    expect(fileRow?.entityType).toBe("borrow_record");
    expect(fileRow?.entityId).toBe(borrowRecordId);

    // 设备管理员（既非上传者也非借用人）真实 HTTP 下载 → 200。
    const emToken = await issueToken(jwtService, equipmentManager.id);
    const emRes = await request(app.getHttpServer())
      .get(`/files/${fileId}`)
      .set("Authorization", bearer(emToken));
    expect(emRes.status).toBe(200);

    // 上传者本人仍 200（回归防护）。
    const uploaderRes = await request(app.getHttpServer())
      .get(`/files/${fileId}`)
      .set("Authorization", bearer(uploaderToken));
    expect(uploaderRes.status).toBe(200);

    // 无关无权成员仍 403（回归防护——绑定不应放宽越权面）。
    const bystanderToken = await issueToken(jwtService, bystander.id);
    const bystanderRes = await request(app.getHttpServer())
      .get(`/files/${fileId}`)
      .set("Authorization", bearer(bystanderToken));
    expect(bystanderRes.status).toBe(403);
    expect(bystanderRes.body.error.code).toBe("FORBIDDEN_VISIBILITY");

    await roleRepo.delete({ id: roleAssignment.id });
  });

  // -------------------------------------------------------------------
  // 场景 2：timetable_submission —— 课表归属人真实绑定后可下载
  // -------------------------------------------------------------------
  it("[真实端到端] 上传→POST /org/timetable/submissions 引用 fileId→查库 entityType/entityId 非 NULL→归属人 GET /files/:id 200", async () => {
    const submitter = await makeMember(dataSource, { baseRole: "staff" });
    const bystander = await makeMember(dataSource, { baseRole: "staff" });
    seededMemberIds.push(submitter.id, bystander.id);

    const fileId = await uploadRealFile(submitter.id);

    const token = await issueToken(jwtService, submitter.id);
    const createRes = await request(app.getHttpServer())
      .post("/org/timetable/submissions")
      .set("Authorization", bearer(token))
      .send({
        memberId: submitter.id,
        submitChannel: "bot_ocr",
        rawImageAttachment: [fileId],
        slots: [{ weekday: "mon", startHour: 8, endHour: 10, busyType: "class", label: "高数" }],
      });
    expect(createRes.status).toBe(201);
    const submissionId: string = createRes.body.submission.id;
    seededSubmissionIds.push(submissionId);

    const fileRow = await dataSource.getRepository(UploadedFile).findOneBy({ id: fileId });
    expect(fileRow?.entityType).toBe("timetable_submission");
    expect(fileRow?.entityId).toBe(submissionId);

    // 课表归属人本人（提交人本人即归属人本场景）真实 HTTP 下载 → 200。
    const selfRes = await request(app.getHttpServer())
      .get(`/files/${fileId}`)
      .set("Authorization", bearer(token));
    expect(selfRes.status).toBe(200);

    // 无关成员仍 403。
    const bystanderToken = await issueToken(jwtService, bystander.id);
    const bystanderRes = await request(app.getHttpServer())
      .get(`/files/${fileId}`)
      .set("Authorization", bearer(bystanderToken));
    expect(bystanderRes.status).toBe(403);
  });

  // -------------------------------------------------------------------
  // 场景 3：badge —— 任意已登录成员真实绑定后可下载（公开展示信息）
  // -------------------------------------------------------------------
  it("[真实端到端] 上传→POST /badges 引用 fileId（iconAttachment）→查库 entityType/entityId 非 NULL→任意 staff GET /files/:id 200", async () => {
    const deptHead = await makeMember(dataSource, { baseRole: "department_head" });
    const anyStaff = await makeMember(dataSource, { baseRole: "staff" });
    seededMemberIds.push(deptHead.id, anyStaff.id);

    const fileId = await uploadRealFile(deptHead.id);

    const dhToken = await issueToken(jwtService, deptHead.id);
    const createRes = await request(app.getHttpServer())
      .post("/badges")
      .set("Authorization", bearer(dhToken))
      .send({ name: u("徽章"), iconAttachment: [fileId] });
    expect(createRes.status).toBe(201);
    const badgeId: string = createRes.body.badge.id;
    seededBadgeIds.push(badgeId);

    const fileRow = await dataSource.getRepository(UploadedFile).findOneBy({ id: fileId });
    expect(fileRow?.entityType).toBe("badge");
    expect(fileRow?.entityId).toBe(badgeId);

    // 任意已登录成员（非上传者、非 DH+）真实 HTTP 下载徽章图标 → 200
    // （徽章公开展示，设计明确不应受限）。
    const staffToken = await issueToken(jwtService, anyStaff.id);
    const staffRes = await request(app.getHttpServer())
      .get(`/files/${fileId}`)
      .set("Authorization", bearer(staffToken));
    expect(staffRes.status).toBe(200);
  });
});
