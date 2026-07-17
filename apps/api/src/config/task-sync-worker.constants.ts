export const TASK_SYNC_RETRY_SECONDS = Object.freeze([
  60,
  300,
  1800,
] as const);
export type TaskSyncRetrySeconds = typeof TASK_SYNC_RETRY_SECONDS;
export const TASK_SYNC_RETRY_SECONDS_ENV = TASK_SYNC_RETRY_SECONDS.join(",");
export const TASK_SYNC_OUTBOX_MAX_BATCH_SIZE = 1_000;

// S6（生产 composition）：`TaskSyncWorkerModule.register()` 强制要求调用方
// 显式传入非空 `bullPrefix`（见 `task-sync-worker.module.ts` `requirePrefix()`），
// 全仓其余 BullMQ 装配（`knowledge.module.ts` 的 `feishu-writes` 队列）都不
// 设自定义 prefix、依赖 BullMQ 默认前缀 `"bull"` 叠加各自唯一的队列名做
// 区分——这套既有约定本身不适用本模块的强制非空要求。取值选择：复用同一
// Redis 实例、同一应用（`docker-compose.prod.yml` 的 `POSTGRES_DB`/
// `POSTGRES_USER` 均固定为 `mediahub`，是本仓库既定的应用级命名空间）+
// 领域名 `task-sync`，得到 `mediahub-task-sync`。与默认前缀 `"bull"` 完全
// 不同的显式前缀值，即使未来这台 Redis 被多个环境/应用共享，也不会与
// `feishu-writes`（默认前缀）或其他潜在 unprefixed 队列发生 Redis key
// 冲突；同时前缀本身在 `redis-cli --scan --pattern "mediahub-task-sync:*"`
// 时可读自解释，不需要额外注释才能定位。
export const TASK_SYNC_WORKER_BULL_PREFIX = "mediahub-task-sync";
