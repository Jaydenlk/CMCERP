// `feishu-write-queue` 常量 — 队列名/限速参数/DI token 单一事实源，
// 供 `feishu-write-queue.module.ts`/`.service.ts`/`.processor.ts` 及
// `knowledge.spec.ts` 测试文件共同引用，避免字符串字面量在多处重复。
//
// 限速数值来源（《架构》§3.1 权限门槛处理第3点 / §17.2）：
// 每个知识文档 job 是 Wiki lookup/create + Docx get/children 的 compound flow。
// 固定为 1 job/秒后，每个具体 endpoint 每 job 最多调用一次，因此 Wiki
// lookup/create 各不超过 60/min，Docx children 不超过 1/s。BullMQ 官方限速
// 机制文档化在 Worker 层 `limiter: { max, duration }`（见
// `node_modules/bullmq/dist/esm/interfaces/rate-limiter-options.d.ts`，
// 本项目已安装版本 5.79.3 的真实类型定义，非推测），故限速在
// `FeishuWriteProcessor` 的 `@Processor` 装饰器参数声明，而非在生产者
// `add()` 调用处。
export const FEISHU_WRITE_QUEUE_NAME = "feishu-writes";

/** 《架构》§17.2 机械判据：compound 文档 job 每秒最多一个。 */
export const FEISHU_WRITE_RATE_LIMIT = { max: 1, duration: 1000 } as const;

/**
 * 判定"队列积压"的阈值（《接口》§3.7 `POST /knowledge/items` 行"飞书写接口
 * 触发限流 → RATE_LIMITED，请求进入 BullMQ 队列排队，不报错（响应中返回
 * queued: true）"）——`waitingCount` 已包含本任务；当前窗口可承载 `max` 个
 * job，因此只有达到 `max + 1` 时才表示至少一个 job 必须等待下一窗口。
 */
export const FEISHU_WRITE_BACKLOG_THRESHOLD = FEISHU_WRITE_RATE_LIMIT.max + 1;

/** `FeishuWriteQueueService` 抽象接口的 DI token（供测试注入 fake 实现）。 */
export const FEISHU_WRITE_QUEUE_SERVICE = "FEISHU_WRITE_QUEUE_SERVICE";

/**
 * 队列承载的任务负载——知识库创建服务把"Wiki origin Docx 创建、正文 children 写入"过程
 * 封装为一个队列任务（《架构》§3.1 第 4 点，调用方无需感知两步过程）。
 * `blocks` 为待写入的正文文本分块。
 */
export interface FeishuCreateDocJobData {
  knowledgeItemId: string;
  title: string;
  blocks: string[];
  /** 首次入队时生成并持久化在 BullMQ job data 中；重试必须复用。 */
  clientToken: string;
}

export interface FeishuWriteEnqueueResult {
  queued: true;
  jobId: string;
  /** 入队时刻队列内等待中的任务数（含本任务），供上游判断是否要提示"排队中"。 */
  waitingCount: number;
}
