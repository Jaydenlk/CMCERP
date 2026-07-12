#!/usr/bin/env node
// openapi-breaking-diff.mjs — K-1 PR breaking-diff 阻断脚本（docs/17 §2 契约 K）。
//
// 目的：比较两版 OpenAPI 文档（默认：git HEAD 版 apps/api/openapi.json
// vs 当前工作区版 apps/api/openapi.json），检测"破坏性变更"；发现即
// exit 1 阻断 PR/门禁。非破坏性变更（新增端点、新增可选字段等）放行。
//
// 判定为 breaking 的变更类型（卡文§1 第4条逐条落实）：
//   1. 删除 endpoint（某个 path+method 组合在新版消失）
//   2. 删除响应字段（某个响应 schema 的 properties 里字段消失）
//   3. optional→required（某字段从非 required 变为 required——无论是请求体
//      字段还是响应字段，客户端/服务端消费方都可能因此断裂）
//   4. 改类型（同一属性 `type`/`$ref`/`format` 发生变化）
//   5. 删除枚举值（`enum` 数组里某个值在新版消失）
//   6. 成功码变化（同一 operation 原有的 2xx 状态码在新版消失）
//   7. 401/403/404 语义变化（这里落地为：错误响应状态码集合中原有的
//      401/403/404 若在新版消失，视为语义变化——新增 401/403/404 不算
//      breaking，因为只是新增了更严格的保护）
//
// 非 breaking（放行）：新增 endpoint、新增可选字段（不在 required 里）、
// 新增响应字段、新增 tag、operationId 不变的重命名 summary/description。
//
// 用法：
//   node scripts/openapi-breaking-diff.mjs
//     — 默认比较 `git show HEAD:apps/api/openapi.json`（旧版）
//       与工作区当前 `apps/api/openapi.json`（新版）。
//   node scripts/openapi-breaking-diff.mjs --old <path> --new <path>
//     — 显式指定两个 OpenAPI JSON 文件路径做比较（用于自证测试/CI 自定义场景）。
//
// 退出码：0=未发现 breaking；1=发现 breaking 变更（详情打印到 stderr）。
"use strict";

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PATH = path.join(__dirname, "..", "openapi.json");
const REPO_ROOT = path.join(__dirname, "..", "..", "..");

function parseArgs(argv) {
  const opts = { old: null, new: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--old") opts.old = argv[++i];
    else if (argv[i] === "--new") opts.new = argv[++i];
  }
  return opts;
}

