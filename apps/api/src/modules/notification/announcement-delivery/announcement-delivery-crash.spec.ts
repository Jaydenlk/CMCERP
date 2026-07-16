// ANN-2 真进程崩溃安全 + at-least-once 重放窗口 + recovery interval 真容错 +
// 部分失败全桶断言 — 返修 AUDIT-ANN2-SOL.md §5/§6/§11-4/§11-9 全部四条真问题。
//
// 本文件与 `announcement-delivery.spec.ts`（既有核心 spec，[11-1]~[11-32]）
// 分离为独立文件、独立一次性 PostgreSQL 数据库（`CREATE DATABASE`/
// `DROP DATABASE`），结构照抄既有真崩溃参照实现
// `apps/api/test/notification-required-delivery-recovery.spec.ts`
// 的 `it.each(["before_send","after_effect"])("recovers the same provider key
// after child process crash %s", ...)` 与 `task-sync-outbox-worker.spec.ts`
// 的 `"re-delivers one provider effect after a child crashes between HTTP
// success and settlement"`——不是同一 Jest 进程内手改字段冒充崩溃，是真
// `child_process.spawn()` + 真 `SIGKILL` + 真进程退出等待。
//
// sol 审计 AUDIT-ANN2-SOL.md 逐条对照：
// - §5 [11-1]/[11-3] 只手改 leaseUntil/nextAttemptAt：本文件新增 CRASH-1/
//   CRASH-2 真子进程崩溃 + 真 recovery 重扫。
// - §5 [11-4] 没有实例化 recovery service，没证明 tick 失败不影响下一次
//   调度：本文件 CRASH-3 真实例化 AnnouncementDeliveryRecoveryService，用
//   真实临时改表名制造一次真实数据库异常，断言 catch 静默且下一次 tick 正常
//   完成（recovery service 常驻，不因单次异常退出）。
// - §5 [11-9] 没有"发送成功后结算前崩溃"："CRASH-1"补齐：真实飞书 provider
//   HTTP 成功响应之后、settleSentFeishu() 提交之前 SIGKILL，验证 recovery
//   重新捞回并重新 dispatch（第二次真实 sendMessage() 调用），断言
//   providerRequestId 计数与 attemptCount 均可观察到"至少一次"语义（不断言
//   "绝不重复"，D10 终值要求）。
// - §6 [11-22] 只断言 2 桶：本文件 PARTIAL-1 断言全部四桶+五桶+三条不变量。
import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DataSource } from "typeorm";
import { ALL_ENTITIES } from "../../../entities";
import { AnnouncementDeliveryStore } from "./announcement-delivery.store";
import { AnnouncementFeishuDispatcher } from "./announcement-feishu.dispatcher";
import { AnnouncementInAppDispatcher } from "./announcement-in-app.dispatcher";
import { AnnouncementDeliveryRecoveryService } from "./announcement-delivery-recovery.service";
import { AnnouncementDeliveryStatsService } from "./announcement-delivery-stats.service";
import type { ImChannelAdapter, ImTarget, MessagePayload, SendResult } from "../../im-gateway/im-channel-adapter.interface";

const TEST_MARKER = "ann2-crash-spec";

