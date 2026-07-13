#!/usr/bin/env node
// pnpm --filter 转发的额外 CLI 参数会附带一个字面 "--" 前缀，
// 与 Jest 自身 CLI (yargs) 的 "--" 位置参数分隔约定冲突，
// 导致外部追加的 "--config <path>" 被误判为 testPathPattern 而非配置覆盖。
// 本脚本剥离该 "--" 分隔符与调用方传入的 "--config"（本包始终使用下方
// 唯一权威路径覆盖，禁止被外部路径顶替导致相对路径歧义），其余参数
// （如 "--testPathPattern=..."）原样转发给 Jest，
// 保证 `pnpm --filter api test`、`pnpm --filter api test -- --config apps/api/jest.config.ts`
// 与 `pnpm --filter api test -- --config apps/api/jest.config.ts --testPathPattern="xxx\.spec\.ts$"`
// 三种调用方式均能正确生效（见《任务拆分与任务卡》§0.4 锚定约定；
// 历史事故：曾整体丢弃转发参数导致 --testPathPattern 静默失效、误报"全部通过"）。
//
// 额外兼容：本仓库锁定的 jest@30 CLI 已将单数 `--testPathPattern` 重命名为
// 复数 `--testPathPatterns`（见 jest-cli@30 build/index.js 的 argv 定义），
// 但《任务拆分与任务卡》§0.4 全篇沿用历史单数写法编写验证命令。此处做等价
// 转译，不改变任务卡里书写的调用命令本身，避免因依赖版本演进导致文档中
// 逐条登记的验证命令全部失效。
//
// 额外兼容（仅 Windows）：`pnpm ... -- --testPathPattern="a\.b$"` 经
// pnpm.cmd 在 Windows 上转发给子进程时，会把值中的单个反斜杠原样加倍
// 成两个（经实测：直接 `node scripts/run-tests.mjs --testPathPattern=...`
// 收到的是正确的单反斜杠，唯独经 `pnpm --filter api test -- ...` 转发后
// 变成双反斜杠，两种 shell(PowerShell/Git Bash) 下现象一致，可判定为
// pnpm.cmd 自身的参数重新加引号行为，非本脚本可控范围）。此处仅在
// win32 平台上，对 testPathPatterns 的值做"连续两个反斜杠→一个"的定向
// 折叠，不影响其余参数，恢复文档中命令字面量的预期匹配行为。
import path from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "jest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.join(__dirname, "..");
const configPath = path.join(appRoot, "jest.config.ts");

// Direct Jest API calls bypass `jest/bin/jest.js`, so establish the same
// canonical runtime before Jest snapshots the environment for each suite.
process.env.NODE_ENV ??= "test";
process.env.LLM_PROVIDER ??= "mock";

const TEST_PATH_PATTERN_FLAG = "--testPathPattern";
const TEST_PATH_PATTERNS_FLAG = "--testPathPatterns";

/**
 * 临时兼容 shim（原因见文件顶部两段注释）：把《任务拆分与任务卡》§0.4
 * 沿用的历史单数写法 `--testPathPattern=<value>` 转译为 jest@30 实际接受
 * 的复数 `--testPathPatterns=<value>`，同时在 Windows 上修正 pnpm.cmd
 * 转发导致的反斜杠加倍。两个问题合并处理是因为它们只在同一个值上生效、
 * 且都只为兼容本仓库这一条历史命令写法而存在，一旦任务卡文档改用当前
 * jest CLI 的规范写法即可整体删除本函数。
 */
function toJestTestPathPatternsArg(value) {
  const normalized =
    process.platform === "win32" ? value.replace(/\\\\/g, "\\") : value;
  return `${TEST_PATH_PATTERNS_FLAG}=${normalized}`;
}

const rawArgs = process.argv.slice(2);
const forwardedArgs = [];
for (let i = 0; i < rawArgs.length; i += 1) {
  const arg = rawArgs[i];
  if (arg === "--") continue; // pnpm 转发分隔符，非 Jest 参数
  if (arg === "--config") {
    i += 1; // 同时跳过其后的路径值，忽略调用方指定的 config
    continue;
  }
  if (arg.startsWith("--config=")) continue;
  if (arg.startsWith(`${TEST_PATH_PATTERN_FLAG}=`)) {
    const value = arg.slice(`${TEST_PATH_PATTERN_FLAG}=`.length);
    forwardedArgs.push(toJestTestPathPatternsArg(value));
    continue;
  }
  if (arg === TEST_PATH_PATTERN_FLAG) {
    i += 1;
    forwardedArgs.push(toJestTestPathPatternsArg(rawArgs[i]));
    continue;
  }
  forwardedArgs.push(arg);
}

process.chdir(appRoot);
await run(["--config", configPath, ...forwardedArgs]);
