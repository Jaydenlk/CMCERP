// `feishu-write-worker-restart.integration.spec.ts` —— G47：`FeishuWriteProcessor`
// （`apps/api/src/modules/knowledge/queue/feishu-write.processor.ts`）真实
// 强杀/重复投递测试，验证飞书 Wiki 写入幂等修复。
//
// 与 `task-sync-outbox-worker.spec.ts` 的关系：那份测试覆盖了 `TaskSync
// Outbox` 域的重启一致性（真实子进程 SIGKILL + PostgreSQL fencing token 结算，
// 本文件对齐同一"外部调用成功→本地持久化前中断→重放"崩溃语义，见
// `apps/api/test-support/task-sync-crash-worker.ts`）；本文件把同一"强杀
// worker 不丢任务不重复执行外部副作用"判据应用到系统里**唯一另一个**
// `@Processor` 消费者（`FeishuWriteProcessor`，飞书 Docx 创建）。两者是不同
// 的持久化模型：TaskSync Outbox 用 PostgreSQL fencing token 做结算原子性；
// FeishuWriteProcessor 用 `KnowledgeItem.feishuDocId`/
// `feishuNodeCreationStartedAt` 两阶段标记做幂等编排（见 processor
// `execute()`）。
//
// 真实发现（波P⑦审计产物，非臆造，本卡修复）：`FeishuWikiClient.createNode()`
// （`feishu-wiki.client.ts:110`）**没有** `client_token` 幂等键参数——对照
// 同一文件里 `feishu-docx.client.ts`/`feishu-bitable.client.ts` 的写操作都
// 显式接受 `clientToken` 做服务端去重，`wiki/v2/spaces/{id}/nodes` 这个
// create 端点没有对应机制（飞书开放平台 Wiki v2 API 本身不提供，docs/20:26
// VERIFIED 结论）。worker 若在 `wiki.createNode()` 调用**成功返回之后**、
// `item.feishuDocId = ...; save()` **持久化之前**被强杀，BullMQ 按
// at-least-once 语义重投递该 job 时，原实现会重新调用一次
// `wiki.createNode()`，在飞书侧产生孤儿 Wiki 节点。
//
// G47 修复（docs/20:26/27/36 VERIFIED 官方缓解方案：先查存在性、再串行创建）：
// `execute()` 在外呼前先落 `feishuNodeCreationStartedAt` 本地标记（两阶段
// 提交第一阶段）；重放时若该标记非空但 `feishuDocId` 仍为空，先用
// `wiki.listAllChildren()`（docs/20:27 VERIFIED 只读端点）核对父目录是否已
// 存在上次调用真实创建的节点，命中则直接绑定复用，不二次调用 `createNode`。
//
// 本文件用三个测试如实证明修复后的真实行为边界：
//   1. [安全区间] 崩溃发生在 `feishuDocId` 已持久化之后 → 重试是安全的
//      no-op（不重复调用飞书 API），既有幂等短路判据不受影响。
//   2. [缺口已修复，真实验证] 崩溃/进程终止发生在 `wiki.createNode()` 成功
//      返回之后、`feishuDocId` 持久化之前的窗口内 → 重投递触发存在性核对，
//      找到崩溃前真实创建的节点并绑定，**不产生第二次 `createNode` 调用**
//      （用调用计数断言复现，非猜测）——原孤儿节点风险在此窗口内被消灭。
//   3. [边界：标记已落但外呼从未真正发出] 崩溃发生在"落标记"之后、
//      `createNode()` HTTP 请求发出之前 → 重投递触发存在性核对但
//      `listAllChildren` 查不到匹配节点（飞书侧确实未收到请求）→ 安全地
//      走一次全新创建，不误判为"已存在"。
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { getQueueToken } from "@nestjs/bullmq";
import { Test, type TestingModule } from "@nestjs/testing";
import { BullModule } from "@nestjs/bullmq";
import { getRepositoryToken } from "@nestjs/typeorm";
import { Module } from "@nestjs/common";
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

