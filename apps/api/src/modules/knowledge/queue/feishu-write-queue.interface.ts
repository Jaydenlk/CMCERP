// `FeishuWriteQueueService` 抽象接口——飞书写操作的唯一入队入口
// （《数据模型》§17.2/《架构》§3.1 第3点机械判据："任何模块检索到绕过队列
// 直接并发调用 Bitable/Docx 写接口的代码，判定为违反本节，必须重构为经
// 队列调用"）。`knowledge.service.ts` 只依赖本接口，不直接 import
// `bullmq`/`@nestjs/bullmq` 具体类型，方便测试注入 fake 实现（同
// `../../notification/channels/notification-channel.interface.ts` 的接口
// 隔离设计思路）。
import { FeishuCreateDocJobData, FeishuWriteEnqueueResult } from "./feishu-write-queue.constants";

export interface FeishuWriteQueueService {
  /**
   * 入队一次"创建飞书文档"任务（内部创建 Wiki origin Docx、再写正文 children，由
   * Worker/Processor 侧执行，见 `feishu-write.processor.ts`）。
   * 本方法只负责入队，**不等待**任务被处理完成——`queue.add()` 本身不会
   * 因限流而报错或阻塞（BullMQ 限速在 Worker 消费侧生效，非生产侧），
   * 这正是"不报错，返回 queued: true"判据的自然来源。
   */
  enqueueCreateDoc(data: FeishuCreateDocJobData): Promise<FeishuWriteEnqueueResult>;
}
