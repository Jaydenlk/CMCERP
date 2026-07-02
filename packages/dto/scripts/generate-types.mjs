#!/usr/bin/env node
// packages/dto 的 OpenAPI → TS 类型生成脚本骨架（T01）。
//
// 约定（对齐《架构》§1.1、§2.1 与《接口设计》§1.7）：
//   - 唯一输入来源是 apps/api 产出的 OpenAPI 描述（apps/api/openapi.json）。
//   - apps/api 尚无业务路由时不存在该文件，此时回退到本包内的占位 schema
//     （openapi/placeholder.json，paths 为空），保证生成管线始终可运行、
//     产出结构合理的空产物，而不是报错阻断构建。
//   - 本脚本只做"OpenAPI → TS 类型"的机械转换，禁止在此手写任何业务字段，
//     业务 DTO 随各业务任务在 apps/api 落地真实路由后由本脚本增量生成。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import openapiTS, { astToString } from "openapi-typescript";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.join(__dirname, "..");
const monorepoRoot = path.join(packageRoot, "..", "..");

const realSpecPath = path.join(monorepoRoot, "apps", "api", "openapi.json");
const placeholderSpecPath = path.join(packageRoot, "openapi", "placeholder.json");

const usingRealSpec = existsSync(realSpecPath);
const specPath = usingRealSpec ? realSpecPath : placeholderSpecPath;

console.log(`[dto:generate] OpenAPI 输入来源: ${specPath}`);
if (!usingRealSpec) {
  console.log(
    "[dto:generate] apps/api 尚未产出真实 OpenAPI 描述（业务路由未上线），" +
      "使用占位 schema 生成空产物；业务 DTO 将在对应业务任务落地真实路由后自动生成（不得手写补齐）。",
  );
}

const spec = JSON.parse(readFileSync(specPath, "utf-8"));
const ast = await openapiTS(spec, { silent: true });
const generatedSource = astToString(ast);

const generatedDir = path.join(packageRoot, "src", "generated");
mkdirSync(generatedDir, { recursive: true });
const outputPath = path.join(generatedDir, "schema.ts");
writeFileSync(outputPath, generatedSource, "utf-8");

console.log(`[dto:generate] 已生成: ${outputPath}`);
