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
 * G47：判断给定 Wiki 节点是否就是"上次崩溃前那次调用真实创建"的节点。
 * 只按 `title` + `objectType==="docx"` 匹配——这是 docs/20:26/36 官方缓解方案
 * 精度上限内可用的唯一存在性探测手段（Wiki v2 create 端点官方未提供
 * 幂等键，节点也不携带任何 ERP 业务键可回读）。
 */
function isMatchingRecoveredNode(
  node: { readonly title?: string; readonly objectType: string },
  expectedTitle: string,
): boolean {
  return node.objectType === "docx" && node.title === expectedTitle;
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

  async execute(data: FeishuCreateDocJobData): Promise<FeishuCreateDocResult> {
    const item = await this.knowledgeItems.findOneBy({ id: data.knowledgeItemId });
    if (!item) throw new Error("Knowledge item no longer exists");
    if (item.feishuDocId) return { feishuDocId: item.feishuDocId };

    const { config, wiki, docx } = this.clientSource.getClients();
    const folder = await wiki.getNode({ token: config.taskFolderNodeToken });
    if (folder.spaceId !== config.wikiSpaceId) {
      throw new Error("Configured Feishu task folder is outside the configured Wiki space");
    }

    // G47 幂等编排（docs/20:26 VERIFIED 官方缓解方案：Wiki create 节点端点
    // 未声明幂等键 → 先查存在性、再串行创建）。`feishuNodeCreationStartedAt`
    // 非空说明上一次执行已经落过"即将外呼"标记但本次重跑时 `feishuDocId`
    // 仍为空——外呼真实结果未知（可能已成功但崩溃在持久化之前，也可能从未
    // 真正发出）。此时先用 `listAllChildren`（docs/20:27 VERIFIED 只读端点）
    // 核对父目录下是否已存在上次调用真实创建的节点，命中则直接绑定，
    // 不二次调用 `createNode()`，从根上消灭崩溃窗口内的孤儿节点。
    let objectToken: string;
    const recoveredNode = item.feishuNodeCreationStartedAt
      ? (await wiki.listAllChildren({
          spaceId: config.wikiSpaceId,
          parentNodeToken: config.taskFolderNodeToken,
        })).find((node) => isMatchingRecoveredNode(node, data.title))
      : undefined;

    if (recoveredNode) {
      objectToken = recoveredNode.objectToken;
    } else {
      // 两阶段提交第一阶段：外呼之前先落本地标记（durable、先于外部调用）。
      // 若本次执行在外呼发出前就崩溃，下次重跑会命中上面的存在性核对分支，
      // `listAllChildren` 查不到匹配节点（飞书侧确实未收到请求），安全地
      // 落到这里重新创建，不产生任何风险。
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
      objectToken = node.objectToken;
    }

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
