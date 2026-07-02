#!/usr/bin/env node
// Migration CLI 入口（T02 遗留缺口，T03 转办补齐，见 `src/data-source.ts` 头部注释）。
//
// 用法：
//   node scripts/migrate.js run      — 执行全部待执行迁移
//   node scripts/migrate.js revert   — 回滚最近一次迁移
//   node scripts/migrate.js show     — 列出迁移状态（已执行/待执行）
//
// 直接调用 TypeORM `DataSource` API 而非 shell 出 `typeorm-ts-node-commonjs`
// CLI 可执行文件，原因：本仓库 `tsconfig.json` 显式设置
// `module: NodeNext`/`moduleResolution: NodeNext`，与 `typeorm` 自带 CLI
// 内部 `ts-node.register()` 默认参数（未覆盖 compilerOptions）组合在本机
// 实测存在解析冲突；此处显式以 `transpileOnly` + 覆盖 `module: CommonJS`
// 注册 `ts-node`，只做类型剥离与降级编译，不做类型检查（类型检查已由
// 独立的 `tsc --noEmit` 步骤覆盖，见 STD_BACKEND_VERIFY），两者职责不重叠。
"use strict";
/* eslint-disable @typescript-eslint/no-require-imports -- 本文件是纯 Node
   CommonJS CLI 入口（非应用源码），需要在运行时动态 `require("ts-node")`
   完成注册后才能再 `require` TS 编写的 `data-source.ts`，属该场景下的
   标准写法，不适用应用代码里禁止裸 require 的约束。 */

const path = require("node:path");

// 优先从仓库根 `.env` 加载（本地/手工执行场景）；生产/容器环境由
// docker-compose `env_file` 直接注入 `process.env`，此时仓库根不存在
// `.env` 文件属预期情况，静默跳过，不视为错误。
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

const { AppDataSource } = require(
  path.join(__dirname, "..", "src", "data-source.ts"),
);

const command = process.argv[2];
const VALID_COMMANDS = ["run", "revert", "show"];

async function main() {
  if (!VALID_COMMANDS.includes(command)) {
    throw new Error(
      `未知命令: "${String(command)}"，仅支持 ${VALID_COMMANDS.join("|")}`,
    );
  }

  await AppDataSource.initialize();
  try {
    if (command === "run") {
      const executed = await AppDataSource.runMigrations({
        transaction: "each",
      });
      console.log(
        `[migrate] 已执行 ${executed.length} 个迁移：`,
        executed.map((m) => m.name),
      );
    } else if (command === "revert") {
      await AppDataSource.undoLastMigration({ transaction: "each" });
      console.log("[migrate] 已回滚最近一个迁移");
    } else if (command === "show") {
      await AppDataSource.showMigrations();
    }
  } finally {
    await AppDataSource.destroy();
  }
}

main().catch((err) => {
  console.error("[migrate] 失败：", err);
  process.exitCode = 1;
});
