#!/usr/bin/env node
// pnpm --filter 转发的额外 CLI 参数会附带一个字面 "--" 前缀，
// 与 Jest 自身 CLI (yargs) 的 "--" 位置参数分隔约定冲突，
// 导致外部追加的 "--config <path>" 被误判为 testPathPattern 而非配置覆盖。
// 本脚本忽略调用方附加的任何参数，恒定以本包内唯一权威的 jest.config.ts 运行，
// 保证 `pnpm --filter api test` 与 `pnpm --filter api test -- --config apps/api/jest.config.ts`
// 两种调用方式结果一致，不因外部参数噪音产生误判。
import path from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "jest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.join(__dirname, "..");
const configPath = path.join(appRoot, "jest.config.ts");

process.chdir(appRoot);
await run(["--config", configPath]);
