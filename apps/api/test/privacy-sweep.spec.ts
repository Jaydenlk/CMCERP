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
//    - **刻意跳过 FEISHU_APP_ID / FEISHU_APP_SECRET**：`FeishuEventSubscriber`
//      的 onModuleInit 在这两个变量缺失时跳过 wsClient.start()（见该文件），
//      从而不建立飞书长连接、无需 teardown、app.close() 干净退出。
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
import { HttpStatus, INestApplication } from "@nestjs/common";
import { Test, TestingModule } from "@nestjs/testing";
import { JwtService } from "@nestjs/jwt";
import { getQueueToken } from "@nestjs/bullmq";
import { DataSource } from "typeorm";
import { getDataSourceToken } from "@nestjs/typeorm";
import RedisMock from "ioredis-mock";
import request from "supertest";

import { AppModule } from "../src/app.module";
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
  const rule = await ruleRepo.save(
    ruleRepo.create({
      triggerEvent: "task_dispatched",
      recipientRoleScope: ["assignee"],
      channelsInOrder: ["in_app"],
      aggregationMode: "realtime",
    }),
  );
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
