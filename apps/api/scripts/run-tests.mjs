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
//
// ============================================================================
// G55（并行 flaky 修复，2026-07-17）——两段式全量回归编排
// ----------------------------------------------------------------------------
// 背景：本机 20 逻辑核，Jest 默认 maxWorkers≈19。全量套件里有一批 spec 连接
// 真实共享 DATABASE_URL / REDIS_URL（不是每个 suite 自建隔离库），当它们被分到
// 不同并行 worker 进程同时跑时会互相争抢真实资源，产生一个"移动的"flaky：
//   · announcement-delivery.spec.ts 的 claimWaitingBindingDue(50) 是
//     `WHERE status='WAITING_BINDING' ... LIMIT 50` 批量查询，别的并行 worker
//     同时往同一张共享表写 WAITING_BINDING 行会挤占批次名额，令目标行落榜、
//     results.find(...) 拿到 undefined。
//   · announcement-delivery-crash.spec.ts 甚至对共享表做 ALTER TABLE ... RENAME
//     再改回来，并行时其他 worker 撞见"表不存在"真实 PG 错误。
//   · task-sync-outbox-worker.spec.ts 虽用 CREATE DATABASE 做了每-suite 隔离，
//     但它起真实 Redis + 真实 BullMQ 两 worker 竞速，系统级 20 路并行负载下
//     CPU 调度延迟令"两 worker 各恰好抢到 1 个 job"的真实并发断言时序抖动
//     （该文件第 217-231 行已记录 2026-07-15/16 两晚同一结论）。
// 锚定单跑永远全绿——只有全量并行跑才偶发，这让 gates.mjs 的 0-failed 门禁不可靠。
//
// 技术约束：Jest 的 projects:[...] 多项目配置不支持 per-project maxWorkers，
// maxWorkers 是全局/CLI 级选项、作用于整个跑。所以无法用"一个 config 两个
// project、一个高并发一个串行"达到部分并行部分串行。
//
// 修法（不碰产品代码、不改任何断言/超时/真实性）：把上述真实 PG/Redis 集成
// 套件从高并行 worker 池里隔离出来串行跑（--runInBand），其余快速单测仍维持
// 默认高并行度。实现为：只在"全量回归"调用（未显式传 --testPathPattern 的
// 场景）时，本脚本 spawn 自身两次子进程——第一段跑集成清单以外的全部 spec
// （高并行），第二段用 --runInBand 只跑集成清单（串行，同时避免这批文件彼此
// 之间继续争抢同一张共享表）。两段的 Jest "Tests:" 汇总行合并后重新打印一行
// 同格式汇总，供 gates.mjs 的 /^Tests:.*$/m 正则解析；任一段有 failed/非零
// 退出码则整体非零。单文件锚定模式（调用方传了 --testPathPattern）保持原样
// 单段直跑，不受本编排影响。
//
// 清单排查方法（两级判据，缺一漏判）：(1) 直连字面量——文件里直接读
// DATABASE_URL/REDIS_URL 或 `new DataSource`/`new Redis(...)`；(2) 间接经由
// `Test.createTestingModule({ imports: [AppModule] })` + `app.init()` 冷启动
// 整个 AppModule——AppModule 内部真实装配 TypeORM DataSource + Redis +
// BullMQ，文件本身不含字面量关键字，只能靠"AppModule 全量 boot"这个二级
// 判据识别（health.spec.ts / task-sync-command-port.spec.ts /
// c4-file-binding.spec.ts / openapi-generator.spec.ts 属此类）。全清单共
// 26 个真实连接 spec，逐个读代码源码确认，非猜测（2026-07-17 合并 Task 4F
// S1-S3 时新增 3 个：task-sync-production-migration.spec.ts /
// task-sync-reconciliation.integration.spec.ts /
// task-sync-run-finalizer.integration.spec.ts；同批的
// task-sync-feishu-executor.integration.spec.ts 逐行核实为本地 node:http
// 模拟、不连真实 PG/Redis，判定不需要加入）。
// ============================================================================
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { run } from "jest";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.join(__dirname, "..");
const configPath = path.join(appRoot, "jest.config.ts");
const thisScript = fileURLToPath(import.meta.url);

