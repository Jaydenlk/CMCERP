// `feishu-write-queue` 常量 — 队列名/限速参数/DI token 单一事实源，
// 供 `feishu-write-queue.module.ts`/`.service.ts`/`.processor.ts` 及
// `knowledge.spec.ts` 测试文件共同引用，避免字符串字面量在多处重复。
//
// 限速数值来源（《架构》§3.1 权限门槛处理第3点 / §17.2）：
// "全部飞书写操作统一经 BullMQ 队列限速，全局 3 次/秒"。BullMQ 官方限速
// 机制文档化在 Worker 层 `limiter: { max, duration }`（见
// `node_modules/bullmq/dist/esm/interfaces/rate-limiter-options.d.ts`，
// 本项目已安装版本 5.79.3 的真实类型定义，非推测），故限速在
// `FeishuWriteProcessor` 的 `@Processor` 装饰器参数声明，而非在生产者
// `add()` 调用处。
export const FEISHU_WRITE_QUEUE_NAME = "feishu-writes";

/** 《架构》§17.2 机械判据："全局 3 次/秒" —— BullMQ Worker `limiter` 参数。 */
export const FEISHU_WRITE_RATE_LIMIT = { max: 3, duration: 1000 } as const;

/**
 * 判定"队列积压"的阈值（《接口》§3.7 `POST /knowledge/items` 行"飞书写接口
 * 触发限流 → RATE_LIMITED，请求进入 BullMQ 队列排队，不报错（响应中返回
 * queued: true）"）——本项目对"触发限流"的机械定义：入队时刻等待中的任务数
 * 已达到或超过限速窗口的 `max`（3），意味着当前 1 秒窗口内的处理配额已被
 * 占满，新请求必然要排队等待下一窗口，如实反映"限流生效"这一事实，而非
 * 任意约定的其他数字。
 */
export const FEISHU_WRITE_BACKLOG_THRESHOLD = FEISHU_WRITE_RATE_LIMIT.max;

/** `FeishuWriteQueueService` 抽象接口的 DI token（供测试注入 fake 实现）。 */
export const FEISHU_WRITE_QUEUE_SERVICE = "FEISHU_WRITE_QUEUE_SERVICE";

/**
 * 队列承载的任务负载——知识库创建服务把"先建空文档、再逐块写入"两步过程
 * 封装为一个队列任务（《架构》§3.1 第 4 点，调用方无需感知两步过程）。
 * `blocks` 为待写入的正文分块（今晚飞书 mock，真实分块策略见 EXT2）。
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