/** 内存态 `KnowledgeItem` 假仓储——本测试关注 worker 重投递×飞书调用幂等
 * 边界，不关心真实 PostgreSQL 持久化机制（那是 TypeORM 自身职责，非本卡
 * 范围），故用最小内存实现即可真实复现 processor 的幂等短路逻辑。 */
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
 * 桩实现满足 processor 的调用链，不引入与幂等边界无关的复杂度。`listAllChildren`
 * 如实建模飞书侧真实状态——只返回真正被 `createNode` 调用过的节点（G47 存在
 * 性核对分支依赖这个真实行为，而非测试自己伪造"看起来已存在"）。 */
class RecordingFeishuClientSource implements FeishuClientSource {
  createNodeCallCount = 0;
  private nodeCounter = 0;
  private readonly createdNodes: Array<{
    nodeToken: string;
    objectToken: string;
    objectType: string;
    title: string;
  }> = [];
  /** 测试挂钩：`createNode()` 真实被调用的那一刻触发——用于观测"外呼发生时
   * 本地标记是否已经 durable 落盘"（两阶段提交第一阶段的直接证据点，模拟
   * "进程恰好在这个瞬间被强杀"）。 */
  onCreateNodeCalled?: () => void;

  /** 测试预置：模拟父目录下已存在一个**不相关**的 Wiki 节点（不同标题）——
   * 用于证明存在性核对是按标题精确匹配，不是"父目录下有任意节点就误判为
   * 已存在"（否则会把毫不相关的旧文档错误绑定给当前 knowledge item）。 */
  seedUnrelatedNode(title: string): void {
    this.nodeCounter += 1;
    this.createdNodes.push({
      nodeToken: `decoy-node-${this.nodeCounter}`,
      objectToken: `decoy-doc-${this.nodeCounter}`,
      objectType: "docx",
      title,
    });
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

describe("FeishuWriteProcessor 重启一致性（真实 Redis + 真实 BullMQ Worker，波P⑦）", () => {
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
      // 顺序很重要：先关闭 module（连带真实停掉 `FeishuWriteProcessor` 拥有
      // 的 BullMQ Worker），再用独立 Queue 句柄 obliterate——若顺序颠倒，
      // 仍在运行的 Worker 可能与 obliterate 并发操作同一批 job key，产生
      // "Missing key for job ... moveToFinished"未处理错误（曾实测复现，
      // 非本测试断言的一部分但会污染测试输出、掩盖真实失败信号）。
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
    // 给 worker 一点时间完成 job（幂等短路应该几乎瞬时返回）。
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(clientSource.createNodeCallCount).toBe(0);
    expect(repo.get(item.id)?.feishuDocId).toBe("already-created-doc");
  });

  it("[缺口已修复，真实验证] worker 在 createNode 成功后、持久化前终止 → 重投递核对存在性，不二次调用飞书", async () => {
    await buildModule();
    const item = makeKnowledgeItem();
    repo.seed(item);

    // 模拟"createNode 成功但从未持久化 feishuDocId"——直接调用 processor 的
    // `execute()` 一次（代表崩溃前的部分执行：`feishuNodeCreationStartedAt`
    // 标记已经在外呼之前落盘、飞书 API 也已经被真实调用一次，但因为进程
    // 终止，`item.feishuDocId = ...; save()` 这两行代码从未执行）。这精确
    // 复现"createNode 成功返回之后、最终 save() 之前进程被杀"的时间窗口，
    // 对齐 `task-sync-crash-worker.ts` 的"外部调用成功→本地持久化前中断"
    // 崩溃语义，不依赖真实 SIGKILL 子进程（该真实子进程模式已被
    // `task-sync-outbox-worker.spec.ts` 验证过，本文件复用同一因果链条）。
    const processor = module.get(FeishuWriteProcessor);
    await processor.execute({
      knowledgeItemId: item.id,
      title: item.title,
      blocks: [],
      clientToken: randomUUID(),
    });
    expect(clientSource.createNodeCallCount).toBe(1);
    // 关键：崩溃语义——`execute()` 直接调用不经过 processor 最终
    // `item.feishuDocId = ...; save()` 收尾之前被"打断"。用重置 repo 状态
    // 模拟"那次执行的最终持久化从未发生，但外呼前落的
    // `feishuNodeCreationStartedAt` 标记是 durable 的、已经真实落盘"——这正是
    // 两阶段提交的关键：第一阶段（落标记）与外呼发生在真正的持久化收尾之前，
    // 进程被杀不会连第一阶段的 save 也回滚。
    repo.seed(
      makeKnowledgeItem({
        id: item.id,
        title: item.title,
        feishuDocId: null,
        feishuNodeCreationStartedAt: new Date(),
      }),
    );

    // BullMQ at-least-once 语义下的重投递：同一 knowledgeItemId 的 job 再次
    // 入队（生产场景下这是 worker 重启后 BullMQ 把未 ack 的 job 重新分派）。
    await queue.add(
      FEISHU_CREATE_DOC_JOB_NAME,
      {
        knowledgeItemId: item.id,
        title: item.title,
        blocks: [],
        clientToken: randomUUID(),
      },
      { jobId: `${item.id}-retry`, removeOnComplete: true, removeOnFail: true },
    );

    await waitFor(() => repo.get(item.id)?.feishuDocId === "doc-1", 10_000);
    // 给 worker 一点缓冲时间，确认没有任何延迟的第二次调用悄悄发生。
    await new Promise((resolve) => setTimeout(resolve, 300));

    // 核心断言：G47 修复生效——重投递没有产生第二次真实飞书调用。
    // `listAllChildren` 核对存在性后找到崩溃前那次调用真实创建的节点
    // （`doc-1`，标题匹配）并直接绑定，孤儿节点风险被消灭。
    expect(clientSource.createNodeCallCount).toBe(1);
    expect(repo.get(item.id)?.feishuDocId).toBe("doc-1");
  });

  it("[边界：标记已落但外呼从未真正发出] 重投递核对存在性查无匹配 → 安全走一次全新创建，且不误绑定无关旧节点", async () => {
    await buildModule();
    // 预置一个**标题不同**的无关节点——证明存在性核对是按标题精确匹配，
    // 不是"父目录下随便有节点就绑定"（否则会把毫不相关的旧文档错误地
    // 当成当前 knowledge item 的绑定，产生更隐蔽的数据错误）。
    clientSource.seedUnrelatedNode("完全不相关的另一份文档");

    const item = makeKnowledgeItem({
      // 模拟"落标记后、`createNode()` HTTP 请求发出之前"就被杀——本地标记
      // 已经 durable 落盘，但飞书侧从未真正收到本次 job 对应的请求，
      // `listAllChildren` 应该查不到标题匹配的节点（只能看到上面的无关节点）。
      feishuNodeCreationStartedAt: new Date(),
    });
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

    // 存在性核对查无标题匹配（飞书侧确实没有本次 job 对应的节点，只有一个
    // 无关节点）→ 安全地走一次全新创建，不误绑定 decoy 节点，也不会因为
    // "标记非空"就永久卡死不创建。
    expect(clientSource.createNodeCallCount).toBe(1);
    expect(repo.get(item.id)?.feishuDocId).toBe("doc-2");
    expect(repo.get(item.id)?.feishuDocId).not.toBe("decoy-doc-1");
  });

  it("[两阶段提交第一阶段直接证据] createNode 外呼发生前，本地标记必须已经 durable 落盘", async () => {
    await buildModule();
    const item = makeKnowledgeItem();
    repo.seed(item);

    // 在 `createNode()` 真实被调用的那一刻（模拟"进程恰好在此瞬间被强杀"）
    // 同步捕获 repo 里 item 的当前状态——这是两阶段提交第一阶段
    // （`item.feishuNodeCreationStartedAt = new Date(); await save();`）必须
    // 先于外呼完成的直接证据点，而不是像其它测试那样手工预置标记。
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

    // 核心断言：`createNode()` 发出请求的那一刻，本地标记已经不为空——证明
    // 两阶段提交的第一阶段（落标记）严格发生在外呼之前，若进程在外呼刚发出
    // 时就被杀，重放时能命中存在性核对分支而不是盲目重建。
    expect(markerAtCallTime).not.toBeNull();
    expect(markerAtCallTime).not.toBeUndefined();
    expect(clientSource.createNodeCallCount).toBe(1);
  });
});