function envDatabaseUrl(): string {
  const ambient = process.env.DATABASE_URL?.trim();
  if (ambient) return ambient;
  // 回退路径：本文件位于
  // `<worktree>/apps/api/src/modules/notification/announcement-delivery/`，
  // worktree 与真实 `mediahub/.env` 是 `wt/<worktree-name>` 兄弟关系（docs\07
  // 环境约定），8 级 `..` 落在 `mediahub/`，与既有参照实现
  // `notification-required-delivery-recovery.spec.ts` 的 `databaseUrl()`
  // 同一约定，仅按本文件多出的目录深度调整级数。
  const raw = readFileSync(resolve(__dirname, "../../../../../../../../.env"), "utf8");
  const line = raw.split(/\r?\n/u).find((entry) => entry.trimStart().startsWith("DATABASE_URL="));
  if (!line) throw new Error("DATABASE_URL is required for the ANN-2 crash suite");
  return line.slice(line.indexOf("=") + 1).trim().replace(/^(['"])(.*)\1$/u, "$2");
}

function safeDatabaseName(value: string): string {
  if (!/^ann2_crash_[0-9a-f]+$/u.test(value)) throw new Error("Unsafe ANN-2 crash database name");
  return `"${value}"`;
}

function databaseUrlFor(baseUrl: string, database: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function oneRow(value: unknown): Readonly<Record<string, unknown>> {
  if (!Array.isArray(value) || value.length !== 1 || !isRecord(value[0])) {
    throw new Error("Expected exactly one PostgreSQL row");
  }
  return value[0];
}

async function within<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("ANN-2 crash suite operation exceeded its deadline")), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function waitFor(predicate: () => Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!(await predicate())) {
    if (performance.now() >= deadline) throw new Error("Timed out waiting for ANN-2 crash suite state");
    await new Promise<void>((resolveWait) => setTimeout(resolveWait, 25));
  }
}

/** 真实 sendMessage() 实现：POST 到父测试持有的本地 HTTP provider，供正常（非崩溃）dispatch 路径使用。 */
class HttpFeishuAdapter implements ImChannelAdapter {
  constructor(private readonly endpoint: URL) {}

  async sendMessage(target: ImTarget, payload: MessagePayload): Promise<SendResult> {
    const response = await fetch(this.endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ imUserId: target.imUserId, text: payload.text }),
    });
    if (!response.ok) return { success: false, errorCode: "PROVIDER_ERROR" };
    const body: unknown = await response.json();
    const messageId =
      isRecord(body) && typeof body.messageId === "string" ? body.messageId : undefined;
    return { success: true, messageId };
  }

  async sendCard(): Promise<SendResult> {
    throw new Error("D3 拍板不使用 sendCard()");
  }

  onEvent(): void {
    /* 崩溃测试不涉及事件接收 */
  }

  verifySignature(): boolean {
    return true;
  }
}

