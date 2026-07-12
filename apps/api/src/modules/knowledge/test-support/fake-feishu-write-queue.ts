// `FeishuWriteQueueService` 的 fake 实现——供 `knowledge.spec.ts` 在不依赖
// 真实 Redis 的情况下，确定性地控制"队列积压"/"入队失败"两类场景（《06》
// T24 step4 正常测试要点"普通/重要文档创建"+异常测试要点"队列积压场景
// 断言 queued 响应结构"+"原子封装中途失败补偿测试"）。
//
// BullMQ 真实限速机制（Worker 侧 `limiter`）本身已在
// `../queue/feishu-write.processor.ts` 用官方 API 声明（见该文件头注释，
// 类型定义有据可查，非推测）；本 fake 只需忠实复刻
// `FeishuWriteQueueService` 接口契约（`enqueueCreateDoc()` 的入参/出参
// 形状 + "达到积压阈值即报告 queued"这一可观察行为），不需要在单元测试里
// 启动真实 Redis/BullMQ Worker——同 `../../notification/channels/*`
// 对 `NotificationChannel` 接口的 fake 测试替身手法一致。
import { randomUUID } from "node:crypto";
import { FeishuWriteQueueService } from "../queue/feishu-write-queue.interface";
import {
  FeishuCreateDocJobData,
  FeishuWriteEnqueueResult,
} from "../queue/feishu-write-queue.constants";

export class FakeFeishuWriteQueue implements FeishuWriteQueueService {
  enqueuedJobs: FeishuCreateDocJobData[] = [];
  /** 测试可直接设置，模拟"当前队列已有 N 个等待任务"（积压场景）。 */
  simulatedWaitingCount = 0;
  simulatedActiveCount = 0;
  simulatedRateLimitTtl = 0;
  /** 测试可设为 true，模拟入队本身失败（如 Redis 基础设施故障）。 */
  shouldThrowOnEnqueue = false;

  async enqueueCreateDoc(data: FeishuCreateDocJobData): Promise<FeishuWriteEnqueueResult> {
    if (this.shouldThrowOnEnqueue) {
      throw new Error("模拟 Redis 基础设施故障：入队失败");
    }
    this.enqueuedJobs.push(data);
    return {
      queued: true,
      jobId: randomUUID(),
      waitingCount: this.simulatedWaitingCount + 1,
      backlogged:
        this.simulatedWaitingCount > 0 ||
        this.simulatedActiveCount > 0 ||
        this.simulatedRateLimitTtl > 0,
    };
  }
}

/** 供测试断言"积压阈值"取值与生产实现（`feishu-write-queue.constants.ts`）一致。 */
