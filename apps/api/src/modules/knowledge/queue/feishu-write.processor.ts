// `feishu-writes` 队列的 Worker——限速消费侧（《架构》§17.2"全局 3 次/秒"）。
// `@Processor` 第二参数 `limiter` 是 BullMQ 官方限速机制（非本项目发明，见
// `node_modules/bullmq/dist/esm/interfaces/rate-limiter-options.d.ts`
// `RateLimiterOptions { max, duration }`），Worker 每 `duration` 毫秒最多
// 处理 `max` 个任务，超出的任务自动延后到下一窗口，无需业务代码手写限流
// 计数器。
//
// 今晚飞书为 mock（《06》T24 任务卡 step5/夜间自治规则"今晚只开发不联调"）：
// 本 Processor 内部把"先建空文档、再逐块写入"两步操作实现为一次 mock 调用
// （`process()` 内联的 `mockCreateFeishuDoc`），不依赖真实网络请求；真实
// 飞书 Docx Open API 接线留 EXT2，接线点已用注释标注，替换
// `mockCreateFeishuDoc` 为真实 `Client.docx.*` 调用即可，不改变本文件的
// 队列/限速结构。
import { Processor, WorkerHost } from "@nestjs/bullmq";
import { Logger } from "@nestjs/common";
import { Job } from "bullmq";
import {
  FEISHU_WRITE_QUEUE_NAME,
  FEISHU_WRITE_RATE_LIMIT,
  FeishuCreateDocJobData,
} from "./feishu-write-queue.constants";

export interface FeishuCreateDocResult {
  feishuDocId: string;
}

/**
 * mock 实现：今晚飞书为 mock（夜间自治规则），生成一个确定性的伪
 * `feishuDocId`，格式与真实飞书 docx token 类似（前缀区分，供测试/日志
 * 一眼识别为 mock 产物）。EXT2 真实联调时替换为
 * `client.docx.v1.document.create()`（建空文档）+
 * `client.docx.v1.documentBlockChildren.create()`（逐块写入）两步真实
 * 调用，接线点保持在本函数内，`process()` 的队列/限速结构不需要改动。
 */
async function mockCreateFeishuDoc(data: FeishuCreateDocJobData): Promise<FeishuCreateDocResult> {
  return { feishuDocId: `mockdoc_${data.knowledgeItemId}` };
}

@Processor(FEISHU_WRITE_QUEUE_NAME, { limiter: FEISHU_WRITE_RATE_LIMIT })
export class FeishuWriteProcessor extends WorkerHost {
  private readonly logger = new Logger(FeishuWriteProcessor.name);

  async process(job: Job<FeishuCreateDocJobData>): Promise<FeishuCreateDocResult> {
    this.logger.log(`[feishu-write] 处理任务 ${job.id}（knowledgeItemId=${job.data.knowledgeItemId}）`);
    return mockCreateFeishuDoc(job.data);
  }
}
