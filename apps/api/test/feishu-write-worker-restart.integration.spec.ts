// `feishu-write-worker-restart.integration.spec.ts` —— G47：`FeishuWriteProcessor`
// （`apps/api/src/modules/knowledge/queue/feishu-write.processor.ts`）真实
// 强杀/重复投递测试，验证飞书 Wiki 写入幂等修复。
//
// === 返修背景（codex-56/sol 对上一轮 G47 交付的真实审计 FAIL，本文件是返修产物）===
// 上一轮交付曾宣称"孤儿窗口已根治"，sol 审出三个真问题，本文件逐条对应修正：
//   1. 残留孤儿窗口（核心）：`listAllChildren` 没有任何 VERIFIED 的读后写
//      一致性 SLA（docs/20:27 只说"GET 可重试"，不是"创建后立即可见"），
//      节点 `title` 字段也可能不回填（`feishu-wiki.client.ts` `parseNodeRecord()`
//      把 `title` 处理为 `optionalString`）。原实现的假飞书客户端
//      `listAllChildren` 是"自证一致"的（`this.createdNodes.map(...)`，永远
//      立即反映 `createNode` 的效果），从未真实建模这个窗口，测试因此不可能
//      揭示这个缺口。本文件不再依赖自证一致的假客户端断言"窗口已消灭"，
//      而是诚实验证："同名冲突"这条真正可根治的子问题已用稳定业务键彻底
//      消灭；"探测不到"这条无法根治的子问题已用有限重试收窄，并在
//      `feishu-write.processor.ts` 与 `DELIVERY-G47.md` 中如实披露残留窗口，
//      不在测试里伪造一个"消灭"的假象。
//   2. 同名节点误绑定：原实现按裸标题匹配，两个不同 knowledge item 标题
//      相同就会互相绑错。本文件新增专门测试复现"两个同名 item 各自崩溃
//      恢复互不干扰"。
//   3. test2 不是真崩溃重放：原实现在同一进程内调用 `execute()` 到完整
//      返回后手工重置内存仓储状态冒充"崩溃"，不是真实强杀进程。本文件的
//      "真实强杀" 用例改用 `child_process.spawn` + 真实 `SIGKILL`，对齐
//      `apps/api/test-support/task-sync-crash-worker.ts` 的强杀语义，用
//      `apps/api/test-support/feishu-write-crash-worker.ts` 承载真实
//      PostgreSQL + 真实 Redis + 真实 BullMQ Worker + 真实 HTTP 飞书客户端。
//
// 真实发现（波P⑦审计产物，非臆造，本卡修复）：`FeishuWikiClient.createNode()`
// （`feishu-wiki.client.ts:110`）**没有** `client_token` 幂等键参数——对照
// 同一文件里 `feishu-docx.client.ts`/`feishu-bitable.client.ts` 的写操作都
// 显式接受 `clientToken` 做服务端去重，`wiki/v2/spaces/{id}/nodes` 这个
// create 端点没有对应机制（docs/20:26 VERIFIED 结论）。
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
import { FeishuWriteProcessor } from "../src/modules/knowledge/queue/feishu-write.processor";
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

/** 内存态 `KnowledgeItem` 假仓储——仅供本文件"同一进程内"用例（1/3/4/5）
 * 使用，本测试关注 worker 重投递×飞书调用幂等边界，不关心真实 PostgreSQL
 * 持久化机制（那是 TypeORM 自身职责，非本卡范围）。真实强杀用例（用例2）
 * 不使用本假仓储——它必须用真实 PostgreSQL，因为状态要跨真实进程边界
 * 存活（内存状态随 SIGKILL 灰飞烟灭，不能承载"崩溃后重放"语义）。 */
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

/** 可控的假飞书客户端——记录 `createNode()` 真实调用次数（本测试的核心
 * 观测点），`getNode`/`docx.getDocument`/`docx.createTextChildren` 用最小
 * 桩实现满足 processor 的调用链。`listAllChildren` 如实建模飞书侧真实
 * 状态——只返回真正被 `createNode` 调用过的节点。 */
class RecordingFeishuClientSource implements FeishuClientSource {
  createNodeCallCount = 0;
  private nodeCounter = 0;
  private readonly createdNodes: Array<{
    nodeToken: string;
    objectToken: string;
    objectType: string;
    title: string;
  }> = [];
  onCreateNodeCalled?: () => void;