function loadOldFromGitHead(relativeToRepoRoot) {
  // `git show HEAD:<path>` 拿最近一次提交的版本；若 openapi.json 从未提交过
  // （比如本卡首次生成、尚未 commit），git show 会非零退出——此时视为
  // "旧版不存在"，全部内容都算新增，不判 breaking（首次建立基线场景）。
  try {
    const out = execFileSync("git", ["show", `HEAD:${relativeToRepoRoot}`], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return JSON.parse(out);
  } catch {
    return null;
  }
}

function loadJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

/** 解析 `$ref` 指向的 schema（仅处理本仓库生成物里唯一出现的
 * `#/components/schemas/<Name>` 形式，不支持外部 $ref）。 */
function resolveSchema(doc, schema) {
  if (!schema) return schema;
  if (schema.$ref && typeof schema.$ref === "string") {
    const m = schema.$ref.match(/^#\/components\/schemas\/(.+)$/);
    if (m && doc.components?.schemas?.[m[1]]) {
      return doc.components.schemas[m[1]];
    }
  }
  return schema;
}

function schemaShapeSignature(doc, schema) {
  const resolved = resolveSchema(doc, schema);
  if (!resolved) return null;
  return {
    type: resolved.type ?? (resolved.$ref ? resolved.$ref : undefined),
    format: resolved.format,
    enum: resolved.enum,
    isArrayOfType: resolved.type === "array" ? resolved.items?.type ?? resolved.items?.$ref : undefined,
  };
}

function typeSignatureEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** 比较同一个 schema（已解析 $ref）在新旧两版之间的 properties/required 差异。
 * 返回 breaking 发现列表（字符串数组）。`context` 用于报错信息前缀。 */
function diffSchemaShape(oldDoc, newDoc, oldSchema, newSchema, context) {
  const findings = [];
  const oldResolved = resolveSchema(oldDoc, oldSchema);
  const newResolved = resolveSchema(newDoc, newSchema);
  if (!oldResolved || !newResolved) return findings;

  const oldProps = oldResolved.properties ?? {};
  const newProps = newResolved.properties ?? {};
  const oldRequired = new Set(oldResolved.required ?? []);
  const newRequired = new Set(newResolved.required ?? []);

  // 1. 枚举值删除（顶层 schema 本身就是枚举，如 query 参数 schema）。
  if (Array.isArray(oldResolved.enum)) {
    const newEnumSet = new Set(Array.isArray(newResolved.enum) ? newResolved.enum : []);
    for (const v of oldResolved.enum) {
      if (!newEnumSet.has(v)) {
        findings.push(`${context}: 删除枚举值 "${v}"`);
      }
    }
  }

  for (const propName of Object.keys(oldProps)) {
    const propContext = `${context}.${propName}`;
    if (!(propName in newProps)) {
      findings.push(`${propContext}: 字段被删除`);
      continue;
    }
    const oldPropSchema = oldProps[propName];
    const newPropSchema = newProps[propName];

    // 2. 枚举值删除（属性级）。
    const oldEnum = resolveSchema(oldDoc, oldPropSchema)?.enum;
    const newEnum = resolveSchema(newDoc, newPropSchema)?.enum;
    if (Array.isArray(oldEnum)) {
      const newEnumSet = new Set(Array.isArray(newEnum) ? newEnum : []);
      for (const v of oldEnum) {
        if (!newEnumSet.has(v)) {
          findings.push(`${propContext}: 删除枚举值 "${v}"`);
        }
      }
    }

    // 3. 类型变化。
    const oldSig = schemaShapeSignature(oldDoc, oldPropSchema);
    const newSig = schemaShapeSignature(newDoc, newPropSchema);
    if (!typeSignatureEqual(oldSig, newSig)) {
      findings.push(
        `${propContext}: 类型变化（${JSON.stringify(oldSig)} → ${JSON.stringify(newSig)}）`,
      );
    }

    // 4. optional → required。
    if (!oldRequired.has(propName) && newRequired.has(propName)) {
      findings.push(`${propContext}: optional → required`);
    }
  }

  return findings;
}

function diffOperationResponses(oldDoc, newDoc, oldOp, newOp, context) {
  const findings = [];
  const oldResponses = oldOp.responses ?? {};
  const newResponses = newOp.responses ?? {};

  const oldCodes = Object.keys(oldResponses);
  const newCodes = new Set(Object.keys(newResponses));

  for (const code of oldCodes) {
    const isSuccess = /^2\d\d$/.test(code);
    const isAuthOrNotFound = ["401", "403", "404"].includes(code);
    if (!newCodes.has(code)) {
      if (isSuccess) {
        findings.push(`${context}: 成功状态码 ${code} 消失`);
      } else if (isAuthOrNotFound) {
        findings.push(`${context}: ${code} 语义响应消失（401/403/404 契约变化）`);
      }
      continue;
    }
    // 响应体 schema 字段级 diff（只在两边都声明了 content.application/json.schema 时比较）。
    const oldContentSchema =
      oldResponses[code]?.content?.["application/json"]?.schema;
    const newContentSchema =
      newResponses[code]?.content?.["application/json"]?.schema;
    if (oldContentSchema && newContentSchema) {
      findings.push(
        ...diffSchemaShape(
          oldDoc,
          newDoc,
          oldContentSchema,
          newContentSchema,
          `${context} response[${code}]`,
        ),
      );
    }
  }

  return findings;
}

function diffOperationRequestBody(oldDoc, newDoc, oldOp, newOp, context) {
  const findings = [];
  const oldSchema = oldOp.requestBody?.content?.["application/json"]?.schema;
  const newSchema = newOp.requestBody?.content?.["application/json"]?.schema;
  if (oldSchema && !newSchema) {
    findings.push(`${context}: requestBody 被删除`);
    return findings;
  }
  if (oldSchema && newSchema) {
    findings.push(...diffSchemaShape(oldDoc, newDoc, oldSchema, newSchema, `${context} requestBody`));
  }
  return findings;
}

function diffOperationParameters(oldOp, newOp, context) {
  const findings = [];
  const oldParams = oldOp.parameters ?? [];
  const newParamsByName = new Map((newOp.parameters ?? []).map((p) => [`${p.in}:${p.name}`, p]));
  for (const p of oldParams) {
    const key = `${p.in}:${p.name}`;
    const newParam = newParamsByName.get(key);
    if (!newParam) {
      // 参数被删除——若原本是 required，属破坏性；若是 optional query 参数
      // 被删，严格来说也是契约变化（客户端仍可能传递该参数，行为从"生效"
      // 变"被忽略"），保守起见一律判 breaking。
      findings.push(`${context}: 参数 ${key} 被删除`);
      continue;
    }
    if (!p.required && newParam.required) {
      findings.push(`${context}: 参数 ${key} optional → required`);
    }
  }
  return findings;
}

function diffDocuments(oldDoc, newDoc) {
  const findings = [];
  const oldPaths = oldDoc.paths ?? {};
  const newPaths = newDoc.paths ?? {};

  for (const routePath of Object.keys(oldPaths)) {
    const oldMethods = oldPaths[routePath];
    const newMethods = newPaths[routePath];
    for (const method of Object.keys(oldMethods)) {
      const context = `${method.toUpperCase()} ${routePath}`;
      if (!newMethods || !(method in newMethods)) {
        findings.push(`${context}: 端点被删除`);
        continue;
      }
      const oldOp = oldMethods[method];
      const newOp = newMethods[method];
      findings.push(...diffOperationParameters(oldOp, newOp, context));
      findings.push(...diffOperationRequestBody(oldDoc, newDoc, oldOp, newOp, context));
      findings.push(...diffOperationResponses(oldDoc, newDoc, oldOp, newOp, context));
    }
  }

  return findings;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));

  let oldDoc;
  let newDoc;
  if (opts.old && opts.new) {
    oldDoc = loadJson(opts.old);
    newDoc = loadJson(opts.new);
  } else {
    const relPath = path.relative(REPO_ROOT, DEFAULT_PATH).split(path.sep).join("/");
    oldDoc = loadOldFromGitHead(relPath);
    newDoc = loadJson(DEFAULT_PATH);
  }

  if (!oldDoc) {
    console.log(
      "[openapi-breaking-diff] 未找到旧版基线（HEAD 中不存在 openapi.json 或首次建立基线），跳过 breaking 检测。",
    );
    process.exit(0);
  }

  const findings = diffDocuments(oldDoc, newDoc);

  if (findings.length > 0) {
    console.error(`[openapi-breaking-diff] ❌ 检测到 ${findings.length} 处破坏性契约变更：`);
    for (const f of findings) {
      console.error(`  - ${f}`);
    }
    console.error(
      "[openapi-breaking-diff] 若确认是有意的破坏性变更：需同提交改完所有消费者并经 leader 批准（docs/14 §6 K-1 阻断规则），不得静默放行。",
    );
    process.exit(1);
  }

  console.log("[openapi-breaking-diff] ✅ 未检测到破坏性契约变更。");
  process.exit(0);
}

main();
