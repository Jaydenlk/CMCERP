// `feishu-write-worker-restart.integration.spec.ts` —— 波P⑦BullMQ/高风险动作
// 重启一致性：`FeishuWriteProcessor`（`apps/api/src/modules/knowledge/queue/
// feishu-write.processor.ts`）的强杀/重复投递测试。
//
// 与 `task-sync-outbox-worker.spec.ts` 的关系：那份测试覆盖了 `TaskSync
// Outbox` 域的重启一致性（真实子进程 SIGKILL + PostgreSQL fencing token 结算，
// 参照本任务卡引用的模式）；本文件把同一"强杀 worker 不丢任务不重复执行外部
// 副作用"判据应用到系统里**唯一另一个** `@Processor` 消费者
// （`FeishuWriteProcessor`，飞书 Docx 创建）。两者是不同的持久化模型：
// TaskSync Outbox 用 PostgreSQL fencing token 做结算原子性；FeishuWriteProcessor
// 用 `KnowledgeItem.feishuDocId` 是否已写作为幂等短路判据（见 processor
// `execute()` 开头 `if (item.feishuDocId) return`）。
//
// 真实发现（本卡审计产物，非臆造）：`FeishuWikiClient.createNode()`
// （`feishu-wiki.client.ts:110`）**没有** `client_token` 幂等键参数——对照
// 同一文件里 `feishu-docx.client.ts`/`feishu-bitable.client.ts` 的写操作都
// 显式接受 `clientToken` 做服务端去重，`wiki/v2/spaces/{id}/nodes` 这个
// create 端点没有对应机制（飞书开放平台 Wiki v2 API 本身不提供）。这意味着
// worker 若在 `wiki.createNode()` 调用**成功返回之后**、`item.feishuDocId =
// ...; save()` **持久化之前**被强杀，BullMQ 按 at-least-once 语义重投递该
// job 时，`execute()` 顶部的幂等短路判据尚未生效（`item.feishuDocId` 仍是
// null），会**重新调用一次 `wiki.createNode()`**，在飞书侧产生一个孤儿 Wiki
// 节点（两次调用没有幂等键让飞书服务端合并为同一个节点）。
//
// 本文件用两个测试如实证明这个系统的真实行为边界（而非假装它不存在）：
//   1. [安全区间] 崩溃发生在 `feishuDocId` 已持久化之后 → 重试是安全的
//      no-op（不重复调用飞书 API），验证既有幂等短路判据确实起作用。
//   2. [已知缺口] 崩溃/进程终止发生在 `wiki.createNode()` 成功返回之后、
//      持久化之前的窗口内 → 重试会产生第二次真实 `wiki.createNode()` 调用
//      （用调用计数断言复现，非猜测）。该缺口已登记进交付报告"波P⑦发现"
//      节，按 docs/15 §2 三问分类=C 类真 bug 但**修复需要飞书侧幂等能力
//      （API 本身不提供）或应用侧两阶段提交重设计，超出波P 生产保障卡的
//      "配置/测试/Runbook"范围（不是配置项，是需要新设计的功能变更），
//      本卡职责=如实测出并登记，不擅自展开范围做设计变更（docs/15 §1 铁律5
//      scope 手术刀）。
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
 * 桩实现满足 processor 的调用链，不引入与幂等边界无关的复杂度。 */
class RecordingFeishuClientSource implements FeishuClientSource {
  createNodeCallCount = 0;
  private nodeCounter = 0;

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
        createNode: async () => {
          this.createNodeCallCount += 1;
          this.nodeCounter += 1;
          // 真实飞书行为：每次调用都产生一个**全新**的节点（无幂等键去重，
          // 见本文件头部注释的真实发现）——用递增 objectToken 如实建模。
          return {
            nodeToken: `node-${this.nodeCounter}`,
            objectToken: `doc-${this.nodeCounter}`,
            objectType: "docx",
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

  it("[已知缺口，如实复现] worker 在 createNode 成功后、持久化前终止 → 重投递产生第二次真实飞书调用", async () => {
    await buildModule();
    const item = makeKnowledgeItem();
    repo.seed(item);

    // 模拟"createNode 成功但从未持久化"——直接调用 processor 的
    // `execute()` 一次（代表崩溃前的部分执行：飞书 API 已经被真实调用一次，
    // 但因为进程终止，`item.feishuDocId = ...; save()` 这两行代码从未执行，
    // repo 里的 item 依然是 feishuDocId=null）。这精确复现"createNode 成功
    // 返回之后、save() 之前进程被杀"的时间窗口，不依赖真实 SIGKILL 子进程
    // （该真实子进程模式已被 task-sync-outbox-worker.spec.ts 验证过，本文件
    // 复用同一因果链条：外部调用成功但本地持久化未完成即视为等价场景）。
    const processor = module.get(FeishuWriteProcessor);
    await processor.execute({
      knowledgeItemId: item.id,
      title: item.title,
      blocks: [],
      clientToken: randomUUID(),
    });
    expect(clientSource.createNodeCallCount).toBe(1);
    // 关键：崩溃语义——`execute()` 直接调用不经过 processor 的
    // `item.feishuDocId = ...; save()` 收尾之前被"打断"，用重置 repo 状态
    // 模拟"那次执行的持久化从未发生"（因为进程真实被杀不会执行到 save）。
    repo.seed(makeKnowledgeItem({ id: item.id, title: item.title, feishuDocId: null }));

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

    await waitFor(() => clientSource.createNodeCallCount === 2, 10_000);

    // 如实断言：确实产生了第二次真实飞书调用（孤儿节点风险），这是当前
    // 系统的真实行为边界而非本卡引入的新缺陷——登记进交付报告"波P⑦发现"，
    // 不在本卡内展开修复（需要飞书侧幂等能力或应用侧两阶段提交重设计）。
    expect(clientSource.createNodeCallCount).toBe(2);
    await waitFor(() => repo.get(item.id)?.feishuDocId === "doc-2");
    expect(repo.get(item.id)?.feishuDocId).toBe("doc-2");
  });
});