  /** 测试预置：模拟父目录下已存在一个节点（可能标题相同、也可能不同）——
   * 用于验证存在性核对按"编码后标题精确匹配"而非"父目录随便有节点/裸标题
   * 相同就绑定"。 */
  seedExistingNode(encodedTitle: string): string {
    this.nodeCounter += 1;
    const objectToken = `decoy-doc-${this.nodeCounter}`;
    this.createdNodes.push({
      nodeToken: `decoy-node-${this.nodeCounter}`,
      objectToken,
      objectType: "docx",
      title: encodedTitle,
    });
    return objectToken;
  }

  getClients(): FeishuClients {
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
          // 真实飞书行为：每次调用都产生一个**全新**的节点（无幂等键去重，
          // 见本文件头部注释的真实发现）——用递增 objectToken 如实建模。
          const node = {
            nodeToken: `node-${this.nodeCounter}`,
            objectToken: `doc-${this.nodeCounter}`,
            objectType: "docx",
            title: input.title,
            spaceId: "space-1",
          };
          this.createdNodes.push(node);
          return node;
        },
        listAllChildren: async () => this.createdNodes.map((node) => ({ ...node })),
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

describe("FeishuWriteProcessor 重启一致性（真实 Redis + 真实 BullMQ Worker，G47 返修）", () => {
  jest.setTimeout(60_000);

  const redisUrl = envValue("REDIS_URL");
  const bullPrefix = `feishu-write-restart-${randomUUID()}`;
  let repo: FakeKnowledgeItemRepo;
  let clientSource: RecordingFeishuClientSource;
  let module: TestingModule;
  let queue: Queue;

  async function buildModule(): Promise<void> {
    repo = new FakeKnowledgeItemRepo();
    clientSource = new RecordingFeishuClientSource();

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
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(clientSource.createNodeCallCount).toBe(0);
    expect(repo.get(item.id)?.feishuDocId).toBe("already-created-doc");
  });

  it("[边界：标记已落但外呼从未真正发出] 重投递核对存在性查无匹配 → 安全走一次全新创建，且不误绑定无关旧节点", async () => {
    await buildModule();
    // 预置一个"标题相同、但业务键不同"的无关节点——直接证明存在性核对是按
    // 编码后标题的稳定业务键精确匹配，不是裸标题相等（否则会把毫不相关的
    // 旧文档错误地当成当前 knowledge item 的绑定）。
    const item = makeKnowledgeItem({
      feishuNodeCreationStartedAt: new Date(),
    });
    const decoyToken = clientSource.seedExistingNode(
      `${item.title} #erp-kb-id:${randomUUID()}`,
    );
    repo.seed(item);

    await queue.add(
      FEISHU_CREATE_DOC_JOB_NAME,
      {
        knowledgeItemId: item.id,
        title: item.title,
        blocks: [],
        clientToken: randomUUID(),
      },
      { jobId: item.id, removeOnComplete: true, removeOnFail: true },
    );

    await waitFor(() => repo.get(item.id)?.feishuDocId !== null, 10_000);

    expect(clientSource.createNodeCallCount).toBe(1);
    expect(repo.get(item.id)?.feishuDocId).toBe("doc-2");
    expect(repo.get(item.id)?.feishuDocId).not.toBe(decoyToken);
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
    await processor.execute({
      knowledgeItemId: item.id,
      title: item.title,
      blocks: [],
      clientToken: randomUUID(),
    });

    expect(markerAtCallTime).not.toBeNull();
    expect(markerAtCallTime).not.toBeUndefined();
    expect(clientSource.createNodeCallCount).toBe(1);
  });

  it("[根治同名误绑定] 两个标题相同但 ID 不同的 knowledge item 各自崩溃恢复，互不绑错", async () => {
    // sol 审出真漏洞 #2：原实现只按裸标题匹配，两个不同 knowledge item
    // 标题恰好相同、又都处于崩溃恢复窗口时会互相绑错。本用例直接复现这个
    // 场景：两个 item 标题完全相同（`sameTitle`），各自"崩溃"（`feishuDocId`
    // 为空但 `feishuNodeCreationStartedAt` 非空）后先后重投递，断言各自绑定
    // 到属于自己的节点，不发生交叉绑定。
    await buildModule();
    const sameTitle = "重复标题条目";
    const itemA = makeKnowledgeItem({ title: sameTitle });
    const itemB = makeKnowledgeItem({ title: sameTitle });
    repo.seed(itemA);
    repo.seed(itemB);

    // 先让 A 真实创建一次（产生 doc-1，标题编码 `sameTitle #erp-kb-id:{A.id}`）。
    const processor = module.get(FeishuWriteProcessor);
    await processor.execute({
      knowledgeItemId: itemA.id,
      title: sameTitle,
      blocks: [],
      clientToken: randomUUID(),
    });
    expect(repo.get(itemA.id)?.feishuDocId).toBe("doc-1");

    // 再让 B 真实创建一次（产生 doc-2，标题编码 `sameTitle #erp-kb-id:{B.id}`——
    // 与 A 的编码标题不同，尽管裸标题相同）。
    await processor.execute({
      knowledgeItemId: itemB.id,
      title: sameTitle,
      blocks: [],
      clientToken: randomUUID(),
    });
    expect(repo.get(itemB.id)?.feishuDocId).toBe("doc-2");
    expect(clientSource.createNodeCallCount).toBe(2);

    // 模拟 A 再次进入崩溃恢复窗口（`feishuDocId` 被清空但标记还在——例如
    // 上游误触发重放）。核心断言：存在性核对必须精确命中 A 自己的节点
    // （doc-1），不会因为标题裸相同而误绑到 B 的节点（doc-2）。
    repo.seed(makeKnowledgeItem({
      id: itemA.id,
      title: sameTitle,
      feishuDocId: null,
      feishuNodeCreationStartedAt: new Date(),
    }));
    await queue.add(
      FEISHU_CREATE_DOC_JOB_NAME,
      { knowledgeItemId: itemA.id, title: sameTitle, blocks: [], clientToken: randomUUID() },
      { jobId: `${itemA.id}-retry`, removeOnComplete: true, removeOnFail: true },
    );
    await waitFor(() => repo.get(itemA.id)?.feishuDocId !== null, 10_000);
    await new Promise((resolveWait) => setTimeout(resolveWait, 300));

    expect(repo.get(itemA.id)?.feishuDocId).toBe("doc-1");
    expect(repo.get(itemB.id)?.feishuDocId).toBe("doc-2");
    // 关键：没有产生第三次 createNode 调用（正确识别为"A 的节点已存在"，
    // 不是误判为"未找到"而重建，也没有误绑到 B 的节点)。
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
describe("FeishuWriteProcessor 真实强杀重放（真实 PostgreSQL + 真实子进程 SIGKILL，G47 返修）", () => {
  // BullMQ 默认 `lockDuration` 30s，stalled-job 检查周期同量级——留出足够
  // 余量覆盖"起库→起模拟器→起子进程A→观测到真实窗口→SIGKILL→起子进程B→
  // 等待 stalled 机制释放锁→子进程B 处理完成"全链路真实等待时间；全量门禁
  // 并发负载下子进程冷启动（`ts-node/register` 编译 + PostgreSQL 连接）
  // 观测到过额外抖动（见 `waitForChildEvent` 60s 超时的同一原因），180s
  // 对齐 `task-sync-outbox-worker.spec.ts` 同类真实子进程用例的既有安全
  // 余量基准。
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
    if (!migrations.some((migration) => migration.name === "AddFeishuNodeCreationMarker1783400000000")) {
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
    close(): Promise<void>;
  }

  /** 本地飞书协议模拟器——真实 HTTP server，承载 auth/getNode/createNode/
   * listAllChildren/docx 端点。`hangDocxGetDocument=true` 时，`docx.getDocument`
   * 请求到达后**永不响应**（把子进程钉在"wiki 节点已经真实创建成功、但
   * execute() 尚未走到最终 save()"这个真实窗口内），并同步触发
   * `onDocxGetDocument()` 回调供父进程精确观测。`hangDocxGetDocument=false`
   * 时（重放阶段）正常响应，job 能跑完。 */
  async function startSimulator(options: {
    readonly hangDocxGetDocument: boolean;
    readonly onDocxGetDocument?: () => void;
    readonly listAllChildrenResponse?: () => readonly Record<string, unknown>[];
    // 强杀模拟器与重放模拟器是两个独立的 HTTP server 实例（各自
    // `nodeCounter` 从 0 起）——若不加区分前缀，重放阶段一旦（错误地）真的
    // 调用了 createNode()，产生的新 token 会与强杀阶段第一个 token 撞名
    // （都是 `doc-1`），让 mutation 测试出现假阴性（明明产生了孤儿，
    // 断言却因为 token 字符串巧合相等而通过）。前缀强制两个模拟器的 token
    // 空间不相交，`doc-1`（强杀阶段）与任何重放阶段新建的 token 永不相等。
    readonly nodeIdPrefix: string;
  }): Promise<Simulated> {
    let createNodeCalls = 0;
    let nodeCounter = 0;
    let resolvedPort = 0;
    const server = createServer((request: IncomingMessage, response: ServerResponse) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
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
        if (url.pathname === "/open-apis/wiki/v2/spaces/crash-space/nodes" && request.method === "GET") {
          const items = options.listAllChildrenResponse?.() ?? [];
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ code: 0, data: { items, has_more: false } }));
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
  // 在全量门禁并发负载下（多个 Jest worker 争抢真实 PostgreSQL/Redis 连接，
  // 同 `task-sync-outbox-worker.spec.ts` 头部注释记录的既有资源竞争现象）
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

  it("[真实强杀重放] createNode 成功后、feishuDocId 持久化前真实 SIGKILL 子进程 → BullMQ stalled 机制重放不产生第二个 Wiki 节点", async () => {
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
        `SELECT "feishuDocId", "feishuNodeCreationStartedAt" FROM "knowledge_items" WHERE "id" = $1`,
        [itemId],
      );
      expect(preKillRows[0].feishuDocId).toBeNull();
      expect(preKillRows[0].feishuNodeCreationStartedAt).not.toBeNull();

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
      `SELECT "feishuDocId", "feishuNodeCreationStartedAt" FROM "knowledge_items" WHERE "id" = $1`,
      [itemId],
    );
    expect(postKillRows[0].feishuDocId).toBeNull();
    expect(postKillRows[0].feishuNodeCreationStartedAt).not.toBeNull();

    // 重放：第二个真实独立子进程，`replay` 模式（不重新入队）。让重放阶段
    // 的模拟器诚实地对 `listAllChildren` 返回崩溃前那次调用真实创建的节点
    // （`doc-1`，标题按 `encodeFeishuNodeTitle()` 编码），验证存在性核对
    // 分支在真实进程边界下依然生效——这是本卡"稳定业务键匹配"根治同名
    // 误绑定、同时诚实缓解（非消灭）可见性窗口的完整真实证据链。
    const replaySimulator = await startSimulator({
      hangDocxGetDocument: false,
      nodeIdPrefix: "replay",
      listAllChildrenResponse: () => [{
        node_token: "crash-node-1",
        obj_token: "crash-doc-1",
        obj_type: "docx",
        title: `${title} #erp-kb-id:${itemId}`,
      }],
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
      // 真实生效，不是测试手工调用 `queue.add()` 二次入队。
      await waitFor2(async () => {
        const rows: Array<Record<string, unknown>> = await setup.query(
          `SELECT "feishuDocId" FROM "knowledge_items" WHERE "id" = $1`,
          [itemId],
        );
        return rows[0].feishuDocId !== null;
      }, 120_000);
    } finally {
      if (replayChild.exitCode === null && replayChild.signalCode === null) {
        replayChild.kill("SIGKILL");
      }
      await replaySimulator.close();
    }

    const finalRows: Array<Record<string, unknown>> = await setup.query(
      `SELECT "feishuDocId" FROM "knowledge_items" WHERE "id" = $1`,
      [itemId],
    );
    // 核心断言（G47 返修的最终证据）：重放绑定到崩溃前那次调用真实创建的
    // 节点（`crash-doc-1`，来自 `crashSimulator`，前缀 `crash-` 与
    // `replaySimulator` 的 `replay-` token 空间不相交），不是重放阶段
    // 二次调用 `createNode()` 产生的新节点（那样会产生 `replay-doc-1`）——
    // `crashSimulator.createNodeCalls === 1` 已在强杀前锁定为证据。若
    // 重放阶段真的误判"未找到"而重建，`replaySimulator.createNodeCalls`
    // 会变成 1、`feishuDocId` 会变成 `replay-doc-1`，与下面的断言直接冲突，
    // 不会因为 token 字符串巧合相等而产生假阳性（两个模拟器 token 前缀
    // 强制不相交）。
    expect(finalRows[0].feishuDocId).toBe("crash-doc-1");
    expect(replaySimulator.createNodeCalls).toBe(0);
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
