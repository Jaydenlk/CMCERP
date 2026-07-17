import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Inject, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Job } from "bullmq";
import type { Repository } from "typeorm";
import {
  FeishuClientProvider,
  type FeishuClientSource,
} from "../../integrations/feishu/feishu.module";
import { KnowledgeItem } from "../entities/knowledge-item.entity";
import {
  FEISHU_WRITE_QUEUE_NAME,
  FEISHU_WRITE_RATE_LIMIT,
  FeishuCreateDocJobData,
} from "./feishu-write-queue.constants";
import { FEISHU_CREATE_DOC_JOB_NAME } from "./feishu-write-queue.service";

export interface FeishuCreateDocResult {
  readonly feishuDocId: string;
}

export type KnowledgeBindingRepository = Pick<
  Repository<KnowledgeItem>,
  "findOneBy" | "save"
>;

/**
 * G47 换设计（codex-56/sol 两轮独立审计对"按标题探测找回、退避耗尽后自动
 * 二次创建"的方案均判 FAIL，用户拍板放弃该方案，见
 * `AUDIT-G47-SOL-RE.md` 残留孤儿窗口最终风险裁决）：抛出本错误代表
 * `execute()` 在崩溃重放窗口内检测到"上次执行可能已经真实创建过 Wiki
 * 节点、但结果未知"，且已把该 `KnowledgeItem` 标记为
 * `feishuSyncUnknownAt`（人工调和队列）。调用方（BullMQ Worker）应把这次
 * job 处理视为失败终止，不做自动重试——是否重建由人工在核实飞书侧真实
 * 状态后决定（`RUNBOOK.md` §6 "G47 飞书 Wiki 创建结果未知"）。
 */
export class FeishuSyncUnknownError extends Error {
  constructor(readonly knowledgeItemId: string) {
    super(
      `Feishu Wiki 节点创建结果未知（knowledgeItemId=${knowledgeItemId}）：` +
        "上次执行已落创建前标记但 feishuDocId 仍为空。Wiki create 端点无" +
        "服务端幂等键，listAllChildren 也无读后写一致性 SLA（《文档20》第" +
        "26/27行 VERIFIED），客户端无法安全判断节点是否已创建——不猜、不" +
        "自动重建。已标记 feishuSyncUnknownAt，进入人工调和队列。",
    );
    this.name = "FeishuSyncUnknownError";
  }
}

// 波P③容器资源预算：`concurrency: 2`——单机 2C 服务器（docs/14 §4 G27/波P
// 拍板基准），飞书 Docx 写入是 I/O 密集型外呼（HTTP 调用飞书开放平台），
// 不占满 CPU；`limiter`（1 job/秒，见 `FEISHU_WRITE_RATE_LIMIT`）已是更严格
// 的硬约束，`concurrency` 只影响"同时有几个 job 在等待 I/O"，2 起到"一个卡住
// 不阻塞队列全部吞吐"的冗余作用，不会突破限流器的每秒 1 个节流。
const FEISHU_WRITE_CONCURRENCY = 2;

@Processor(FEISHU_WRITE_QUEUE_NAME, {
  limiter: FEISHU_WRITE_RATE_LIMIT,
  concurrency: FEISHU_WRITE_CONCURRENCY,
})
export class FeishuWriteProcessor extends WorkerHost {
  private readonly logger = new Logger(FeishuWriteProcessor.name);

  constructor(
    @InjectRepository(KnowledgeItem)
    private readonly knowledgeItems: KnowledgeBindingRepository,
    @Inject(FeishuClientProvider)
    private readonly clientSource: FeishuClientSource,
  ) {
    super();
  }

  async process(job: Job<FeishuCreateDocJobData>): Promise<FeishuCreateDocResult> {
    if (job.name !== FEISHU_CREATE_DOC_JOB_NAME) {
      throw new Error("Unsupported Feishu write job");
    }
    this.logger.log(
      `[feishu-write] 处理任务 ${job.id}（knowledgeItemId=${job.data.knowledgeItemId}）`,
    );
    return this.execute(job.data);
  }

  /**
   * G47 幂等编排（docs/20:26 VERIFIED「未声明幂等键」→ 两阶段提交 + 崩溃后
   * 绝不自动重建）：
   *
   *   1. `feishuDocId` 已非空 → 幂等短路，直接返回，不做任何外呼。
   *   2. `feishuNodeCreationStartedAt` 非空但 `feishuDocId` 仍为空 → 处于
   *      崩溃重放窗口：上一次执行已经落过"即将外呼"标记，但本次重跑时
   *      `feishuDocId` 仍为空，外呼真实结果未知（可能已经真实成功但崩溃
   *      在持久化之前，也可能从未真正发出）。**不调用任何飞书 API**（不再
   *      像上一轮那样用 `listAllChildren` 探测式找回——该端点没有读后写
   *      一致性 SLA，`title` 字段也可能不回填，探测未命中不能安全推出
   *      "未创建"，sol 两轮审计已否定这条路），直接标记
   *      `feishuSyncUnknownAt`、抛 `FeishuSyncUnknownError`，交人工调和。
   *   3. 两者都为空 → 从未尝试过，安全新建：先落创建前标记（两阶段提交第
   *      一阶段，durable、先于外部调用——若这一步之后、`createNode()` 之前
   *      就崩溃，下一次重放会落进分支2而不是重复判断"未标记=从未发生"，
   *      这是刻意的保守设计：标记落盘那一刻起，客户端就不再能证明"飞书
   *      一定没收到过请求"），再真正外呼 `createNode()`。
   */
  async execute(data: FeishuCreateDocJobData): Promise<FeishuCreateDocResult> {
    const item = await this.knowledgeItems.findOneBy({ id: data.knowledgeItemId });
    if (!item) throw new Error("Knowledge item no longer exists");
    if (item.feishuDocId) return { feishuDocId: item.feishuDocId };

    if (item.feishuNodeCreationStartedAt) {
      if (!item.feishuSyncUnknownAt) {
        item.feishuSyncUnknownAt = new Date();
        await this.knowledgeItems.save(item);
      }
      throw new FeishuSyncUnknownError(item.id);
    }

    const { config, wiki, docx } = this.clientSource.getClients();
    const folder = await wiki.getNode({ token: config.taskFolderNodeToken });
    if (folder.spaceId !== config.wikiSpaceId) {
      throw new Error("Configured Feishu task folder is outside the configured Wiki space");
    }

    // 两阶段提交第一阶段：外呼之前先落本地标记（durable、先于外部调用）。
    item.feishuNodeCreationStartedAt = new Date();
    await this.knowledgeItems.save(item);

    const node = await wiki.createNode({
      spaceId: config.wikiSpaceId,
      parentNodeToken: config.taskFolderNodeToken,
      nodeType: "origin",
      objectType: "docx",
      title: data.title,
    });
    if (node.objectType !== "docx") {
      throw new Error("Feishu Wiki node did not create a Docx object");
    }
    const objectToken = node.objectToken;

    if (data.blocks.length > 0) {
      const document = await docx.getDocument(objectToken);
      await docx.createTextChildren({
        documentId: document.documentId,
        revisionId: document.revisionId,
        clientToken: data.clientToken,
        blocks: data.blocks,
      });
    }

    item.feishuDocId = objectToken;
    await this.knowledgeItems.save(item);
    return { feishuDocId: objectToken };
  }
}
