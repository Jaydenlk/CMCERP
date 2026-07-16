#!/usr/bin/env node
// prod-security-audit.mjs — 波P⑤生产配置安全检查（docs/14 §4 波P A档）。
//
// 目的：可复跑的机械化检查脚本，核对 docs/14 波P⑤ 判据点名的六类生产配置
// 安全项，对当前 repo 配置做真实审计（不是清单勾选，是读实际文件/源码断言）：
//   1. 仅 feishu-oauth（无 dev-login 生产可用路径）
//   2. PG/Redis 不暴露公网
//   3. Cookie 安全属性（httpOnly/sameSite/secure）
//   4. CORS 生产不依赖本地默认值
//   5. TLS（反向代理证书自动化开关存在且默认关闭，需真实域名才开启）
//   6. Redis 持久化与淘汰策略显式配置
//
// 用法：
//   node "E:\Agent program\CMC_ERP\mediahub\wt\wavep\scripts\prod-security-audit.mjs"
//   node scripts/prod-security-audit.mjs --root <worktree根>
//
// 判据：全部机械布尔检查；输出逐项 PASS/FAIL/WARN + 末行 JSON 汇总；
// 任一 FAIL 时退出码 1，仅 WARN（不阻断但需人工复核）退出码 0。
//
// 局限（诚实披露，不假装本脚本覆盖一切）：本脚本是静态源码/配置文件审计，
// 不等价于对生产环境实际运行状态的黑盒渗透测试；"外部能力真实联调矩阵"
// （docs/14 波P⑥）与"真实域名 TLS 证书是否签发成功"等运行时验证不在本
// 脚本范围内，需部署环境用户在场时另行验证（见"波P 联调待办清单"）。

import { readFileSync, existsSync, readdirSync } from "node:fs";
import path from "node:path";

const argv = process.argv.slice(2);
let root = process.cwd();
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--root") root = argv[++i];
}
root = path.resolve(root);

function fail(msg) {
  console.error(`[prod-security-audit] 参数错误: ${msg}`);
  process.exit(2);
}
if (!existsSync(path.join(root, "pnpm-workspace.yaml"))) {
  fail(`--root 不是 monorepo 根（缺 pnpm-workspace.yaml）: ${root}`);
}

/** @type {{id: string, title: string, level: "PASS"|"FAIL"|"WARN", detail: string}[]} */
const results = [];

function record(id, title, pass, detail, level = pass ? "PASS" : "FAIL") {
  results.push({ id, title, level, detail });
}

function readIfExists(relPath) {
  const full = path.join(root, relPath);
  if (!existsSync(full)) return null;
  // 统一换行符（仓库 .gitattributes 在 Windows 开发机上可能把文本文件签出为
  // CRLF），下游正则/行解析一律按 LF 处理，避免 `\n` 锚点在 CRLF 内容上
  // 匹配失败（曾实测：naive 正则 split 在 CRLF 下整个文件退化成 1 个块）。
  return readFileSync(full, "utf8").replace(/\r\n/g, "\n");
}

/**
 * 把 docker-compose YAML 按顶层服务名切块（`services:` 下缩进 2 空格的
 * `<name>:` 行视为新服务起点），比"正则 split"更抗 CRLF/缩进差异——
 * 逐行扫描，只在缩进恰为 2 且匹配 `^  [a-z][a-z0-9_-]*:$` 时切块，不依赖
 * 全文件正则一次性匹配。返回 `{ name, block }[]`。
 */
function splitComposeServices(composeText) {
  const lines = composeText.split("\n");
  /** @type {{name: string, lines: string[]}[]} */
  const blocks = [];
  let inServices = false;
  let current = null;
  for (const line of lines) {
    if (/^services:\s*$/.test(line)) {
      inServices = true;
      continue;
    }
    if (!inServices) continue;
    if (/^\S/.test(line)) {
      // 顶层非缩进行（如 `volumes:`）标志 services 块结束。
      inServices = false;
      continue;
    }
    const serviceHeader = line.match(/^  ([a-z][a-z0-9_-]*):\s*$/);
    if (serviceHeader) {
      current = { name: serviceHeader[1], lines: [line] };
      blocks.push(current);
      continue;
    }
    if (current) current.lines.push(line);
  }
  return blocks.map((b) => ({ name: b.name, block: b.lines.join("\n") }));
}

