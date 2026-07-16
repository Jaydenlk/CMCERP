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

    if (data.blocks.length > 0) {
      const document = await docx.getDocument(node.objectToken);
      await docx.createTextChildren({
        documentId: document.documentId,
        revisionId: document.revisionId,
        clientToken: data.clientToken,
        blocks: data.blocks,
      });
    }

    item.feishuDocId = node.objectToken;
    await this.knowledgeItems.save(item);
    return { feishuDocId: node.objectToken };
  }
}