// Direct Jest API calls bypass `jest/bin/jest.js`, so establish the same
// canonical runtime before Jest snapshots the environment for each suite.
process.env.NODE_ENV = "test";
process.env.LLM_PROVIDER = "mock";

const TEST_PATH_PATTERN_FLAG = "--testPathPattern";
const TEST_PATH_PATTERNS_FLAG = "--testPathPatterns";

// —— G55：需要串行隔离的真实 PG/Redis 集成套件清单 ——
// 判据：连接真实 DATABASE_URL 或真实 REDIS_URL（逐个读代码确认，非猜测）。
// 相对 appRoot（apps/api）的 POSIX 风格路径；下方转成 Jest 的 testPathPatterns
// 正则（Jest 内部对文件路径统一用 "/"，故用 "/" 拼接即可跨平台匹配）。
// 新增/删除真实连接文件时同步维护本清单——清单完整性直接决定 flaky 是否修净。
//
// 判据覆盖两类真实连接姿势：
//   (1) 直连字面量——文件里直接读 DATABASE_URL/REDIS_URL 或 `new DataSource`/
//       `new Redis(...)`（grep 关键字可直接命中）；
//   (2) 间接经由 `Test.createTestingModule({ imports: [AppModule] })` +
//       `app.init()` 冷启动整个 AppModule——AppModule 内部真实装配 TypeORM
//       DataSource + Redis + BullMQ，测试文件本身不含字面量关键字，只能靠
//       "AppModule 全量 boot" 这个二级判据识别。首版清单只搜了 (1) 类关键字，
//       漏了 4 个 (2) 类文件——已逐文件读代码核实补齐（见下方行内注释）。
//       特别地：c4-file-binding.spec.ts / task-sync-command-port.spec.ts 曾被
//       误判为"纯/mock 不连真实资源"而排除，系只看到 ioredis-mock 却未注意到
//       二者仍经真实 DataSource 连共享 PG（后者 describe 标题即 "real
//       PostgreSQL transaction"）——本版纠正补入。
const G55_INTEGRATION_SPECS = [
  "src/health/health.spec.ts", // (2) 冷启动 AppModule=真实DB/Redis/BullMQ；文件自带 G39 注释证实
  "src/infrastructure/managed-redis-client.spec.ts",
  "src/modules/bot/delegation/delegation-cross-user-injection.spec.ts", // (2) 安全修复回归（2026-07-17）：真启 AppModule + 真实共享 Postgres（getDataSourceToken 真 DataSource），同 c4-file-binding.spec.ts 手法；争抢点=共享 PG 的 members/conversation_sessions/delegations 等表
  "src/modules/announcement/announcement-delivery-stats-real-integration.spec.ts",
  "src/modules/notification/announcement-delivery/announcement-delivery.spec.ts",
  "src/modules/notification/announcement-delivery/announcement-delivery-crash.spec.ts",
  "src/modules/recruitment/recruitment-batch-token.store.integration.spec.ts",
  "src/modules/task/task-batch-token.store.integration.spec.ts",
  "src/modules/task-sync/task-sync-worker-app-wiring-closed.spec.ts", // (2) 4F/S6：真 AppModule 冷启动（默认关闭态，静态 import，依赖 ambient DATABASE_URL/REDIS_URL 同 health.spec.ts）
  "src/modules/task-sync/task-sync-worker-app-wiring-enabled.spec.ts", // (1)+(2) 4F/S6：直连 DATABASE_URL/REDIS_URL（new DataSource 查 sync_outbox 计数、new Redis 扫 key）+ 真 AppModule 冷启动（TASK_SYNC_WORKER_ENABLED=true 态，动态 import 避开 hoisting）
  // W1（微信个人号 ClawBot 网关基建）：三个文件直连 `DATABASE_URL`
  // （`test-support/real-db-fixtures.ts` 的 `getTestDataSource()`），覆盖绑定
  // 唯一性/单轮询者租约的真实并发场景（`Promise.all`/`Promise.allSettled`
  // 争抢同一张共享表），与本清单其余"真实并发争抢共享表"文件同一判据，
  // 并行跑会互相踩脏彼此的 `TEST_MARKER` 前缀数据（已实测复现）。这三个文件
  // 用裸 `DataSource` 直连真 PG，不启 `AppModule`，故不需要 `createSafeTestingModule`
  // helper、不需要 `--forceExit`——按普通真PG集成 spec 加入本清单即可。
  "src/modules/im-gateway/wechat/wechat-poll-lease.service.spec.ts",
  "src/modules/im-gateway/wechat/wechat-binding.service.spec.ts",
  "src/modules/im-gateway/wechat/wechat-longpoll-worker.service.spec.ts",
  "src/provider-contracts/openapi-generator.spec.ts", // (2) spawnSync 子进程跑 generate-openapi.js，内部 NestFactory.create(AppModule) 真连同一份共享 PG/Redis
  "test/c4-file-binding.spec.ts", // (2) 真启 AppModule + 真实本地 Postgres（getDataSourceToken 真 DataSource）；仅 REDIS_CLIENT 换 ioredis-mock，真实争抢点=共享 PG
  "test/feishu-write-worker-restart.integration.spec.ts",
  "test/notification-delivery-persistence.spec.ts",
  "test/notification-required-delivery-recovery.spec.ts",
  "test/notification-required-delivery-store.spec.ts",
  "test/privacy-sweep.spec.ts",
  "test/public-projection.integration.spec.ts",
  "test/task-sync-command-port.spec.ts", // (2) describe 标题即 "real PostgreSQL transaction"；AppModule + getDataSourceToken() 真事务
  "test/task-sync-incident.integration.spec.ts",
  "test/task-sync-incident-notification-migration.spec.ts",
  "test/task-sync-incident-recipients.spec.ts",
  "test/task-sync-outbox-migration.spec.ts",
  "test/task-sync-outbox-store.spec.ts",
  "test/task-sync-outbox-worker.spec.ts",
  "test/task-sync-production-migration.spec.ts", // (1) 4F/S3 R3b：直连 DATABASE_URL + `new DataSource`，真实 PG migration up/down 套件
  "test/task-sync-reconciliation-batch-conflict-sweep-failure.integration.spec.ts", // (1)+(2) 4F/S5 sol 补审返修（Q3-B/Q4）：同下一行同一判据——直连 DATABASE_URL 起独立库 + createSafeTestingModule 冷启动 TaskSyncModule
  "test/task-sync-reconciliation-batch.integration.spec.ts", // (1)+(2) 4F/S5：直连 DATABASE_URL 起独立库（两个 describe 各自 CREATE DATABASE）+ createSafeTestingModule 冷启动 TaskSyncModule getDataSourceToken() 真事务，同 task-sync-reconciliation.integration.spec.ts 同一判据
  "test/task-sync-reconciliation.integration.spec.ts", // (1)+(2) 4F/S1：直连 DATABASE_URL 起独立库 + AppModule getDataSourceToken() 真事务
  "test/task-sync-run-finalizer.integration.spec.ts", // (2) 4F/S4-finalizer：AppModule + getDataSourceToken() 真 PostgreSQL（describe 标题 "real PostgreSQL"）
  "test/task-sync-snapshot-identity-migration.spec.ts",
];
// 明确排除（核实过、非真实连接，不进本清单）：
//   test/task-sync-feishu-executor.integration.spec.ts —— 4F/S2，起本地 node:http
//   server 模拟飞书协议，全文件 grep 0 命中 DataSource/Redis/DATABASE_URL/
//   REDIS_URL/TestingModule/AppModule，不占用共享 PG/Redis，无需串行隔离。

