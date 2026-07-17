// `feishu-write-worker-restart.integration.spec.ts` —— G47：`FeishuWriteProcessor`
// （`apps/api/src/modules/knowledge/queue/feishu-write.processor.ts`）真实
// 强杀/重复投递测试，验证飞书 Wiki 写入"崩溃后绝不自动重建"的新设计。
//
// === 换设计背景（codex-56/sol 两轮独立审计，两轮均 FAIL，本文件是换设计
// 产物，不是打补丁）===
// 第一轮：原实现在同一进程内手工重置内存仓储冒充"崩溃"（不是真实强杀），
// 且崩溃恢复靠裸标题匹配找回节点，两个不同 knowledge item 标题恰好相同会
// 互相绑错。
// 第二轮（返修版）：换成真实子进程 + 真实 SIGKILL + BullMQ 真实 stalled-job
// 重放（这部分被 sol 判 PASS，本文件继续沿用）；把稳定业务键（UUID）编码进
// Wiki 节点 `title` 字段做精确匹配，解决了同名误绑定，但核心孤儿窗口仍未
// 关闭——`listAllChildren` 没有任何 VERIFIED 的读后写一致性 SLA（docs/20:27
// 只说"GET 可重试"，不是"创建后立即可见"），节点 `title` 字段也可能不回填
// （`feishu-wiki.client.ts` `parseNodeRecord()` 把 `title` 处理为
// `optionalString`）。sol 实测：退避预算耗尽后（约 400ms）会自动再次
// `createNode()`；且用 mutation 证明"两个真实同标题 item 交叉验证"测试把
// matcher 与 create 同时回退到裸标题旧实现后仍然通过——所谓"根治"不成立。
// sol 最终裁决：残留孤儿窗口不可接受上线，必须换成 UNKNOWN + 人工调和，或
// 服务端不可变幂等键设计（后者飞书未提供）。用户拍板：走 UNKNOWN + 人工调和。
//
// === 新设计（本文件验证的目标）===
// `feishu-write.processor.ts` 的两阶段提交第一阶段标记
// （`feishuNodeCreationStartedAt`）保留（sol 未否定这部分）。但重放时如果
// 该标记非空、`feishuDocId` 仍为空——不再调用 `listAllChildren` 探测找回、
// 不再自动二次 `createNode()`；直接标记 `feishuSyncUnknownAt`（进人工调和
// 队列，见 `RUNBOOK.md` §6）并抛 `FeishuSyncUnknownError`，把这次 job
// 处理判定为失败终止。**永不产孤儿**是硬目标：任何情况下都不允许"外部可能
// 已创建"时再自动创建第二次——本文件的核心断言就是
// `createNodeCallCount` 在整个崩溃/重放过程中恒定不变（不会有第二次
// `createNode()` HTTP 请求），以及重放阶段对飞书**零外呼**（`totalRequests
// === 0`，不止是不调用 create，是完全不发起任何请求，因为在能确定安全之前
// 就不该跟外部系统交互）。
//
// 业务键不再编码进 title——上一轮返修依赖"UUID 编码 + 精确匹配"防同名
// 误绑定，但既然新设计不再做任何按标题的探测/匹配，这个编码机制失去存在
// 意义（保留 = 冗余代码，删除）。`title` 恢复为纯展示用途的原始标题。
import "reflect-metadata";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { getQueueToken } from "@nestjs/bullmq";
import { Test, type TestingModule } from "@nestjs/testing";
import { BullModule } from "@nestjs/bullmq";
import { getRepositoryToken } from "@nestjs/typeorm";
import { Module } from "@nestjs/common";
import { DataSource } from "typeorm";
import { Queue } from "bullmq";
import type {
  FeishuClientSource,
  FeishuClients,
} from "../src/modules/integrations/feishu/feishu.module";
import { FeishuClientProvider } from "../src/modules/integrations/feishu/feishu.module";
import {
  FeishuSyncUnknownError,
  FeishuWriteProcessor,
} from "../src/modules/knowledge/queue/feishu-write.processor";
import {
  FEISHU_WRITE_QUEUE_NAME,
} from "../src/modules/knowledge/queue/feishu-write-queue.constants";
import { FEISHU_CREATE_DOC_JOB_NAME } from "../src/modules/knowledge/queue/feishu-write-queue.service";
import { KnowledgeItem } from "../src/modules/knowledge/entities/knowledge-item.entity";
import { ALL_ENTITIES } from "../src/entities";

function envValue(name: string): string {
  const ambient = process.env[name]?.trim();
  if (ambient) return ambient;
  throw new Error(`${name} is required for the real BullMQ worker suite`);
}

async function waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!predicate()) {
    if (performance.now() >= deadline) throw new Error("Timed out waiting for worker state");
    await new Promise<void>((resolveWait) => setTimeout(resolveWait, 20));
  }
}