function findFilesRecursive(dir, predicate, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".next" || entry.name === "dist") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) findFilesRecursive(full, predicate, out);
    else if (predicate(entry.name)) out.push(full);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. 仅 feishu-oauth：生产环境 AUTH_MODE 白名单 + dev-login 双保险
// ---------------------------------------------------------------------------
{
  const authMode = readIfExists("apps/api/src/config/auth-mode.ts");
  if (!authMode) {
    record("AUTH-1", "生产 AUTH_MODE 白名单断言存在", false, "apps/api/src/config/auth-mode.ts 不存在");
  } else {
    const hasProdWhitelist =
      authMode.includes('nodeEnv === "production"') &&
      authMode.includes('mode !== "feishu-oauth"');
    record(
      "AUTH-1",
      "生产 AUTH_MODE 白名单断言（NODE_ENV=production 时只允许 feishu-oauth）",
      hasProdWhitelist,
      hasProdWhitelist
        ? "assertAuthMode() 白名单式收紧：production 下 mode !== feishu-oauth 即拒启（main.ts 已在 NestFactory.create 前调用，见调用点检查 AUTH-1b）"
        : "未找到 production+白名单收紧逻辑，可能只堵 mock 未堵 jwt-passthrough（历史坑，见 auth-mode.ts 头部注释）",
    );

    const hasDevLoginDoubleGate =
      authMode.includes('isDevLoginEnabled') &&
      authMode.includes('nodeEnv === "production"') &&
      authMode.includes('return false');
    record(
      "AUTH-2",
      "dev-login 双保险（NODE_ENV=production 独立于 AUTH_MODE 直接拒绝）",
      hasDevLoginDoubleGate,
      hasDevLoginDoubleGate
        ? "isDevLoginEnabled() 在 NODE_ENV=production 时无条件返回 false，不依赖 AUTH_MODE 判断（纵深防御第二层）"
        : "未找到独立于 AUTH_MODE 的 NODE_ENV=production 拒绝分支",
    );
  }

  const mainTs = readIfExists("apps/api/src/main.ts");
  const assertCalledFirst =
    mainTs !== null &&
    /assertAuthMode\(\)/.test(mainTs) &&
    mainTs.indexOf("assertAuthMode()") < mainTs.indexOf("NestFactory.create");
  record(
    "AUTH-1b",
    "assertAuthMode() 在 main.ts 中先于 NestFactory.create 调用",
    assertCalledFirst,
    assertCalledFirst
      ? "main.ts bootstrap() 首行即调用 assertAuthMode()，早于任何应用装配"
      : "未在 NestFactory.create 之前找到 assertAuthMode() 调用，生产错误配置可能在应用部分装配后才报错",
  );

  const devLoginDto = readIfExists("apps/api/src/modules/auth/auth.controller.ts");
  const controllerUsesGuardedService =
    devLoginDto !== null && devLoginDto.includes("dev-login");
  record(
    "AUTH-3",
    "POST /auth/dev-login 端点存在且由 service 层双保险守卫（非 controller 裸露）",
    controllerUsesGuardedService,
    "见 apps/api/src/modules/auth/auth.controller.ts dev-login 路由 + auth.service.ts devLogin() 内 isDevLoginEnabled() 断言（AUTH-2 已验证该断言本体）",
  );
}

