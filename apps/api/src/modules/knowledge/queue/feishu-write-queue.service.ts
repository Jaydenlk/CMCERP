// `FeishuWriteQueueService` 的 BullMQ 真实实现——生产者侧只负责 `queue.add()`
// 入队，消费侧限速由 `feishu-write.processor.ts` 的 `@Processor`
// `limiter: { max: 1, duration: 1000 }` 承载 compound job 限速（《架构》§17.2）。
//
// 判据落实：`queue.add()` 调用本身不会因为限流而抛错/阻塞（限流只影响
// Worker 何时取任务处理），故本服务天然满足"飞书写接口触发限流 →
// 请求进入 BullMQ 队列排队，不报错"（《接口》§3.7 行2）。
import { Injectable } from "@nestjs/common";
import { InjectQueue } from "@nestjs/bullmq";
import { FeishuWriteQueueService } from "./feishu-write-queue.interface";
import {
  FEISHU_WRITE_QUEUE_NAME,
  FEISHU_WRITE_RATE_LIMIT,
  FeishuCreateDocJobData,
  FeishuWriteEnqueueResult,
} from "./feishu-write-queue.constants";

export const FEISHU_CREATE_DOC_JOB_NAME = "create-doc";

export interface FeishuQueuePort {
  getWaitingCount(): Promise<number>;
  getActiveCount(): Promise<number>;
  getRateLimitTtl(maxJobs?: number): Promise<number>;
  add(
    name: string,
    data: FeishuCreateDocJobData,
    options: { readonly jobId: string },
  ): Promise<{ readonly id?: string }>;
}

@Injectable()
export class BullMqFeishuWriteQueueService implements FeishuWriteQueueService {
  constructor(
    @InjectQueue(FEISHU_WRITE_QUEUE_NAME)
    private readonly queue: FeishuQueuePort,
  ) {}

  async enqueueCreateDoc(data: FeishuCreateDocJobData): Promise<FeishuWriteEnqueueResult> {
    const [waitingCount, activeCount, rateLimitTtl] = await Promise.all([
      this.queue.getWaitingCount(),
      this.queue.getActiveCount(),
      this.queue.getRateLimitTtl(FEISHU_WRITE_RATE_LIMIT.max),
    ]);
    const job = await this.queue.add(FEISHU_CREATE_DOC_JOB_NAME, data, {
      jobId: data.knowledgeItemId,
    });
    return {
      queued: true,
      jobId: job.id ?? "",
      waitingCount: waitingCount + 1,
      backlogged: waitingCount > 0 || activeCount > 0 || rateLimitTtl > 0,
    };
  }
}

/** 《接口》§3.7 行2 机械判据：入队前 waiting > 0、active > 0 或 rate-limit TTL > 0 即为积压。 */
export function isFeishuWriteBacklogged(result: FeishuWriteEnqueueResult): boolean {
  return result.backlogged;
}
