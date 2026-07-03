// 仓库根 `.env` 加载（《架构》§7）— 本地手工启动场景（`node dist/main.js`）
// 专用；docker-compose 容器场景由 `env_file` 直接注入 `process.env`，此时
// 仓库根 `.env` 文件在容器内不存在属预期情况，静默跳过，与
// `apps/api/scripts/migrate.js` 采用的同一模式（见该文件头部注释），
// 两种来源二选一，本文件不关心运行环境，只尽力把 `.env`（若存在）加载进
// `process.env`。
//
// 必须是 `main.ts` 的第一个 import（副作用 import，不导出任何符号）：
// `./app.module` 的 `@Module()` 装饰器参数在类声明时（即 `import` 求值时）
// 就读取 `process.env.DATABASE_URL`/`REDIS_URL` 决定装配形态（见该文件头部
// 注释），必须保证这两个变量在 `AppModule` 被 `import` 之前已经从 `.env`
// 加载完毕，因此本文件的 `import` 语句必须排在 `import "./app.module"`
// 之前。
import * as path from "node:path";

const repoRootEnvPath = path.join(__dirname, "..", "..", "..", ".env");

try {
  process.loadEnvFile(repoRootEnvPath);
} catch (err) {
  const nodeErr = err as NodeJS.ErrnoException;
  if (nodeErr.code !== "ENOENT") {
    throw err;
  }
}