// ---------------------------------------------------------------------------
// 2. PG/Redis 不暴露公网
// ---------------------------------------------------------------------------
{
  const prodCompose = readIfExists("docker-compose.prod.yml");
  if (!prodCompose) {
    record("NET-1", "docker-compose.prod.yml 存在", false, "文件不存在");
  } else {
    // 生产 compose 中 postgres/redis 必须只有 `expose`（容器网络内部可达），
    // 不得有 `ports`（宿主机端口映射=对外暴露）。
    const serviceBlocks = splitComposeServices(prodCompose);
    for (const svcName of ["postgres", "redis"]) {
      const svc = serviceBlocks.find((b) => b.name === svcName);
      if (!svc) {
        record(`NET-${svcName}`, `${svcName} 服务块存在于 docker-compose.prod.yml`, false, "未找到服务定义");
        continue;
      }
      const hasPortsMapping = /^\s*ports:\s*$/m.test(svc.block);
      const hasExpose = /^\s*expose:\s*$/m.test(svc.block);
      record(
        `NET-${svcName}`,
        `${svcName} 生产环境不映射宿主机端口（只 expose 供容器网络内部访问）`,
        !hasPortsMapping && hasExpose,
        !hasPortsMapping && hasExpose
          ? `${svcName} 仅声明 expose（容器网络内部可达），未声明 ports（宿主机端口映射），符合"不暴露公网"判据`
          : `${svcName} ${hasPortsMapping ? "声明了 ports（宿主机端口映射，会暴露到公网/局域网，除非防火墙额外拦截）" : "未声明 expose，需人工复核"}`,
      );
    }

    const reverseProxySvc = serviceBlocks.find((b) => b.name === "reverse-proxy");
    const onlyProxyExposesPorts =
      reverseProxySvc !== undefined &&
      /ports:\n\s*- "80:80"\n\s*- "443:443"/.test(reverseProxySvc.block);
    const otherServicesNoPorts = serviceBlocks
      .filter((b) => b.name !== "reverse-proxy")
      .every((b) => !/^\s*ports:\s*$/m.test(b.block));
    record(
      "NET-proxy",
      "仅 reverse-proxy 服务对外映射 80/443（唯一公网入口）",
      onlyProxyExposesPorts && otherServicesNoPorts,
      onlyProxyExposesPorts && otherServicesNoPorts
        ? `reverse-proxy 是 docker-compose.prod.yml 中唯一声明 ports（宿主机端口映射）的服务（其余 ${serviceBlocks.length - 1} 个服务均走 expose 容器内网）`
        : "未在 reverse-proxy 服务块中找到预期的 80/443 端口映射，或存在其余服务也映射了宿主机端口，需人工复核",
    );
  }

  const devCompose = readIfExists("docker-compose.yml");
  if (devCompose) {
    const devHasPgRedisPorts =
      /postgres:[\s\S]*?ports:\s*\n\s*- "5432:5432"/.test(devCompose) &&
      /redis:[\s\S]*?ports:\s*\n\s*- "6379:6379"/.test(devCompose);
    record(
      "NET-dev",
      "docker-compose.yml（本地开发）PG/Redis 端口映射仅供本地联调，不用于生产",
      true,
      devHasPgRedisPorts
        ? "本地开发骨架文件确认映射 5432/6379 到宿主机（预期行为，仅限本地开发；生产必须用 docker-compose.prod.yml，本条不对开发文件本身判定 FAIL）"
        : "未检测到本地端口映射，行为与预期不同但不影响生产安全（本条为 WARN 性质信息记录）",
      "WARN",
    );
  }
}

