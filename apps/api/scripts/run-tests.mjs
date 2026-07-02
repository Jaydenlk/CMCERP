#!/usr/bin/env node
// pnpm --filter 转发的额外 CLI 参数会附带一个字面 "--" 前缀，
// 与 Jest 自身 CLI (yargs) 的 "--" 位置参数分隔约定冲突，
// 导致外部追加的 "--config <path>" 被误判为 testPathPattern 而非配置覆盖。
// 本脚本恒定以本包内唯一权威的 jest.config.ts 运行（不信任调用方传入的
// config 路径，防止历史事故复现：外部传入错误/缺失的 config 导致 testRegex
// 判断错误产生假绿灯），但会将调用方传入的其余参数（如 `--testPathPattern`）
// 原样转发给 jest。
//
// 【T02 修复记录 #1】此前版本曾整体忽略调用方全部参数（含 --testPathPattern），
// 导致《任务卡》§0.4 约定的锚定验证命令
// （`pnpm --filter api test -- --config <path> --testPathPattern="<anchor>"`）
// 无论传入什么 pattern 都会静默退化为"跑全部 spec"，属于假绿灯风险
// （《行为纪律》§8 机制5）：曾用 `--testPathPattern="this-should-match-nothing-xyz"`
// 验证，修复前仍报告全部用例通过。现修复为正确转发 --testPathPattern 等参数。
//
// 【T02 修复记录 #2】本仓库固定的 jest 版本为 30.4.2，该版本已将 CLI 选项
// `--testPathPattern`（单数）硬性下线，只接受 `--testPathPatterns`（复数），
// 传入单数形式会直接报错退出（非静默降级）。但 `docs/06-任务拆分与任务卡.md`
// 全文档（含 T02 及以后各任务卡的 STD_BACKEND_VERIFY 命令）统一写死单数形式
// `--testPathPattern=`，属于文档编写时与实际锁定 jest 版本不匹配。为使全部
// 任务卡记载的命令原文可以直接照抄执行而不必逐任务重新发现此问题，本脚本在
// 转发前将单数形式规范化为复数形式，两种写法调用方均可使用。
import path from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "jest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.join(__dirname, "..");
const configPath = path.join(appRoot, "jest.config.ts");

process.chdir(appRoot);

const rawArgs = process.argv.slice(2);
const forwardedArgs = [];
for (let i = 0; i < rawArgs.length; i += 1) {
  const arg = rawArgs[i];
  if (arg === "--") continue; // pnpm --filter 转发附带的字面分隔符
  if (arg === "--config") {
    i += 1; // 跳过其取值，不转发（改用本包自身解析出的 configPath）
    continue;
  }
  if (arg.startsWith("--config=")) continue;
  if (arg === "--testPathPattern") {
    forwardedArgs.push("--testPathPatterns");
    continue;
  }
  if (arg.startsWith("--testPathPattern=")) {
    forwardedArgs.push(`--testPathPatterns=${arg.slice("--testPathPattern=".length)}`);
    continue;
  }
  forwardedArgs.push(arg);
}

await run(["--config", configPath, ...forwardedArgs]);