// 把清单每个相对路径转义为可安全喂给 Jest testPathPatterns 的正则片段
// （锚定文件结尾，转义正则元字符）。
function specPathToRegex(relPosixPath) {
  const escaped = relPosixPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return `${escaped}$`;
}
const G55_INTEGRATION_REGEX = `(${G55_INTEGRATION_SPECS.map(specPathToRegex).join("|")})`;

const G55_SEGMENT_FLAG = "--g55-segment";
const G55_SEGMENTS = { UNIT: "unit", INTEGRATION: "integration" };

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

// —— 解析出是否处于"锚定/单文件模式"（调用方传了 --testPathPattern[s]）以及
//    本进程是否是被父进程 spawn 出来的某一段（--g55-segment=...）。 ——
let g55Segment = null;
let callerSuppliedTestPathPattern = false;
const forwardedArgs = [];
for (let i = 0; i < rawArgs.length; i += 1) {
  const arg = rawArgs[i];
  if (arg === "--") continue; // pnpm 转发分隔符，非 Jest 参数
  if (arg === "--config") {
    i += 1; // 同时跳过其后的路径值，忽略调用方指定的 config
    continue;
  }
  if (arg.startsWith("--config=")) continue;
  if (arg.startsWith(`${G55_SEGMENT_FLAG}=`)) {
    g55Segment = arg.slice(`${G55_SEGMENT_FLAG}=`.length);
    continue;
  }
  if (arg.startsWith(`${TEST_PATH_PATTERN_FLAG}=`)) {
    callerSuppliedTestPathPattern = true;
    const value = arg.slice(`${TEST_PATH_PATTERN_FLAG}=`.length);
    forwardedArgs.push(toJestTestPathPatternsArg(value));
    continue;
  }
  if (arg === TEST_PATH_PATTERN_FLAG) {
    callerSuppliedTestPathPattern = true;
    i += 1;
    forwardedArgs.push(toJestTestPathPatternsArg(rawArgs[i]));
    continue;
  }
  if (arg.startsWith(`${TEST_PATH_PATTERNS_FLAG}=`) || arg === TEST_PATH_PATTERNS_FLAG) {
    callerSuppliedTestPathPattern = true;
  }
  forwardedArgs.push(arg);
}