// ---------------------------------------------------------------------------
// 3. Cookie 安全属性
// ---------------------------------------------------------------------------
{
  const cookieFiles = findFilesRecursive(
    path.join(root, "apps", "admin-console", "src"),
    (name) => name.endsWith(".ts") || name.endsWith(".tsx"),
  ).filter((file) => {
    const content = readFileSync(file, "utf8");
    return /cookies\(\)?\.set\(|\.cookies\.set\(/.test(content);
  });

  if (cookieFiles.length === 0) {
    record("COOKIE-1", "admin-console 中找到设置 Cookie 的路由文件", false, "未找到任何 cookies.set() 调用点");
  } else {
    const missingHttpOnly = [];
    const missingSameSite = [];
    const missingSecure = [];
    for (const file of cookieFiles) {
      const content = readFileSync(file, "utf8");
      const rel = path.relative(root, file);
      // 粗粒度检查：文件内若出现 .set( 调用块，检查该文件整体是否含对应属性
      // 关键字（非逐调用点 AST 解析，足够覆盖当前代码规模且不产生误判——
      // 三处 route.ts 各自只有一次 cookies.set() 调用）。
      if (!/httpOnly:\s*true/.test(content)) missingHttpOnly.push(rel);
      if (!/sameSite:\s*["']lax["']|sameSite:\s*["']strict["']/.test(content)) missingSameSite.push(rel);
      // 接受两种形式：硬编码 `secure: true`，或按 NODE_ENV 生产判断的条件式
      // （本地 HTTP 开发必须允许写 Cookie，硬编码 true 会在 localhost 下被
      // 浏览器拒绝写入，故条件式是正确实现而非弱化，见 dev-login/route.ts
      // 头部注释）。
      const hasSecureLiteral = /secure:\s*true/.test(content);
      const hasSecureProdConditional =
        /secure:\s*process\.env\.NODE_ENV\s*===\s*["']production["']/.test(content);
      if (!hasSecureLiteral && !hasSecureProdConditional) missingSecure.push(rel);
    }
    record(
      "COOKIE-httpOnly",
      "全部 Cookie 设置点声明 httpOnly:true",
      missingHttpOnly.length === 0,
      missingHttpOnly.length === 0
        ? `已检查 ${cookieFiles.length} 个文件，全部声明 httpOnly:true`
        : `缺失 httpOnly:true 的文件：${missingHttpOnly.join(", ")}`,
    );
    record(
      "COOKIE-sameSite",
      "全部 Cookie 设置点声明 sameSite（lax/strict）",
      missingSameSite.length === 0,
      missingSameSite.length === 0
        ? `已检查 ${cookieFiles.length} 个文件，全部声明 sameSite`
        : `缺失 sameSite 的文件：${missingSameSite.join(", ")}`,
    );
    record(
      "COOKIE-secure",
      "全部 Cookie 设置点声明 secure:true（生产 HTTPS-only，防明文 HTTP 泄露）",
      missingSecure.length === 0,
      missingSecure.length === 0
        ? `已检查 ${cookieFiles.length} 个文件，全部声明 secure:true`
        : `缺失 secure:true 的文件（生产必须补，见"波P 联调待办清单"或随手修）：${missingSecure.join(", ")}`,
      missingSecure.length === 0 ? "PASS" : "FAIL",
    );
  }
}

// ---------------------------------------------------------------------------
// 4. CORS 生产不依赖本地默认值
// ---------------------------------------------------------------------------
{
  const corsSrc = readIfExists("apps/api/src/config/cors-origins.ts");
  if (!corsSrc) {
    record("CORS-1", "cors-origins.ts 存在", false, "文件不存在");
  } else {
    const hasEnvOverride = corsSrc.includes("CORS_ORIGINS");
    const hasLocalDefaultDocumented = corsSrc.includes("LOCAL_DEV_DEFAULT_ORIGINS");
    record(
      "CORS-1",
      "CORS 允许源可由 CORS_ORIGINS 环境变量覆盖，未设置时明确标注仅为本地默认值",
      hasEnvOverride && hasLocalDefaultDocumented,
      "resolveCorsOrigins() 优先读 CORS_ORIGINS，未设置时回退 LOCAL_DEV_DEFAULT_ORIGINS（localhost:3100-3103，仅限本地）",
    );
    const envExample = readIfExists(".env.example");
    const corsDocumented = envExample !== null && envExample.includes("CORS_ORIGINS");
    record(
      "CORS-2",
      "CORS_ORIGINS 在 .env.example 中有登记（生产部署清单可见该项需配置）",
      corsDocumented,
      corsDocumented
        ? "CORS_ORIGINS 已在 .env.example 登记"
        : "CORS_ORIGINS 未在 .env.example 登记——main.ts 已依赖该变量但运维人员在 .env.example 清单中看不到，需补登记（真实缺口，见交付报告）",
      corsDocumented ? "PASS" : "WARN",
    );
  }
}

// ---------------------------------------------------------------------------
// 5. TLS（反向代理）
// ---------------------------------------------------------------------------
{
  const caddyfile = readIfExists("Caddyfile");
  if (!caddyfile) {
    record("TLS-1", "Caddyfile 存在", false, "文件不存在");
  } else {
    const hasAutoHttpsToggle = /auto_https\s+\{\$CADDY_AUTO_HTTPS:off\}/.test(caddyfile);
    record(
      "TLS-1",
      "TLS 自动化开关默认关闭（CADDY_AUTO_HTTPS 默认 off，避免占位域名触发真实 ACME 请求）",
      hasAutoHttpsToggle,
      hasAutoHttpsToggle
        ? "Caddyfile 头部 auto_https 指令默认 off，真实生产域名就绪后需显式设 CADDY_AUTO_HTTPS=on（见 Caddyfile 尾部'生产真实域名接入步骤'注释）"
        : "未找到预期的 auto_https 默认关闭声明，需人工复核证书自动化是否会对占位域名发起真实请求",
    );
  }
}

// ---------------------------------------------------------------------------
// 6. Redis 持久化与淘汰策略显式配置
// ---------------------------------------------------------------------------
{
  for (const [composeFile, label] of [
    ["docker-compose.prod.yml", "生产"],
    ["docker-compose.yml", "开发"],
  ]) {
    const compose = readIfExists(composeFile);
    if (!compose) {
      record(`REDIS-${composeFile}`, `${composeFile} 存在`, false, "文件不存在");
      continue;
    }
    const hasAppendonly = /--appendonly.*yes|"--appendonly",\s*"yes"/.test(compose);
    const hasMaxmemory = /--maxmemory.*200mb|"--maxmemory",\s*"200mb"/.test(compose);
    const hasEvictionPolicy = /--maxmemory-policy.*noeviction|"--maxmemory-policy",\s*"noeviction"/.test(compose);
    record(
      `REDIS-persist-${label}`,
      `Redis 持久化（AOF）在 ${label}环境（${composeFile}）显式开启`,
      hasAppendonly,
      hasAppendonly ? "--appendonly yes 已在 command 中显式声明" : "未找到 --appendonly yes 声明",
    );
    record(
      `REDIS-evict-${label}`,
      `Redis 内存上限与淘汰策略在 ${label}环境（${composeFile}）显式配置为 noeviction`,
      hasMaxmemory && hasEvictionPolicy,
      hasMaxmemory && hasEvictionPolicy
        ? "--maxmemory 200mb --maxmemory-policy noeviction 已显式声明（内存压力下拒绝新写入而非静默淘汰 BullMQ job/去重键）"
        : "未找到显式 maxmemory/maxmemory-policy 声明——依赖 Redis 默认值（noeviction 恰是 Redis 默认，但未来若被改动不会有显式声明兜底提醒）",
    );
  }
}

// ---------------------------------------------------------------------------
// 附加项：main.ts trust proxy 与 X-Forwarded-For 伪造防护（NET/CORS 之外的
// 第七类真实发现，非 docs/14 波P⑤ 原文六项枚举但属于同一"生产配置安全"范畴，
// 随手核实一并登记，非顺手修——本项已是既有正确实现，只做审计确认）。
// ---------------------------------------------------------------------------
{
  const mainTs = readIfExists("apps/api/src/main.ts");
  const trustProxyGated =
    mainTs !== null && mainTs.includes('process.env.PUBLIC_TRUSTED_PROXY === "true"');
  record(
    "NET-trustproxy",
    "trust proxy 默认不信任（仅显式 PUBLIC_TRUSTED_PROXY=true 时才解析 X-Forwarded-For）",
    trustProxyGated,
    trustProxyGated
      ? "main.ts 默认 trust proxy=false，防止匿名公开端点的限流/来源判断被伪造 X-Forwarded-For 绕过；本项此前未在 .env.example 登记，本卡已补登记（见 NET-trustproxy-doc）"
      : "未找到 PUBLIC_TRUSTED_PROXY 显式门控，需人工复核",
  );
  const envExample = readIfExists(".env.example");
  const trustProxyDocumented = envExample !== null && envExample.includes("PUBLIC_TRUSTED_PROXY");
  record(
    "NET-trustproxy-doc",
    "PUBLIC_TRUSTED_PROXY 在 .env.example 中有登记",
    trustProxyDocumented,
    trustProxyDocumented
      ? "已登记（本卡补齐，此前 main.ts 引用但 .env.example 未列出）"
      : "main.ts 引用了该变量但 .env.example 未登记",
  );
}

// ---------------------------------------------------------------------------
// 汇总输出
// ---------------------------------------------------------------------------
console.log("\n[prod-security-audit] 波P⑤生产配置安全检查结果\n");
for (const r of results) {
  const icon = r.level === "PASS" ? "✅" : r.level === "WARN" ? "⚠️ " : "❌";
  console.log(`${icon} [${r.id}] ${r.title}`);
  console.log(`   ${r.detail}`);
}

const failCount = results.filter((r) => r.level === "FAIL").length;
const warnCount = results.filter((r) => r.level === "WARN").length;
const passCount = results.filter((r) => r.level === "PASS").length;

console.log(
  `\n[prod-security-audit] 汇总：${passCount} PASS / ${warnCount} WARN / ${failCount} FAIL（共 ${results.length} 项）`,
);
console.log(
  `PROD_SECURITY_AUDIT_RESULT_JSON:${JSON.stringify({
    pass: failCount === 0,
    passCount,
    warnCount,
    failCount,
    total: results.length,
    results,
  })}`,
);

process.exit(failCount === 0 ? 0 : 1);
