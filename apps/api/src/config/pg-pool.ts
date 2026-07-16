// PostgreSQL 连接池大小解析 —— 波P③容器资源预算（docs/14 §4 波P A档、
// docs/17 P-2 Capacity）。
//
// 依据：单机 2C 服务器（docs/14 §59/§70"单机 2C 服务器 KISS"拍板基准），
// `pg`（node-postgres，见 apps/api/package.json）连接池默认 `max=10`——对
// "几十人"规模（docs/14 §70）够用，但每条连接在 PostgreSQL 侧都会占用一个
// 后端进程（默认 `max_connections=100`），本项目单实例 api 容器 + 迁移 CLI
// + 偶发运维脚本共用同一个数据库，需要显式设一个"够用但留余量"的值而非依赖
// 驱动默认值（默认值在多进程/多来源场景下没有显式预算依据，符合波P③"给
// 合理默认值+30%余量依据"的判据）。
//
// 默认值 `10`：
//   - api 主进程 HTTP 请求处理并发（Nest 单进程事件循环，实际并发受限于
//     Node 单线程 CPU，2 核机器上过大的池无法转化为更高吞吐，反而增加
//     PostgreSQL 侧内存/进程开销）；
//   - 加上 TaskSync Outbox Worker（本进程内同一 DataSource 或独立进程，视
//     部署形态）与偶发 `migration:run`/运维脚本各自建立的少量连接，
//     `max_connections=100`（PostgreSQL 15 默认）下 10 个连接的池留出
//     90 个连接给其余场景（管理连接、pg_isready 健康检查、未来水平扩展），
//     余量远超"30%"判据（30% 对应 max_connections 的 70 个）。
// 可用 `PG_POOL_MAX` 覆盖（例如未来扩容到多副本时按副本数下调单实例池
// 大小，避免总连接数超过 `max_connections`）。
export function resolvePgPoolMax(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.PG_POOL_MAX?.trim();
  if (!raw) return 10;
  if (!/^[1-9][0-9]*$/.test(raw)) {
    throw new Error(
      `PG_POOL_MAX 取值非法："${raw}"，必须是正整数（见 apps/api/src/config/pg-pool.ts）。`,
    );
  }
  const parsed = Number(raw);
  if (parsed > 50) {
    throw new Error(
      `PG_POOL_MAX=${parsed} 超过安全上限 50（单机 2C + PostgreSQL 默认 max_connections=100 下的` +
        "预算，见 apps/api/src/config/pg-pool.ts 头部注释）；确需更大的池，同时提高" +
        "PostgreSQL max_connections 并复核本上限。",
    );
  }
  return parsed;
}

// 单条连接的最长空闲存活时间（毫秒）——回收长期空闲连接，避免连接池占满但
// 大部分连接实际闲置（`pg` 驱动 `idleTimeoutMillis`，默认 10 秒；本项目
// 显式声明而非依赖驱动默认值，同一"给合理默认值"判据）。
export const PG_POOL_IDLE_TIMEOUT_MS = 30_000;

// 建立新连接的超时时间（毫秒）——PostgreSQL 不可达/网络分区时快速失败而非
// 无限等待（`pg` 驱动 `connectionTimeoutMillis`，默认 0=永不超时，本项目
// 显式覆盖）。
export const PG_POOL_CONNECTION_TIMEOUT_MS = 10_000;