process.chdir(appRoot);

// —— 叶子执行：真正调用 Jest 的一次跑。 ——
// 三种进入路径都走这里：
//   (a) 锚定/单文件模式（调用方传了 --testPathPattern[s]）——单段直跑，行为不变；
//   (b) 被父进程 spawn 的 unit 段——忽略集成清单（testPathIgnorePatterns）并行跑；
//   (c) 被父进程 spawn 的 integration 段——只跑集成清单、--runInBand 串行跑。
async function runLeaf(extraArgs) {
  await run(["--config", configPath, ...forwardedArgs, ...extraArgs]);
}

if (callerSuppliedTestPathPattern) {
  // (a) 锚定/单文件模式：保持历史行为，单段直跑，不做两段编排
  // （单进程单文件跑不存在"多集成套件互相争抢共享表"的问题）。
  await runLeaf([]);
} else if (g55Segment === G55_SEGMENTS.UNIT) {
  // (b) 快速单测段：排除集成清单，走 Jest 默认高并行 maxWorkers。
  await runLeaf([`--testPathIgnorePatterns=/node_modules/`, `--testPathIgnorePatterns=${G55_INTEGRATION_REGEX}`]);
} else if (g55Segment === G55_SEGMENTS.INTEGRATION) {
  // (c) 真实 PG/Redis 集成段：只跑集成清单，串行（--runInBand），
  // 既与快速单测池分开、也避免这批文件彼此继续争抢同一张共享表。
  //
  // --forceExit 历史必要性（已解决，G64 收尾，2026-07-18）：清单里此前 4 个
  // 真启 AppModule 的 spec（health.spec.ts / task-sync-command-port.spec.ts /
  // c4-file-binding.spec.ts / privacy-sweep.spec.ts）经由 AppModule 装配的
  // 飞书 `WSClient`（`@larksuiteoapi/node-sdk`）在测试 teardown 后仍持有一个
  // 不会自然关闭的重连句柄（Jest 自身报 "did not exit ... after the test run
  // has completed" + "Cannot log after tests are done" 来自该 WSClient），
  // `--runInBand` 单进程跑没有外层 worker 池强杀它，实测会让进程真实永久
  // 挂起（EXIT_CODE=124）。
  //
  // G64 收尾：`test-support/safe-testing-module.ts` 的 `createSafeTestingModule()`
  // 已把全部 9 个真启 `AppModule`/冷启动 `TaskSyncModule` 的泄漏源 spec
  // （health.spec.ts / task-sync-command-port.spec.ts / c4-file-binding.spec.ts /
  // privacy-sweep.spec.ts / task-sync-reconciliation.integration.spec.ts /
  // task-sync-run-finalizer.integration.spec.ts / 以及本轮新迁移的
  // src/modules/bot/delegation/delegation-cross-user-injection.spec.ts /
  // src/modules/task-sync/task-sync-worker-app-wiring-closed.spec.ts /
  // src/modules/task-sync/task-sync-worker-app-wiring-enabled.spec.ts）统一
  // 改成 `overrideProvider` 成 noop 生命周期，真实 WSClient 长连接握手从根上
  // 不再发生。迁移过程中额外实测发现（不是原有 forceExit 掩盖的同一问题，是
  // noop 掉 FeishuEventSubscriber 后 teardown 变快、意外暴露的另一条独立
  // 竞态）：`task-sync-worker-app-wiring-{closed,enabled}.spec.ts` 未 override
  // `KnowledgeModule` 的 `FeishuWriteProcessor`（独立 `@Processor`，真实
  // BullMQ Worker）时，进程退出前该 Worker 的 Redis 连接来不及关闭，抛
  // `Error: Unhandled error. ([Error: Connection is closed.])` 崩溃
  // （EXIT_CODE=1，5/5 次确定性复现，非断言失败）——已同款追加
  // `.overrideProvider(FeishuWriteProcessor).useValue({})` +
  // 队列 token noop mock 修复（与 c4-file-binding.spec.ts/privacy-sweep.spec.ts
  // 既有先例同一手法），修复后两个文件各自 3/3 次确定性 EXIT=0。
  //
  // 去掉 `--forceExit` 后跑过一次真实集成段（`timeout 540`），干净退出，
  // 详见 wt/g64/DELIVERY-G64-FINISH.md 登记的证据（EXIT 码 + Tests 汇总行）。
  // 若未来又新增一个真启 AppModule 的 spec 却忘了套 `createSafeTestingModule`，
  // 集成段会重新出现 EXIT_CODE=124（挂起）——不要用重新加回 `--forceExit`
  // 掩盖，去修那个新 spec 本身。
  await runLeaf([`${TEST_PATH_PATTERNS_FLAG}=${G55_INTEGRATION_REGEX}`, "--runInBand"]);
} else {
  // —— 全量回归编排（父进程）：spawn 自身两段，合并 "Tests:" 汇总后统一输出。 ——
  await orchestrateFullRegression();
}

