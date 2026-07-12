#!/usr/bin/env node
// generate-openapi CLI 入口 — 同 `scripts/migrate.js` 同一模式（ts-node
// transpileOnly register 后 require 同目录 `.ts` 实现），原因同该文件头部
// 注释：仓库 `tsconfig.json` 的 `module: NodeNext`/`moduleResolution:
// NodeNext` 与 `ts-node` 默认 CLI 注册组合在本机实测存在解析冲突，故显式
// 覆盖 `module: CommonJS`。
//
// 用法：
//   node scripts/generate-openapi.js write    — 生成并写入 apps/api/openapi.json
//   node scripts/generate-openapi.js check    — 重新生成后与已提交 openapi.json
//                                                比较，diff 则 exit 1（CI/gates 用）
//   node scripts/generate-openapi.js write --output <path>
//                                           — 写入显式路径（测试/工具隔离用）
"use strict";
/* eslint-disable @typescript-eslint/no-require-imports -- 纯 Node CommonJS
   CLI 入口（非应用源码），需运行时动态 require 完成 ts-node 注册，同
   `migrate.js` 场景。 */

const path = require("node:path");

// 复用仓库根 `.env`（本地手工执行场景）；docker-compose/CI 场景由外部注入
// env，此时仓库根 `.env` 不存在属预期，静默跳过，同 `migrate.js`。
const repoRootEnvPath = path.join(__dirname, "..", "..", "..", ".env");
try {
  process.loadEnvFile(repoRootEnvPath);
} catch (err) {
  if (err && err.code !== "ENOENT") {
    throw err;
  }
}

require("ts-node").register({
  transpileOnly: true,
  compilerOptions: {
    module: "CommonJS",
    moduleResolution: "Node10",
    ignoreDeprecations: "6.0",
  },
});

require(path.join(__dirname, "generate-openapi.ts"));