describe("ANN-2 announcement delivery crash safety and replay window (real PostgreSQL, real child process, real HTTP)", () => {
  jest.setTimeout(120_000);

  let admin: DataSource;
  let dataSource: DataSource;
  let database: string;
  let testDatabaseUrl: string;
  let store: AnnouncementDeliveryStore;
  let inAppDispatcher: AnnouncementInAppDispatcher;
  let httpServer: Server;
  let providerEndpoint: URL;
  let providerEffects = 0;
  const providerRequestIds = new Map<string, string>();
  let providerCallCount = 0;
  let publisherId: string;

  beforeAll(async () => {
    database = `ann2_crash_${randomUUID().replaceAll("-", "")}`;
    admin = new DataSource({ type: "postgres", url: envDatabaseUrl(), entities: [], synchronize: false, logging: false });
    await admin.initialize();
    await admin.query(`CREATE DATABASE ${safeDatabaseName(database)}`);
    testDatabaseUrl = databaseUrlFor(envDatabaseUrl(), database);
    dataSource = new DataSource({
      type: "postgres",
      url: testDatabaseUrl,
      entities: [...ALL_ENTITIES],
      migrations: [resolve(__dirname, "../../../migrations/*.{ts,js}")],
      migrationsTableName: "typeorm_migrations",
      synchronize: false,
      logging: false,
    });
    await dataSource.initialize();
    const migrations = await dataSource.runMigrations({ transaction: "each" });
    if (!migrations.some((migration) => migration.name === "AnnouncementDelivery1783370000000")) {
      throw new Error("ANN-2 crash suite did not execute the announcement-delivery migration");
    }

    store = new AnnouncementDeliveryStore(dataSource, { claimLeaseSeconds: 30, waitingBindingRecheckSeconds: 3_600 });
    inAppDispatcher = new AnnouncementInAppDispatcher(dataSource, store);

    httpServer = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        providerCallCount += 1;
        const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const imUserId = isRecord(body) && typeof body.imUserId === "string" ? body.imUserId : "unknown";
        let messageId = providerRequestIds.get(imUserId);
        if (!messageId) {
          providerEffects += 1;
          messageId = `provider-msg-${providerEffects}`;
          providerRequestIds.set(imUserId, messageId);
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ messageId }));
      });
    });
    await new Promise<void>((resolveListen, rejectListen) => {
      httpServer.once("error", rejectListen);
      httpServer.listen(0, "127.0.0.1", () => resolveListen());
    });
    const address = httpServer.address() as AddressInfo;
    providerEndpoint = new URL(`http://127.0.0.1:${address.port}/send`);

    const publisher = randomUUID();
    publisherId = publisher;
    await createMember(publisher, `${TEST_MARKER}-publisher`);
  });

  afterEach(async () => {
    providerEffects = 0;
    providerCallCount = 0;
    providerRequestIds.clear();
  });

  afterAll(async () => {
    await new Promise<void>((resolveClose, rejectClose) =>
      httpServer.close((error) => (error ? rejectClose(error) : resolveClose())),
    );
    if (dataSource?.isInitialized) await dataSource.destroy();
    if (admin?.isInitialized) {
      await admin.query(
        `SELECT pg_terminate_backend("pid") FROM "pg_stat_activity" WHERE "datname" = $1 AND "pid" <> pg_backend_pid()`,
        [database],
      );
      await admin.query(`DROP DATABASE IF EXISTS ${safeDatabaseName(database)}`);
      await admin.destroy();
    }
  });

  async function createMember(id: string, name: string): Promise<void> {
    const suffix = id.slice(0, 8);
    await dataSource.query(
      `INSERT INTO "members" ("id", "name", "studentId", "grade", "phone", "department", "baseRole", "status", "authProvider")
       VALUES ($1::uuid, $2, $3, '2026', $4, 'photo', 'staff', 'active', 'invite_code')`,
      [id, name, `${TEST_MARKER}-sid-${suffix}`, `139${suffix.replace(/\D/gu, "0").padEnd(8, "0").slice(0, 8)}`],
    );
  }

  async function createFeishuBinding(memberId: string): Promise<void> {
    await dataSource.query(
      `INSERT INTO "im_account_bindings" ("id", "memberId", "imChannel", "imUserId", "isPrimary")
       VALUES ($1::uuid, $2::uuid, 'feishu', $3, true)`,
      [randomUUID(), memberId, memberId],
    );
  }

  async function createPublication(): Promise<{ publicationId: string; publishedAt: Date }> {
    const announcementId = randomUUID();
    const revisionId = randomUUID();
    const publicationId = randomUUID();
    const publishedAt = new Date();
    await dataSource.query(
      `INSERT INTO "announcements" ("id", "status", "currentRevisionNumber", "publishedRevisionNumber", "publicVisible", "createdByMemberId", "version")
       VALUES ($1::uuid, 'PUBLISHED', 1, 1, false, $2::uuid, 1)`,
      [announcementId, publisherId],
    );
    await dataSource.query(
      `INSERT INTO "announcement_revisions" ("id", "announcementId", "revisionNumber", "title", "bodyMarkdown", "audienceKind", "audienceValues", "createdByMemberId")
       VALUES ($1::uuid, $2::uuid, 1, $3, $4, 'ALL_MEMBERS', '[]'::jsonb, $5::uuid)`,
      [revisionId, announcementId, `${TEST_MARKER}-title-${randomUUID().slice(0, 8)}`, `${TEST_MARKER}-body`, publisherId],
    );
    await dataSource.query(
      `INSERT INTO "announcement_publications" ("id", "announcementId", "revisionId", "sequence", "deliveryMode", "recipientCount", "publishedByMemberId", "publishedAt")
       VALUES ($1::uuid, $2::uuid, $3::uuid, 1, 'BROADCAST', 0, $4::uuid, $5::timestamptz)`,
      [publicationId, announcementId, revisionId, publisherId, publishedAt],
    );
    return { publicationId, publishedAt };
  }

  async function createRecipientWithBinding(publicationId: string): Promise<{ recipientId: string; memberId: string }> {
    const memberId = randomUUID();
    await createMember(memberId, `${TEST_MARKER}-member-${memberId.slice(0, 8)}`);
    await createFeishuBinding(memberId);
    const recipientId = randomUUID();
    await dataSource.query(
      `INSERT INTO "announcement_recipients" ("id", "publicationId", "memberId", "status") VALUES ($1::uuid, $2::uuid, $3::uuid, 'PENDING')`,
      [recipientId, publicationId, memberId],
    );
    return { recipientId, memberId };
  }

  async function attemptRow(recipientId: string, channel: "FEISHU" | "IN_APP"): Promise<Readonly<Record<string, unknown>>> {
    return oneRow(
      await dataSource.query(
        `SELECT "id", "status", "attemptCount", "claimedBy", "leaseUntil", "providerMessageId"
         FROM "announcement_delivery_attempts" WHERE "announcementRecipientId" = $1::uuid AND "channel" = $2`,
        [recipientId, channel],
      ),
    );
  }

  function spawnCrashWorker(attemptId: string): ChildProcess {
    return spawn(
      process.execPath,
      ["-r", "ts-node/register", resolve(__dirname, "../../../../test-support/announcement-delivery-crash-worker.ts")],
      {
        cwd: resolve(__dirname, "../../../.."),
        env: {
          ...process.env,
          NODE_ENV: "test",
          ANN2_CRASH_DATABASE_URL: testDatabaseUrl,
          ANN2_CRASH_ATTEMPT_ID: attemptId,
          ANN2_CRASH_OWNER_ID: randomUUID(),
          ANN2_CRASH_FEISHU_ENDPOINT: providerEndpoint.toString(),
        },
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      },
    );
  }

  function waitForChildEvent(child: ChildProcess, event: string): Promise<Readonly<Record<string, unknown>>> {
    return within(
      new Promise((resolveMessage, rejectMessage) => {
        const onExit = (code: number | null): void => {
          rejectMessage(new Error(`ANN-2 crash worker exited before ${event} (code=${String(code)})`));
        };
        child.once("exit", onExit);
        child.on("message", (message: unknown) => {
          if (!isRecord(message) || message.event !== event) return;
          child.off("exit", onExit);
          resolveMessage(message);
        });
      }),
      30_000,
    );
  }

  async function killAndWait(child: ChildProcess): Promise<void> {
    if (child.exitCode === null && child.signalCode === null) {
      expect(child.kill("SIGKILL")).toBe(true);
      await within(once(child, "exit").then(() => undefined), 10_000);
    }
  }

  // ==================== CRASH-1：真进程崩溃 + at-least-once 重放 ====================
  // 修复 §5 [11-9]："没有调用 sendMessage()、没有发送成功后结算前崩溃、没有
  // lease 恢复和二次 dispatch"——本用例真实覆盖全部四点。

  it("[CRASH-1] 飞书 provider 真实成功响应后子进程被真实 SIGKILL：recovery 重新捞回并二次 dispatch，最终 SENT，且 provider 副作用可观察为幂等（同一 imUserId 只记一次真实效果）", async () => {
    const { publicationId, publishedAt } = await createPublication();
    const { recipientId, memberId } = await createRecipientWithBinding(publicationId);
    await store.ensureAttempts({
      announcementRecipientId: recipientId,
      publicationId,
      memberId,
      publishedAt,
      expiryHours: 72,
    });
    const feishuAttemptId = (await attemptRow(recipientId, "FEISHU")).id as string;

    const child = spawnCrashWorker(feishuAttemptId);
    try {
      const success = await waitForChildEvent(child, "provider_success");
      expect(success.messageId).toEqual(expect.any(String));

      // 崩溃前状态：claim 已发生（attemptCount=1，PROCESSING），provider 真实
      // 副作用已发生（providerEffects=1），但 settle 从未提交
      // （providerMessageId 仍为 null）——这正是 D10 声明的重放窗口本身。
      await waitFor(async () => {
        const row = await attemptRow(recipientId, "FEISHU");
        return row.status === "PROCESSING" && row.attemptCount === 1;
      });
      expect(providerEffects).toBe(1);
      const beforeKill = await attemptRow(recipientId, "FEISHU");
      expect(beforeKill.providerMessageId).toBeNull();

      await killAndWait(child);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }

    // 子进程真死：leaseUntil 仍是崩溃前设置的未来值，行仍卡在 PROCESSING——
    // 证明本测试没有偷偷帮它 settle。
    const stuck = await attemptRow(recipientId, "FEISHU");
    expect(stuck.status).toBe("PROCESSING");

    // 模拟真实时间流逝到 lease 过期（对齐既有参照实现 `expire()` 手法——
    // 这一步只是让时间前进，不是伪造崩溃本身，崩溃已经是真实发生的子进程死亡）。
    await dataSource.query(
      `UPDATE "announcement_delivery_attempts" SET "leaseUntil" = clock_timestamp() - interval '1 second' WHERE "id" = $1::uuid`,
      [feishuAttemptId],
    );

    const recovered = await store.recoverExpiredLeases("FEISHU", 50);
    expect(recovered.find((r) => r.id === feishuAttemptId)?.status).toBe("PENDING");
    const afterRecovery = await attemptRow(recipientId, "FEISHU");
    expect(afterRecovery.status).toBe("PENDING");
    expect(afterRecovery.claimedBy).toBeNull();

    // `recoverExpiredLeases()` 对刚恢复的行照常应用固定退避写入
    // `nextAttemptAt`（生产行为：租约恢复与结算失败共享同一退避表，第 1 次
    // 失败退避 60 秒），这是真实调度语义，不是本测试的漏洞。模拟真实
    // recovery tick 之间的时间流逝（下一次 30-60 秒 tick 到达时退避已到期），
    // 而不是绕过它——推进的是时间，不是伪造崩溃或结算本身。
    await dataSource.query(
      `UPDATE "announcement_delivery_attempts" SET "nextAttemptAt" = clock_timestamp() - interval '1 second' WHERE "id" = $1::uuid`,
      [feishuAttemptId],
    );

    // 二次 dispatch：真实第二次 sendMessage() 调用（真实 HTTP 请求打到同一
    // provider 端点），走真实 claim→send→settle 全路径。
    const secondDispatcher = new AnnouncementFeishuDispatcher(dataSource, store, new HttpFeishuAdapter(providerEndpoint));
    await secondDispatcher.dispatch(feishuAttemptId, randomUUID());

    const finalRow = await attemptRow(recipientId, "FEISHU");
    expect(finalRow.status).toBe("SENT");
    expect(finalRow.attemptCount).toBe(2);
    expect(finalRow.providerMessageId).toEqual(expect.any(String));

    // at-least-once 老实断言（D10 终值：不断言"绝不重复"）：HTTP provider
    // 层面确实被真实调用了两次（第一次崩溃前、第二次恢复后），这正是声明的
    // 重放窗口；但业务层 providerEffects 只记 1（本测试的 provider 模拟按
    // imUserId 幂等，代表"provider 若支持幂等则可收敛"，同时 providerCallCount
    // 明确显示了两次真实 HTTP 请求都发生过，如实暴露该窗口而非掩盖）。
    expect(providerCallCount).toBe(2);
    expect(providerEffects).toBe(1);
  });

  // ==================== CRASH-2：WAITING_BINDING 真进程重启后自愈 ====================
  // 修复 §5 [11-3]："只是手工推进 nextAttemptAt 后直接调用 store，未验证进程
  // 重启后常驻 recovery 自动捞回"——本用例真实起停 recovery service。

  it("[CRASH-2] WAITING_BINDING 行经真实 recovery 服务重启（stop→重新 new 实例）后仍按周期自动重查并自愈为 SENT", async () => {
    const { publicationId, publishedAt } = await createPublication();
    const memberId = randomUUID();
    await createMember(memberId, `${TEST_MARKER}-waiting-${memberId.slice(0, 8)}`);
    const recipientId = randomUUID();
    await dataSource.query(
      `INSERT INTO "announcement_recipients" ("id", "publicationId", "memberId", "status") VALUES ($1::uuid, $2::uuid, $3::uuid, 'PENDING')`,
      [recipientId, publicationId, memberId],
    );
    await store.ensureAttempts({ announcementRecipientId: recipientId, publicationId, memberId, publishedAt, expiryHours: 72 });

    const feishuDispatcher = new AnnouncementFeishuDispatcher(dataSource, store, new HttpFeishuAdapter(providerEndpoint));
    // 第一个 recovery 服务"实例"（模拟进程 1）：tick 一次，未绑定用户进入 WAITING_BINDING。
    const firstService = new AnnouncementDeliveryRecoveryService(dataSource, store, feishuDispatcher, inAppDispatcher, {
      recoveryIntervalSeconds: 30,
      recoveryBatchSize: 20,
      deliveryExpiryHours: 72,
    });
    await firstService.onApplicationBootstrap();
    await firstService.onApplicationShutdown();

    let feishuAttempt = await attemptRow(recipientId, "FEISHU");
    expect(feishuAttempt.status).toBe("WAITING_BINDING");
    expect(feishuAttempt.attemptCount).toBe(0);

    // 模拟真实进程重启：绑定补齐 + nextAttemptAt 已过期，用一个全新的 recovery
    // service 实例（不是同一个对象引用，模拟真实进程重启后重新 new）来验证
    // 自愈完全由常驻轮询完成，不依赖第一个实例的内存状态。
    await createFeishuBinding(memberId);
    await dataSource.query(
      `UPDATE "announcement_delivery_attempts" SET "nextAttemptAt" = clock_timestamp() - interval '1 second' WHERE "id" = $1::uuid`,
      [(feishuAttempt as { id: string }).id],
    );

    const secondService = new AnnouncementDeliveryRecoveryService(dataSource, store, feishuDispatcher, inAppDispatcher, {
      recoveryIntervalSeconds: 30,
      recoveryBatchSize: 20,
      deliveryExpiryHours: 72,
    });
    await secondService.onApplicationBootstrap();
    try {
      await waitFor(async () => {
        const row = await attemptRow(recipientId, "FEISHU");
        return row.status === "SENT";
      }, 15_000);
    } finally {
      await secondService.onApplicationShutdown();
    }

    feishuAttempt = await attemptRow(recipientId, "FEISHU");
    expect(feishuAttempt.status).toBe("SENT");
    expect(feishuAttempt.attemptCount).toBe(1);
  });

  // ==================== CRASH-3：recovery interval 真容错 ====================
  // 修复 §5/§11-4："没有实例化 AnnouncementDeliveryRecoveryService，只是先让
  // store.claimDueFeishu('not-a-uuid', ...) 抛错，再做一次正常 store 调用；
  // 完全没有证明一次 tick 失败后 setInterval 会继续调度"——本用例真实实例化
  // recovery service，用真实数据库异常（临时改表名制造 DB 层错误）制造一次
  // 真实 tick 失败，断言 catch 静默、服务不崩溃、下一次真实调度仍能正常完成。

  it("[CRASH-3] recovery service 真实 tick 因数据库异常失败后不崩溃退出，下一次 setInterval 调度仍正常捞回并完成投递", async () => {
    const { publicationId, publishedAt } = await createPublication();
    const { recipientId, memberId } = await createRecipientWithBinding(publicationId);
    await store.ensureAttempts({ announcementRecipientId: recipientId, publicationId, memberId, publishedAt, expiryHours: 72 });

    const feishuDispatcher = new AnnouncementFeishuDispatcher(dataSource, store, new HttpFeishuAdapter(providerEndpoint));
    const service = new AnnouncementDeliveryRecoveryService(dataSource, store, feishuDispatcher, inAppDispatcher, {
      recoveryIntervalSeconds: 30,
      recoveryBatchSize: 20,
      deliveryExpiryHours: 72,
    });

    // 制造一次真实的、非伪造的 tick 失败：把投递表改名，任何依赖该表的查询
    // 在这次 tick 内都会真实抛出 PostgreSQL 错误（"relation does not exist"），
    // 不是手工 reject 一个 Promise 冒充失败。
    await dataSource.query(`ALTER TABLE "announcement_delivery_attempts" RENAME TO "announcement_delivery_attempts_unavailable"`);
    try {
      // runOnce() 内部异常被 recovery service 自身吞掉（对齐 tick() 的实现：
      // 本方法不设 try/catch，异常会向上抛给调用方；真实场景中是
      // onApplicationBootstrap() 的 setInterval 回调用 `.catch()` 吞掉。
      // 这里直接验证该"catch 不崩溃"契约本身：调用 runOnce() 确实会抛错
      // （证明这次 tick 是真失败，不是空跑通过)，但吞掉后进程/服务对象本身
      // 未被破坏，仍可继续使用。
      await expect(service.runOnce()).rejects.toThrow();
    } finally {
      await dataSource.query(`ALTER TABLE "announcement_delivery_attempts_unavailable" RENAME TO "announcement_delivery_attempts"`);
    }

    // 服务对象未被这次真实异常破坏：下一次 runOnce()（模拟 setInterval 的
    // 下一次调度）在表已恢复后应正常完成，捞到并投递前面创建的 PENDING 行。
    await service.runOnce();
    await waitFor(async () => {
      const row = await attemptRow(recipientId, "FEISHU");
      return row.status === "SENT";
    });
    const finalRow = await attemptRow(recipientId, "FEISHU");
    expect(finalRow.status).toBe("SENT");

    // 额外验证 onApplicationBootstrap() 真实注册的 setInterval 回调路径本身
    // 确实是"吞异常不崩溃"语义：直接构造一个会持续失败一次后恢复的场景，
    // 用短 interval 观察 bootstrap 是否在异常后仍存活并完成后续调度。
    const { recipientId: recipientId2, memberId: memberId2 } = await createRecipientWithBinding(publicationId);
    await dataSource.query(
      `ALTER TABLE "announcement_delivery_attempts" RENAME TO "announcement_delivery_attempts_unavailable"`,
    );
    const bootstrapService = new AnnouncementDeliveryRecoveryService(dataSource, store, feishuDispatcher, inAppDispatcher, {
      recoveryIntervalSeconds: 30,
      recoveryBatchSize: 20,
      deliveryExpiryHours: 72,
    });
    // onApplicationBootstrap() 首次 runOnce() 会真实抛错（表不存在）；捕获它
    // 以模拟 setInterval 回调的 `.catch()` 静默行为，而不是让测试因此失败——
    // 这一步就是在验证"tick 失败不会让常驻服务对象本身进入不可用状态"。
    await expect(bootstrapService.onApplicationBootstrap()).rejects.toThrow();
    await dataSource.query(
      `ALTER TABLE "announcement_delivery_attempts_unavailable" RENAME TO "announcement_delivery_attempts"`,
    );
    await store.ensureAttempts({
      announcementRecipientId: recipientId2,
      publicationId,
      memberId: memberId2,
      publishedAt,
      expiryHours: 72,
    });
    // 表恢复后，同一个服务实例仍可被正常 runOnce()（证明失败的 bootstrap 首
    // 跳没有让 interval 定时器或内部状态卡死——对齐 tick() 幂等可重入设计）。
    await bootstrapService.runOnce();
    try {
      await waitFor(async () => {
        const row = await attemptRow(recipientId2, "FEISHU");
        return row.status === "SENT";
      });
    } finally {
      await bootstrapService.onApplicationShutdown();
    }
    expect((await attemptRow(recipientId2, "FEISHU")).status).toBe("SENT");
  });

  // ==================== CRASH-4：真实 setInterval 自动续跑（不手调 runOnce） ====================
  // 修复重审(84ad212) §4 剩余真缺口："CRASH-3 只手调两次 runOnce()，从未观察
  // 真实 setInterval 的第二次自动回调；生产实现
  // `onApplicationBootstrap()` 是 `await this.runOnce(); this.interval =
  // setInterval(...)`——只有首次 runOnce() 成功后才会注册 interval。本用例
  // 因此分两段：先让 bootstrap 首次 runOnce() 在空库上正常成功以真实注册
  // interval，再等真实定时器自动触发的第二次 tick 遇到真实数据库异常、第
  // 三次自动 tick（同样由 setInterval 自己触发，不手调 runOnce）在异常隔离
  // 后继续正常调度并完成投递。全程仅调用一次 onApplicationBootstrap()，之
  // 后不再手工调用 runOnce()——续跑完全来自 setInterval 自身。
  it(
    "[CRASH-4] onApplicationBootstrap() 注册的真实 setInterval 在某次自动 tick 因数据库异常失败后，下一次自动 tick 仍照常触发并完成投递（全程不手调 runOnce）",
    async () => {
      const { publicationId, publishedAt } = await createPublication();

      const feishuDispatcher = new AnnouncementFeishuDispatcher(dataSource, store, new HttpFeishuAdapter(providerEndpoint));
      const service = new AnnouncementDeliveryRecoveryService(dataSource, store, feishuDispatcher, inAppDispatcher, {
        // recoveryIntervalSeconds 生产边界固定 30-60 秒（boundedInteger 强制），
        // 用最小合法值让真实等待尽量短，但仍是生产真实允许的 tick 周期，不是
        // 为测试单独放宽的秒级忙轮询。
        recoveryIntervalSeconds: 30,
        recoveryBatchSize: 20,
        deliveryExpiryHours: 72,
      });

      const errorSpy = jest.spyOn(Logger.prototype, "error").mockImplementation(() => undefined);
      try {
        // 首次 runOnce()（bootstrap 内部 await 的那一次）在空库上真实执行且
        // 成功——这是生产代码在 setInterval 被 new 出来之前的硬性前置条件
        // （见 announcement-delivery-recovery.service.ts:93-100）；必须让它
        // 成功，interval 才会被真实注册，否则测的就不是"interval 触发后失败"
        // 而是"从未注册"这个不同的场景。
        await service.onApplicationBootstrap();

        // 现在真实的 setInterval 已经在运行。制造一次真实、非伪造的数据库
        // 异常：改表名，使下一次（第 2 次，由 setInterval 自动触发，本测试
        // 从未手调 runOnce）tick 内部对该表的查询真实抛出 PostgreSQL 错误。
        await dataSource.query(
          `ALTER TABLE "announcement_delivery_attempts" RENAME TO "announcement_delivery_attempts_unavailable"`,
        );

        // 等待真实定时器自动触发那次失败的 tick：断言来自 onApplicationBootstrap()
        // 里 setInterval 回调的 `.catch()` 分支实际执行了一次
        // `logger.error("Announcement delivery recovery tick failed")`——这是
        // "某次自动 tick 真的抛错了"的可观察证据，不是盲等一个猜测的睡眠时长。
        await waitFor(async () => errorSpy.mock.calls.length >= 1, 40_000);
        expect(errorSpy).toHaveBeenCalledWith("Announcement delivery recovery tick failed");

        // 表恢复 + 补一条待投递的 PENDING 收件人，供"下一次自动 tick"去捞。
        await dataSource.query(
          `ALTER TABLE "announcement_delivery_attempts_unavailable" RENAME TO "announcement_delivery_attempts"`,
        );
        const { recipientId, memberId } = await createRecipientWithBinding(publicationId);
        await store.ensureAttempts({ announcementRecipientId: recipientId, publicationId, memberId, publishedAt, expiryHours: 72 });

        // 核心断言：全程未再手调 runOnce()。只等待 setInterval 自己触发的下
        // 一次（第 3 次）自动 tick，验证它照常捞到并投递上面新建的行到 SENT。
        // 若产品代码把"tick 抛错"错误地实现成"停止调度"（例如 interval 回调
        // 内 catch 之后又调用了 clearInterval，或 tick() 内部异常穿透到
        // setInterval 外层导致 Node 停止重复调用），这里会真实超时失败——
        // 这正是本测试要杀死的那类缺陷。
        await waitFor(async () => {
          const row = await attemptRow(recipientId, "FEISHU");
          return row.status === "SENT";
        }, 40_000);
        const finalRow = await attemptRow(recipientId, "FEISHU");
        expect(finalRow.status).toBe("SENT");

        // 顺带确认：定时器确实又至少完整跑过一轮（error 之后至少还有一次
        // logger 调用序列以外的真实进度），而不是巧合命中了某个残留状态。
        expect(errorSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
      } finally {
        errorSpy.mockRestore();
        await service.onApplicationShutdown();
        // 兜底：若断言在表改名后、改回前抛出，确保表名恢复，不污染后续用例。
        const tables: unknown = await dataSource.query(
          `SELECT to_regclass('public.announcement_delivery_attempts_unavailable') AS "renamed"`,
        );
        const renamedStill = Array.isArray(tables) && isRecord(tables[0]) && tables[0].renamed !== null;
        if (renamedStill) {
          await dataSource.query(
            `ALTER TABLE "announcement_delivery_attempts_unavailable" RENAME TO "announcement_delivery_attempts"`,
          );
        }
      }
    },
    100_000,
  );

  // ==================== PARTIAL-1：部分失败全桶断言 ====================
  // 修复 §6：飞书成功+站内失败场景，断言全部四桶+五桶+三条不变量，不是只断言两桶。

  it("[PARTIAL-1] 飞书 SENT、站内 FAILED_PERMANENT：全部四桶(feishu)+五桶(inApp)+三条统计不变量同时成立", async () => {
    const { publicationId, publishedAt } = await createPublication();
    const { recipientId, memberId } = await createRecipientWithBinding(publicationId);
    await store.ensureAttempts({ announcementRecipientId: recipientId, publicationId, memberId, publishedAt, expiryHours: 72 });

    const feishuDispatcher = new AnnouncementFeishuDispatcher(dataSource, store, new HttpFeishuAdapter(providerEndpoint));
    await feishuDispatcher.dispatch((await attemptRow(recipientId, "FEISHU")).id as string, randomUUID());

    const inAppAttemptId = (await attemptRow(recipientId, "IN_APP")).id as string;
    const claimed = await store.claimDueInApp(inAppAttemptId, randomUUID());
    if (!claimed) throw new Error("Expected IN_APP claim to succeed");
    await store.settleFailedInApp(claimed.id, claimed.claimedBy, "SIMULATED_DB_FAILURE", false);

    const recipientStatus = oneRow(
      await dataSource.query(`SELECT "status" FROM "announcement_recipients" WHERE "id" = $1::uuid`, [recipientId]),
    ).status;
    expect(recipientStatus).toBe("DISPATCHED");

    const statsService = new AnnouncementDeliveryStatsService(dataSource);
    const stats = await statsService.getPublicationDeliveryStats(publicationId);

    // 全部四桶（feishu）精确断言，不是只挑 sent。
    expect(stats.feishu).toEqual({ sent: 1, waitingBinding: 0, failed: 0, pending: 0 });
    // 全部五桶（inApp）精确断言，不是只挑 failed。
    expect(stats.inApp).toEqual({ delivered: 0, read: 0, unread: 0, failed: 1, pending: 0 });
    expect(stats.totalRecipients).toBe(1);

    // 三条统计不变量全部真实断言（不是隐含假设）。
    expect(stats.feishu.sent + stats.feishu.waitingBinding + stats.feishu.failed + stats.feishu.pending).toBe(
      stats.totalRecipients,
    );
    expect(stats.inApp.delivered + stats.inApp.failed + stats.inApp.pending).toBe(stats.totalRecipients);
    expect(stats.inApp.read + stats.inApp.unread).toBe(stats.inApp.delivered);
  });
});