// —— 全量回归两段编排实现 ——
async function orchestrateFullRegression() {
  // 顺序：先并行段（占满 CPU 快速跑完 ~1770 单测），再串行集成段（独占资源、
  // 真实两 worker 竞速/真崩溃不再被别的 worker 饿死）。两段顺序执行、不并发。
  const segments = [
    { label: "unit (parallel)", flag: `${G55_SEGMENT_FLAG}=${G55_SEGMENTS.UNIT}` },
    { label: "integration (serial --runInBand)", flag: `${G55_SEGMENT_FLAG}=${G55_SEGMENTS.INTEGRATION}` },
  ];

  const summaries = [];
  let anyNonZeroExit = false;

  for (const segment of segments) {
    console.log(`\n===== [G55] 全量回归分段：${segment.label} =====`);
    const started = Date.now();
    // stdout 与 stderr 都必须 pipe 捕获：Jest 的 reporter 把 "Test Suites:"/
    // "Tests:"/"Time:" 汇总行以及测试失败详情统统写到 **stderr**（实测
    // `2>` 重定向可见、`1>` 不可见），只捕 stdout 会永远解析不到 "Tests:" 行。
    // gates.mjs 自身也是把 stdout+stderr 合并后再 /^Tests:.*$/m 匹配的，这里
    // 保持同款做法。两股都原样透传到父进程对应的流，人看日志时顺序/内容不变。
    const child = spawnSync(process.execPath, [thisScript, segment.flag], {
      cwd: appRoot,
      stdio: ["inherit", "pipe", "pipe"],
      encoding: "utf8",
      env: process.env,
      maxBuffer: 256 * 1024 * 1024,
    });
    const stdout = child.stdout ?? "";
    const stderr = child.stderr ?? "";
    process.stdout.write(stdout); // 原样透传子段 stdout
    process.stderr.write(stderr); // 原样透传子段 stderr（含 "Tests:" 汇总行、失败详情）
    const elapsed = ((Date.now() - started) / 1000).toFixed(1);
    console.log(`----- [G55] 分段 ${segment.label} 结束，用时 ${elapsed}s，退出码=${child.status} -----`);

    if (child.status !== 0) anyNonZeroExit = true;
    // 从 stdout+stderr 合并文本里抓 "Tests:" 汇总行（该行在 stderr）。
    const parsed = parseJestSummary(`${stdout}\n${stderr}`);
    if (!parsed) {
      // 拿不到该段的 "Tests:" 汇总行是异常信号（段崩溃/无测试匹配）——
      // 直接判失败，绝不静默假绿。
      console.error(`[G55] 致命：分段 ${segment.label} 未产出可解析的 "Tests:" 汇总行。`);
      anyNonZeroExit = true;
    } else {
      summaries.push({ label: segment.label, ...parsed });
    }
  }

  // —— 合并两段汇总，重新打印一行 gates.mjs 可解析的 "Tests:" 行 ——
  const merged = summaries.reduce(
    (acc, s) => ({
      failed: acc.failed + s.failed,
      passed: acc.passed + s.passed,
      skipped: acc.skipped + s.skipped,
      todo: acc.todo + s.todo,
      total: acc.total + s.total,
    }),
    { failed: 0, passed: 0, skipped: 0, todo: 0, total: 0 },
  );

  console.log(`\n===== [G55] 全量回归两段合并结果 =====`);
  for (const s of summaries) {
    console.log(
      `  · ${s.label}: ${s.failed} failed, ${s.passed} passed, ` +
        `${s.skipped} skipped, ${s.total} total`,
    );
  }
  // gates.mjs 用 /^Tests:.*$/m 匹配这一行，并抓取 "(\d+) failed|passed|skipped|total"。
  // 重建与 Jest 原生同格式的汇总行（只列出非零项 + total，贴近 Jest 习惯；
  // 但 failed/skipped 即便为 0 也显式列出，确保门禁能稳定匹配到这两个字段）。
  const parts = [`${merged.failed} failed`, `${merged.skipped} skipped`];
  if (merged.todo > 0) parts.push(`${merged.todo} todo`);
  parts.push(`${merged.passed} passed`, `${merged.total} total`);
  console.log(`Tests:       ${parts.join(", ")}`);

  process.exitCode = anyNonZeroExit || merged.failed > 0 ? 1 : 0;
}

// 解析 Jest 尾部的 "Tests: X failed, Y passed, Z total" 汇总行。
function parseJestSummary(out) {
  const line = (out.match(/^Tests:.*$/m) || [null])[0];
  if (!line) return null;
  const grab = (key) => {
    const m = line.match(new RegExp(`(\\d+) ${key}`));
    return m ? Number(m[1]) : 0;
  };
  return {
    failed: grab("failed"),
    passed: grab("passed"),
    skipped: grab("skipped"),
    todo: grab("todo"),
    total: grab("total"),
  };
}