async function within<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("Operation exceeded its test deadline")), timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function quoteDatabase(database: string): string {
  if (!/^feishu_write_worker_[0-9a-f]+$/u.test(database)) {
    throw new Error("Unsafe worker test database name");
  }
  return `"${database}"`;
}

function databaseUrlFor(baseUrl: string, database: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

/** 内存态 `KnowledgeItem` 假仓储——仅供本文件"同一进程内"用例使用，本测试
 * 关注 worker 重投递×飞书调用幂等边界，不关心真实 PostgreSQL 持久化机制
 * （那是 TypeORM 自身职责，非本卡范围）。真实强杀用例不使用本假仓储——它
 * 必须用真实 PostgreSQL，因为状态要跨真实进程边界存活（内存状态随 SIGKILL
 * 灰飞烟灭，不能承载"崩溃后重放"语义）。 */
class FakeKnowledgeItemRepo {
  private readonly rows = new Map<string, KnowledgeItem>();

  seed(item: KnowledgeItem): void {
    this.rows.set(item.id, item);
  }

  async findOneBy(where: { id: string }): Promise<KnowledgeItem | null> {
    return this.rows.get(where.id) ?? null;
  }

  async save(item: KnowledgeItem): Promise<KnowledgeItem> {
    this.rows.set(item.id, item);
    return item;
  }

  get(id: string): KnowledgeItem | undefined {
    return this.rows.get(id);
  }
}

/** 可控的假飞书客户端——记录 `createNode()`/`getClients()` 真实调用次数
 * （本测试的核心观测点：新设计要求"进入 UNKNOWN 前，对飞书零外呼"，连
 * `getClients()` 都不应该被调用）。`getNode`/`docx.getDocument`/
 * `docx.createTextChildren` 用最小桩实现满足 processor 正常创建路径的
 * 调用链。不再提供 `listAllChildren`/`seedExistingNode`——新设计下 processor
 * 不会调用它们，保留就是冗余代码（若未来回归误调用，缺失该方法会直接抛
 * `TypeError`，是额外的失败保险丝，不是本测试的主张明断言）。 */
class RecordingFeishuClientSource implements FeishuClientSource {
  createNodeCallCount = 0;
  getClientsCallCount = 0;
  private nodeCounter = 0;
  onCreateNodeCalled?: () => void;

  getClients(): FeishuClients {
    this.getClientsCallCount += 1;
    return {
      config: {
        appId: "test-app",
        appSecret: "test-secret",
        baseUrl: new URL("https://open.feishu.cn/open-apis/"),
        wikiSpaceId: "space-1",
        taskFolderNodeToken: "folder-1",
        bitableAppToken: "bitable-1",
        bitableTableId: "table-1",
      },
      wiki: {
        getNode: async () => ({
          nodeToken: "folder-1",
          objectToken: "folder-1",
          objectType: "wiki",
          spaceId: "space-1",
        }),
        createNode: async (input: { title: string }) => {
          this.createNodeCallCount += 1;
          this.nodeCounter += 1;
          this.onCreateNodeCalled?.();
          // 真实飞书行为：每次调用都产生一个**全新**的节点（无幂等键去重）——
          // 用递增 objectToken 如实建模。
          return {
            nodeToken: `node-${this.nodeCounter}`,
            objectToken: `doc-${this.nodeCounter}`,
            objectType: "docx",
            title: input.title,
            spaceId: "space-1",
          };
        },
      } as unknown as FeishuClients["wiki"],
      docx: {
        getDocument: async (documentId: string) => ({
          documentId,
          revisionId: 1,
          title: "t",
        }),
        createTextChildren: async () => undefined,
      } as unknown as FeishuClients["docx"],
      bitable: {} as FeishuClients["bitable"],
      drive: {} as FeishuClients["drive"],
      message: {} as FeishuClients["message"],
    };
  }
}

function makeKnowledgeItem(overrides: Partial<KnowledgeItem> = {}): KnowledgeItem {
  return {
    id: randomUUID(),
    itemType: "sop",
    title: "重启一致性测试条目",
    category: null,
    tags: null,
    feishuDocId: null,
    feishuNodeCreationStartedAt: null,
    feishuSyncUnknownAt: null,
    contentSummary: null,
    publishStatus: "draft",
    isImportant: false,
    createdByMemberId: randomUUID(),
    reviewedByMemberId: null,
    sourceTaskId: null,
    linkedProjectId: null,
    digestCoveredDate: null,
    digestExcludesPrivateChat: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as KnowledgeItem;
}

describe("FeishuWriteProcessor 重启一致性（真实 Redis + 真实 BullMQ Worker，G47 换设计）", () => {
  jest.setTimeout(60_000);

  const redisUrl = envValue("REDIS_URL");
  let bullPrefix: string;
  let repo: FakeKnowledgeItemRepo;
  let clientSource: RecordingFeishuClientSource;
  let module: TestingModule;
  let queue: Queue;

  async function buildModule(): Promise<void> {
    repo = new FakeKnowledgeItemRepo();
    clientSource = new RecordingFeishuClientSource();
    // 每个用例独立生成 bullPrefix（不是整个 describe 共用一个）——本文件
    // 净增到 6 个用例后，在 gates.mjs 全量并发负载下观测到过残留连接/
    // 收尾事件跨用例误报的情况（见下方 afterEach 注释），每个用例用独立
    // Redis key 前缀是更彻底的隔离，配合下面显式 `Worker.close()` 一起
    // 从两个角度收紧同一类资源竞争。
    bullPrefix = `feishu-write-restart-${randomUUID()}`;

    @Module({
      imports: [
        BullModule.forRoot({ connection: { url: redisUrl }, prefix: bullPrefix }),
        BullModule.registerQueue({ name: FEISHU_WRITE_QUEUE_NAME }),
      ],
      providers: [
        FeishuWriteProcessor,
        { provide: getRepositoryToken(KnowledgeItem), useValue: repo },
        { provide: FeishuClientProvider, useValue: clientSource },
      ],
    })
    class TestHarnessModule {}

    module = await Test.createTestingModule({ imports: [TestHarnessModule] }).compile();
    await module.init();
    queue = module.get(getQueueToken(FEISHU_WRITE_QUEUE_NAME));
  }

  afterEach(async () => {
    if (module) {
      // 实测发现（本次 G47 换设计新增 2 个"只调用 processor.execute() 不经
      // 队列"的用例后，Worker 连接开合更密集，在 gates.mjs 全量并发负载下
      // 可稳定复现）：直接 `module.close()` 不保证已经完整等到
      // `FeishuWriteProcessor`（`@Processor`/`WorkerHost`）底层 BullMQ
      // `Worker` 的 ioredis socket 异步 close 完成——个别情况下这个 close
      // 事件会在下一个用例已经开始跑之后才触发，被 Jest 记成"下一个用例"
      // 的 `Unhandled error: Connection is closed`。根治：显式先拿到
      // `WorkerHost.worker`（`@nestjs/bullmq` 公开的真实 BullMQ `Worker`
      // 实例）调用官方 `Worker.close()`（该方法保证返回前连接已完整关闭，
      // 不是 NestJS 生命周期钩子的近似等待），再让 `module.close()` 收尾
      // 其余 provider。不是加宽限期掩盖时序，是换成真正等待到位的关闭。
      const processor = module.get(FeishuWriteProcessor, { strict: false });
      if (processor?.worker) {
        await processor.worker.close().catch(() => undefined);
      }
      await module.close();
      const cleanup = new Queue(FEISHU_WRITE_QUEUE_NAME, {
        connection: { url: redisUrl },
        prefix: bullPrefix,
      });
      await cleanup.obliterate({ force: true }).catch(() => undefined);
      await cleanup.close();
    }
  });

  it("[安全区间] feishuDocId 已持久化后重投递同一 job → 幂等短路，不二次调用飞书 API", async () => {
    await buildModule();
    const item = makeKnowledgeItem({ feishuDocId: "already-created-doc" });
    repo.seed(item);

    await queue.add(
      FEISHU_CREATE_DOC_JOB_NAME,
      {
        knowledgeItemId: item.id,
        title: item.title,
        blocks: ["正文"],
        clientToken: randomUUID(),
      },
      { jobId: item.id, removeOnComplete: true, removeOnFail: true },
    );

    await waitFor(() => repo.get(item.id)?.feishuDocId === "already-created-doc");
    await new Promise((resolveWait) => setTimeout(resolveWait, 300));

    expect(clientSource.createNodeCallCount).toBe(0);
    expect(clientSource.getClientsCallCount).toBe(0);
    expect(repo.get(item.id)?.feishuDocId).toBe("already-created-doc");
  });

  it("[两阶段提交第一阶段直接证据] createNode 外呼发生前，本地标记必须已经 durable 落盘", async () => {
    await buildModule();
    const item = makeKnowledgeItem();
    repo.seed(item);

    let markerAtCallTime: Date | null | undefined;
    clientSource.onCreateNodeCalled = () => {
      markerAtCallTime = repo.get(item.id)?.feishuNodeCreationStartedAt;
    };

    const processor = module.get(FeishuWriteProcessor);
    const result = await processor.execute({
      knowledgeItemId: item.id,
      title: item.title,
      blocks: [],
      clientToken: randomUUID(),
    });

    expect(markerAtCallTime).not.toBeNull();
    expect(markerAtCallTime).not.toBeUndefined();
    expect(clientSource.createNodeCallCount).toBe(1);
    expect(result.feishuDocId).toBe(repo.get(item.id)?.feishuDocId);
  });

  it("[崩溃重放→UNKNOWN，不猜、不重建] 标记已落但 feishuDocId 仍空 → 对飞书零外呼，直接标记 feishuSyncUnknownAt 并拒绝", async () => {
    // 这是 G47 换设计的核心场景：`feishuNodeCreationStartedAt` 非空、
    // `feishuDocId` 为空——上一次执行"可能已经真实创建过节点、也可能没有"，
    // 客户端无法安全区分。旧设计（两轮均被 sol 判 FAIL）会去 listAllChildren
    // 探测、探测不到就重建，从而可能产生孤儿。新设计要求：**不做任何飞书
    // API 调用**（连 getClients() 都不该被触发），直接判定 UNKNOWN。
    await buildModule();
    const item = makeKnowledgeItem({ feishuNodeCreationStartedAt: new Date() });
    repo.seed(item);

    const processor = module.get(FeishuWriteProcessor);
    await expect(
      processor.execute({
        knowledgeItemId: item.id,
        title: item.title,
        blocks: [],
        clientToken: randomUUID(),
      }),
    ).rejects.toThrow(FeishuSyncUnknownError);

    expect(clientSource.createNodeCallCount).toBe(0);
    expect(clientSource.getClientsCallCount).toBe(0);
    expect(repo.get(item.id)?.feishuDocId).toBeNull();
    expect(repo.get(item.id)?.feishuSyncUnknownAt).not.toBeNull();
  });

  it("[UNKNOWN 标记幂等] 同一未决条目被反复重放 → 首次标记时间戳不被覆盖，仍然拒绝，不会调用飞书", async () => {
    await buildModule();
    const item = makeKnowledgeItem({ feishuNodeCreationStartedAt: new Date() });
    repo.seed(item);

    const processor = module.get(FeishuWriteProcessor);
    const jobData = {
      knowledgeItemId: item.id,
      title: item.title,
      blocks: [],
      clientToken: randomUUID(),
    };

    await expect(processor.execute(jobData)).rejects.toThrow(FeishuSyncUnknownError);
    const firstMark = repo.get(item.id)?.feishuSyncUnknownAt;
    expect(firstMark).not.toBeNull();

    await new Promise((resolveWait) => setTimeout(resolveWait, 10));

    await expect(processor.execute(jobData)).rejects.toThrow(FeishuSyncUnknownError);
    const secondMark = repo.get(item.id)?.feishuSyncUnknownAt;

    expect(secondMark).toEqual(firstMark);
    expect(clientSource.createNodeCallCount).toBe(0);
    expect(clientSource.getClientsCallCount).toBe(0);
  });

  it("[条目级隔离] 两个同名条目各自真实创建后，其中一个进入 UNKNOWN 不影响另一个的绑定，也不会触发新的 createNode 调用", async () => {
    // 上一轮返修的"根治同名误绑定"测试针对的是旧设计（按标题探测匹配）
    // 才会出现的错误绑定风险。新设计压根不做任何跨条目的探测/匹配——
    // `execute()` 只操作 `job.data.knowledgeItemId` 指向的单一行，这类
    // bug 已经结构性不可能发生。本用例改为直接验证这个不变量：A 进入
    // UNKNOWN 不会读写 B 的任何字段，也不会让 createNode 总调用数变化。
    await buildModule();
    const sameTitle = "重复标题条目";
    const itemA = makeKnowledgeItem({ title: sameTitle });
    const itemB = makeKnowledgeItem({ title: sameTitle });
    repo.seed(itemA);
    repo.seed(itemB);

    const processor = module.get(FeishuWriteProcessor);
    await processor.execute({
      knowledgeItemId: itemA.id,
      title: sameTitle,
      blocks: [],
      clientToken: randomUUID(),
    });
    expect(repo.get(itemA.id)?.feishuDocId).toBe("doc-1");

    await processor.execute({
      knowledgeItemId: itemB.id,
      title: sameTitle,
      blocks: [],
      clientToken: randomUUID(),
    });
    expect(repo.get(itemB.id)?.feishuDocId).toBe("doc-2");
    expect(clientSource.createNodeCallCount).toBe(2);

    // A 进入崩溃恢复窗口（feishuDocId 被清空但标记还在）。
    repo.seed(makeKnowledgeItem({
      id: itemA.id,
      title: sameTitle,
      feishuDocId: null,
      feishuNodeCreationStartedAt: new Date(),
    }));

    await expect(
      processor.execute({
        knowledgeItemId: itemA.id,
        title: sameTitle,
        blocks: [],
        clientToken: randomUUID(),
      }),
    ).rejects.toThrow(FeishuSyncUnknownError);

    expect(repo.get(itemA.id)?.feishuDocId).toBeNull();
    expect(repo.get(itemA.id)?.feishuSyncUnknownAt).not.toBeNull();
    // B 完全未被触及。
    expect(repo.get(itemB.id)?.feishuDocId).toBe("doc-2");
    expect(repo.get(itemB.id)?.feishuSyncUnknownAt).toBeNull();
    // 没有产生第三次 createNode 调用。
    expect(clientSource.createNodeCallCount).toBe(2);
  });
});


// === 真实强杀重放（对齐 task-sync-crash-worker.ts 崩溃语义）===
//
// 与上面几个用例的关键区别：这里不用内存假仓储、不在同一进程内手工重置
// 状态冒充崩溃——用真实独立子进程（`feishu-write-crash-worker.ts`）跑真实
// PostgreSQL + 真实 Redis + 真实 BullMQ Worker + 真实 HTTP 飞书协议客户端，
// 在 `wiki.createNode()` 真实 HTTP 请求成功返回**之后**、
// `item.feishuDocId = ...; save()` 收尾持久化**之前**的真实窗口内对该
// 子进程发送真实 `SIGKILL`；随后启动**第二个独立子进程**（同一脚本，
// `replay` 模式，不重新入队）监听同一 BullMQ 队列——BullMQ 自身的
// stalled-job 机制（锁到期自动判定"worker 已失联"、job 重新可被领取）
// 把这个孤儿 job 重新派发给它，这正是生产环境"worker 进程崩溃、另一个
// worker 实例接手"的真实机制，不是测试手工模拟重投递。
//
// G47 换设计下的核心断言：重放阶段对飞书**零外呼**（`replaySimulator`
// 全程收不到任何 HTTP 请求），`feishuDocId` 保持为空，`feishuSyncUnknownAt`
// 被置位——不是像上一轮返修那样尝试"探测找回并绑定"。
describe("FeishuWriteProcessor 真实强杀重放（真实 PostgreSQL + 真实子进程 SIGKILL，G47 换设计）", () => {
  // BullMQ 默认 `lockDuration` 30s，stalled-job 检查周期同量级——留出足够
  // 余量覆盖"起库→起模拟器→起子进程A→观测到真实窗口→SIGKILL→起子进程B→
  // 等待 stalled 机制释放锁→子进程B 处理完成"全链路真实等待时间；全量门禁
  // 并发负载下子进程冷启动（`ts-node/register` 编译 + 真实 PostgreSQL 连接）
  // 观测到过额外抖动，180s 对齐 `task-sync-outbox-worker.spec.ts` 同类真实
  // 子进程用例的既有安全余量基准。
  jest.setTimeout(180_000);

  const baseDatabaseUrl = envValue("DATABASE_URL");
  const redisUrl = envValue("REDIS_URL");
  let admin: DataSource;
  let setup: DataSource;
  let database: string;
  let testDatabaseUrl: string;

  beforeAll(async () => {
    database = `feishu_write_worker_${randomUUID().replaceAll("-", "")}`;
    admin = new DataSource({
      type: "postgres",
      url: baseDatabaseUrl,
      entities: [],
      synchronize: false,
      logging: false,
    });
    await admin.initialize();
    await admin.query(`CREATE DATABASE ${quoteDatabase(database)}`);
    testDatabaseUrl = databaseUrlFor(baseDatabaseUrl, database);
    setup = new DataSource({
      type: "postgres",
      url: testDatabaseUrl,
      entities: [...ALL_ENTITIES],
      migrations: [resolve(__dirname, "../src/migrations/*.{ts,js}")],
      migrationsTableName: "typeorm_migrations",
      synchronize: false,
      logging: false,
    });
    await setup.initialize();
    const migrations = await setup.runMigrations({ transaction: "each" });
    if (!migrations.some((migration) => migration.name === "AddFeishuSyncUnknownMarker1783410000000")) {
      throw new Error("Crash worker suite did not execute the complete migration chain");
    }
  });

  afterAll(async () => {
    if (setup?.isInitialized) await setup.destroy();
    if (admin?.isInitialized) {
      await admin.query(
        `SELECT pg_terminate_backend("pid") FROM "pg_stat_activity" WHERE "datname" = $1 AND "pid" <> pg_backend_pid()`,
        [database],
      );
      await admin.query(`DROP DATABASE IF EXISTS ${quoteDatabase(database)}`);
      await admin.destroy();
    }
  });

  async function seedKnowledgeItem(title: string): Promise<string> {
    const memberId = randomUUID();
    const itemId = randomUUID();
    const digits = memberId.replace(/\D/gu, "").padEnd(10, "0").slice(0, 10);
    await setup.query(
      `INSERT INTO "members" ("id", "name", "studentId", "grade", "phone", "department", "baseRole", "authProvider")
       VALUES ($1, 'Crash Worker Member', $2, '2026', $3, 'photo', 'staff', 'feishu_oauth')`,
      [memberId, `student-${memberId}`, `1${digits}`],
    );
    await setup.query(
      `INSERT INTO "knowledge_items" (
         "id", "itemType", "title", "isImportant", "publishStatus", "createdByMemberId"
       ) VALUES ($1, 'sop', $2, false, 'draft', $3)`,
      [itemId, title, memberId],
    );
    return itemId;
  }

  interface Simulated {
    readonly baseUrl: URL;
    readonly createNodeCalls: number;
    readonly totalRequests: number;
    close(): Promise<void>;
  }

  /** 本地飞书协议模拟器——真实 HTTP server，承载 auth/getNode/createNode/
   * docx 端点。`hangDocxGetDocument=true` 时，`docx.getDocument` 请求到达后
   * **永不响应**（把子进程钉在"wiki 节点已经真实创建成功、但 execute() 尚未
   * 走到最终 save()"这个真实窗口内），并同步触发 `onDocxGetDocument()`
   * 回调供父进程精确观测。`hangDocxGetDocument=false` 时（重放阶段）正常
   * 响应，job 能跑完。不再提供 `listAllChildren`（`/wiki/v2/.../nodes` GET）
   * 分支——新设计下 processor 在 UNKNOWN 分支不会调用它，误落到该分支的
   * GET 请求会命中末尾的 404 兜底，配合 `totalRequests` 断言暴露回归。 */
  async function startSimulator(options: {
    readonly hangDocxGetDocument: boolean;
    readonly onDocxGetDocument?: () => void;
    // 强杀模拟器与重放模拟器是两个独立的 HTTP server 实例（各自
    // `nodeCounter` 从 0 起）——若不加区分前缀，重放阶段一旦（错误地）真的
    // 调用了 createNode()，产生的新 token 会与强杀阶段第一个 token 撞名
    // （都是 `doc-1`），让 mutation 测试出现假阴性（明明产生了孤儿，
    // 断言却因为 token 字符串巧合相等而通过）。前缀强制两个模拟器的 token
    // 空间不相交，`doc-1`（强杀阶段）与任何重放阶段新建的 token 永不相等。
    readonly nodeIdPrefix: string;
  }): Promise<Simulated> {
    let createNodeCalls = 0;
    let totalRequests = 0;
    let nodeCounter = 0;
    let resolvedPort = 0;
    const server = createServer((request: IncomingMessage, response: ServerResponse) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        totalRequests += 1;
        const url = new URL(request.url ?? "", "http://simulator");
        const body: unknown = chunks.length
          ? JSON.parse(Buffer.concat(chunks).toString("utf8"))
          : undefined;

        if (url.pathname === "/open-apis/auth/v3/tenant_access_token/internal") {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({
            code: 0,
            msg: "success",
            tenant_access_token: "crash-worker-token",
            expire: 7200,
          }));
          return;
        }
        if (url.pathname === "/open-apis/wiki/v2/spaces/get_node") {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({
            code: 0,
            msg: "success",
            data: {
              node: {
                node_token: "folder-1",
                obj_token: "folder-1",
                obj_type: "wiki",
                space_id: "crash-space",
              },
            },
          }));
          return;
        }
        if (url.pathname === "/open-apis/wiki/v2/spaces/crash-space/nodes" && request.method === "POST") {
          createNodeCalls += 1;
          nodeCounter += 1;
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({
            code: 0,
            msg: "success",
            data: {
              node: {
                node_token: `${options.nodeIdPrefix}-node-${nodeCounter}`,
                obj_token: `${options.nodeIdPrefix}-doc-${nodeCounter}`,
                obj_type: "docx",
                title: isRecord(body) ? body.title : undefined,
              },
            },
          }));
          return;
        }
        if (url.pathname.startsWith("/open-apis/docx/v1/documents/")) {
          if (request.method === "GET") {
            if (options.hangDocxGetDocument) {
              // 真实强杀窗口：wiki 节点已经真实创建成功（上面的 POST 分支
              // 已经真实处理过），但 execute() 卡在这个 getDocument 请求
              // 上——故意永不响应，父进程据此精确判断真实窗口已经到达。
              options.onDocxGetDocument?.();
              return;
            }
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({
              code: 0,
              data: {
                document: {
                  document_id: url.pathname.split("/").pop(),
                  revision_id: 1,
                  title: "t",
                },
              },
            }));
            return;
          }
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ code: 0, data: { document_revision_id: 2 } }));
          return;
        }
        response.writeHead(404, { "content-type": "application/json" });
        response.end(JSON.stringify({ code: 99999, msg: "unexpected simulator request" }));
      });
    });
    await new Promise<void>((resolveListen) => {
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (address && typeof address !== "string") resolvedPort = address.port;
        resolveListen();
      });
    });
    return {
      baseUrl: new URL(`http://127.0.0.1:${resolvedPort}/open-apis/`),
      get createNodeCalls(): number {
        return createNodeCalls;
      },
      get totalRequests(): number {
        return totalRequests;
      },
      async close(): Promise<void> {
        await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
      },
    };
  }

  function spawnCrashWorker(options: {
    readonly mode: "enqueue" | "replay";
    readonly bullPrefix: string;
    readonly knowledgeItemId: string;
    readonly title: string;
    readonly feishuBaseUrl: string;
  }): ChildProcess {
    return spawn(
      process.execPath,
      [
        "-r",
        "ts-node/register",
        resolve(__dirname, "../test-support/feishu-write-crash-worker.ts"),
      ],
      {
        cwd: resolve(__dirname, ".."),
        env: {
          ...process.env,
          NODE_ENV: "test",
          REDIS_URL: redisUrl,
          FEISHU_CRASH_DATABASE_URL: testDatabaseUrl,
          FEISHU_CRASH_BULL_PREFIX: options.bullPrefix,
          FEISHU_CRASH_KNOWLEDGE_ITEM_ID: options.knowledgeItemId,
          FEISHU_CRASH_TITLE: options.title,
          FEISHU_CRASH_MODE: options.mode,
          FEISHU_BASE_URL: options.feishuBaseUrl,
          FEISHU_APP_ID: "crash-app",
          FEISHU_APP_SECRET: "crash-secret",
          FEISHU_WIKI_SPACE_ID: "crash-space",
          FEISHU_TASK_FOLDER_NODE_TOKEN: "folder-1",
          FEISHU_BITABLE_APP_TOKEN: "bitable-1",
          FEISHU_BITABLE_TABLE_ID: "table-1",
        },
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      },
    );
  }

  // 60s（非 15s）：`ts-node/register` 首次冷编译 + TypeORM 连接 PostgreSQL
  // 在全量门禁并发负载下（多个 Jest worker 争抢真实 PostgreSQL/Redis 连接）
  // 观测到过 15s 不够用的抖动，不是本文件断言语义的问题——按该文件先例的
  // 处理方式，把安全余量放宽而不改变任何断言。
  function waitForChildEvent(child: ChildProcess, event: string, timeoutMs = 60_000): Promise<void> {
    return within(
      new Promise<void>((resolveMessage, rejectMessage) => {
        const onExit = (code: number | null): void => {
          rejectMessage(new Error(`Crash worker exited before ${event} (code=${String(code)})`));
        };
        child.once("exit", onExit);
        child.on("message", (message: unknown) => {
          if (!isRecord(message) || message.event !== event) return;
          child.off("exit", onExit);
          resolveMessage();
        });
      }),
      timeoutMs,
    );
  }

  it("[真实强杀重放→UNKNOWN] createNode 成功后、feishuDocId 持久化前真实 SIGKILL 子进程 → BullMQ stalled 机制重放对飞书零外呼、标记 UNKNOWN、createNodeCallCount 恒为 1", async () => {
    const title = "真实强杀重放测试条目";
    const itemId = await seedKnowledgeItem(title);
    const bullPrefix = `feishu-write-crash-${randomUUID()}`;

    let resolveGetDocument: (() => void) | undefined;
    const getDocumentReached = new Promise<void>((resolveWait) => {
      resolveGetDocument = resolveWait;
    });
    const crashSimulator = await startSimulator({
      hangDocxGetDocument: true,
      onDocxGetDocument: () => resolveGetDocument?.(),
      nodeIdPrefix: "crash",
    });

    const child = spawnCrashWorker({
      mode: "enqueue",
      bullPrefix,
      knowledgeItemId: itemId,
      title,
      feishuBaseUrl: crashSimulator.baseUrl.toString(),
    });

    try {
      await waitForChildEvent(child, "ready");
      // 真实窗口：等到子进程真的对 docx.getDocument 发起 HTTP 请求——这个
      // 事实本身就证明 wiki.createNode() 已经真实成功返回过一次（processor
      // 的 execute() 是严格顺序执行，getDocument 在 createNode 之后，见
      // `feishu-write.processor.ts` execute() 主体）。
      await within(getDocumentReached, 30_000);
      expect(crashSimulator.createNodeCalls).toBe(1);

      const preKillRows: Array<Record<string, unknown>> = await setup.query(
        `SELECT "feishuDocId", "feishuNodeCreationStartedAt", "feishuSyncUnknownAt" FROM "knowledge_items" WHERE "id" = $1`,
        [itemId],
      );
      expect(preKillRows[0].feishuDocId).toBeNull();
      expect(preKillRows[0].feishuNodeCreationStartedAt).not.toBeNull();
      expect(preKillRows[0].feishuSyncUnknownAt).toBeNull();

      // 真实强杀——不是内存状态操纵，是操作系统级别真实终止这个进程。
      expect(child.kill("SIGKILL")).toBe(true);
      await within(once(child, "exit").then(() => undefined), 10_000);
      expect(child.killed).toBe(true);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await crashSimulator.close();
    }

    // 子进程真死后，`feishuDocId` 仍未持久化（两阶段提交第二阶段从未执行）
    // ——本地状态和"进程真的被强杀在这个窗口"完全一致，不是靠内存操纵伪造的。
    const postKillRows: Array<Record<string, unknown>> = await setup.query(
      `SELECT "feishuDocId", "feishuNodeCreationStartedAt", "feishuSyncUnknownAt" FROM "knowledge_items" WHERE "id" = $1`,
      [itemId],
    );
    expect(postKillRows[0].feishuDocId).toBeNull();
    expect(postKillRows[0].feishuNodeCreationStartedAt).not.toBeNull();
    expect(postKillRows[0].feishuSyncUnknownAt).toBeNull();

    // 重放：第二个真实独立子进程，`replay` 模式（不重新入队）。G47 换设计
    // 核心：这个模拟器全程不应该收到任何请求——processor 检测到
    // "标记已落但 feishuDocId 仍空"后直接标记 UNKNOWN、不外呼，所以
    // `replaySimulator.totalRequests` 最终必须是 0。
    const replaySimulator = await startSimulator({
      hangDocxGetDocument: false,
      nodeIdPrefix: "replay",
    });
    const replayChild = spawnCrashWorker({
      mode: "replay",
      bullPrefix,
      knowledgeItemId: itemId,
      title,
      feishuBaseUrl: replaySimulator.baseUrl.toString(),
    });

    try {
      await waitForChildEvent(replayChild, "ready");
      // BullMQ 默认 lockDuration=30s；stalled-job 检查会在锁过期后把孤儿
      // job 重新交付给这个新启动的 Worker 实例——这是真实 BullMQ 机制在
      // 真实生效，不是测试手工调用 `queue.add()` 二次入队。processor 处理
      // 该 job 时会抛 `FeishuSyncUnknownError`（job 在 BullMQ 里终结为
      // failed），本测试轮询 DB 的 `feishuSyncUnknownAt` 列，不是
      // `feishuDocId`——新设计下重放绝不会让 `feishuDocId` 变为非空。
      await waitFor2(async () => {
        const rows: Array<Record<string, unknown>> = await setup.query(
          `SELECT "feishuSyncUnknownAt" FROM "knowledge_items" WHERE "id" = $1`,
          [itemId],
        );
        return rows[0].feishuSyncUnknownAt !== null;
      }, 120_000);
    } finally {
      if (replayChild.exitCode === null && replayChild.signalCode === null) {
        replayChild.kill("SIGKILL");
      }
      await replaySimulator.close();
    }

    const finalRows: Array<Record<string, unknown>> = await setup.query(
      `SELECT "feishuDocId", "feishuSyncUnknownAt" FROM "knowledge_items" WHERE "id" = $1`,
      [itemId],
    );
    // 核心断言（G47 换设计的最终证据）：重放**没有**把 `feishuDocId` 绑定到
    // 任何节点（不像上一轮返修那样"探测找回并绑定"）——它保持为空，条目
    // 转入人工调和队列（`feishuSyncUnknownAt` 非空）。`crashSimulator.
    // createNodeCalls === 1` 已在强杀前锁定为证据；这里再断言
    // `replaySimulator.createNodeCalls === 0` 且
    // `replaySimulator.totalRequests === 0`——重放阶段对飞书发出的 HTTP
    // 请求总数为零，不止是没有二次创建，是完全没有尝试探测/外呼。若重放阶段
    // 真的误判"未找到"而重建，`replaySimulator.createNodeCalls` 会变成 1、
    // `finalRows[0].feishuDocId` 会变成 `replay-doc-1`，与下面的断言直接
    // 冲突。
    expect(finalRows[0].feishuDocId).toBeNull();
    expect(finalRows[0].feishuSyncUnknownAt).not.toBeNull();
    expect(replaySimulator.createNodeCalls).toBe(0);
    expect(replaySimulator.totalRequests).toBe(0);
  });

  async function waitFor2(
    predicate: () => Promise<boolean>,
    timeoutMs: number,
  ): Promise<void> {
    const deadline = performance.now() + timeoutMs;
    while (!(await predicate())) {
      if (performance.now() >= deadline) throw new Error("Timed out waiting for replay worker state");
      await new Promise<void>((resolveWait) => setTimeout(resolveWait, 250));
    }
  }
});
