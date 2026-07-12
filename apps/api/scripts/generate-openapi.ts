// generate-openapi.ts — K-1 OpenAPI Baseline（docs/17 §2 契约 K）。
//
// 目的：从现有 NestJS controllers/DTO（class-validator 装饰的 class，配合
// `emitDecoratorMetadata: true` 已开启的 reflect-metadata 类型反射）用
// `@nestjs/swagger` 的 `SwaggerModule.createDocument` 生成 OpenAPI 3 文档，
// 写入 `apps/api/openapi.json`，作为契约基线。
//
// 不改任何业务代码/DTO 语义——本脚本只读取现有 AppModule 的路由与 DTO 形状，
// 不新增任何 `@ApiProperty()`/`@ApiTags()` 等 swagger 装饰器到业务源码
// （卡文§1"能不改就不改"）：`class-validator` 装饰器已经让 TypeScript
// `emitDecoratorMetadata` 在属性上留下 `design:type` 元数据，
// `@nestjs/swagger` 的 `SwaggerModule` 能据此反射出基础类型（string/
// number/boolean/Date/数组），足以生成本任务要求的"基线"。
//
// 关键设计——**固定 operationId**（卡文§1 第1条硬性要求，确保基线可重复
// diff）：`@nestjs/swagger` 默认 `operationIdFactory` 用
// `${controllerKey}_${methodKey}`（如 `AnnouncementController_createAnnouncement`），
// 该值只取决于类名+方法名，与生成时刻/属性遍历顺序无关，天然稳定。本脚本
// 显式传入等价实现，不依赖库默认值未来变化。
//
// 为何真实连接 DB/Redis 而非 mock：`app.module.ts` 顶层求值
// `isPersistenceConfigured = Boolean(DATABASE_URL) && Boolean(REDIS_URL)`，
// 缺其一时 AppModule 回退为最小装配（仅 health/llm/im-gateway），生成的
// OpenAPI 会漏掉 announcement/task/contribution/equipment/knowledge/
// notification 等全部业务端点。docs/15 §5 已登记的门禁标准环境变量
// （DATABASE_URL/REDIS_URL/JWT_SECRET）在本机通过 docker（mediahub-postgres-1/
// mediahub-redis-1，凭据 mediahub:mediahub）常驻可用，与全量测试门禁复用
// 同一套基础设施，不新增外部依赖。
//
// 用法：
//   node scripts/generate-openapi.js write --output <path>
//   node scripts/generate-openapi.js check --output <path>
// `--output` 供测试/工具隔离生成文件；省略时仍使用既定 apps/api/openapi.json。
// 环境变量（沿用 docs/15 §5 门禁标准三件套）：
//   DATABASE_URL / REDIS_URL / JWT_SECRET
"use strict";

import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import type { OpenAPIObject } from "@nestjs/swagger";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { AppModule } from "../src/app.module";

const DEFAULT_OUTPUT_PATH = path.join(__dirname, "..", "openapi.json");
const USAGE = "用法: generate-openapi.js <write|check> [--output <path>]";

function parseCliArgs(args: string[]): { mode: "write" | "check"; outputPath: string } {
  const [mode, ...options] = args;
  if (mode !== "write" && mode !== "check") {
    throw new Error(`未知或缺失 mode: ${mode ?? "<missing>"}`);
  }

  if (options.length === 0) {
    return { mode, outputPath: DEFAULT_OUTPUT_PATH };
  }
  if (options.length !== 2 || options[0] !== "--output" || !options[1] || options[1].startsWith("--")) {
    throw new Error("仅允许一个 --output <path> 参数");
  }

  return { mode, outputPath: path.resolve(process.cwd(), options[1]) };
}

/**
 * 固定 operationId 工厂——`${ControllerName}_${methodName}`，与
 * `@nestjs/swagger` 默认策略等价但显式声明，避免依赖库默认值未来变化导致
 * 基线在未改动任何业务代码的情况下产生 diff。
 */
function operationIdFactory(controllerKey: string, methodKey: string): string {
  return `${controllerKey}_${methodKey}`;
}

async function generate(): Promise<OpenAPIObject> {
  const app = await NestFactory.create(AppModule, {
    logger: false,
  });

  try {
    // 与 `main.ts` 保持一致的全局前缀（生成的 path 必须反映真实可调用路径，
    // 否则基线与真实 API 表面不符——`health` 同 `main.ts` 排除，非业务契约）。
    app.setGlobalPrefix("api/v1", { exclude: ["health"] });

    const config = new DocumentBuilder()
      .setTitle("MediaHub API")
      .setDescription("CMC_ERP MediaHub 后端 OpenAPI 基线（K-1，docs/17 契约 K，从现有 controller/DTO 生成，非手写）")
      .setVersion("1.0.0")
      .addBearerAuth()
      .build();

    return SwaggerModule.createDocument(app, config, {
      operationIdFactory,
    });
  } finally {
    await app.close();
  }
}

function stableStringify(document: OpenAPIObject): string {
  // 键顺序决定 JSON 字节序列；`JSON.stringify` 对象键顺序遵循插入顺序，
  // `SwaggerModule.createDocument` 内部遍历 controller/method 顺序取决于
  // `AppModule` `imports` 数组声明顺序（固定不变，非运行时随机），故同一份
  // 源码重复生成时字节序本身已稳定。此处额外加 2 空格缩进+末尾换行，纯粹
  // 为 diff 可读性与 git 惯例（避免"无变化文件"因缺末尾换行显示为已修改）。
  return `${JSON.stringify(document, null, 2)}\n`;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let mode: "write" | "check";
  let outputPath: string;
  try {
    ({ mode, outputPath } = parseCliArgs(args));
  } catch (error) {
    console.error(`[generate-openapi] 参数错误：${error instanceof Error ? error.message : String(error)}`);
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  const document = await generate();
  const serialized = stableStringify(document);

  if (mode === "check") {
    // 重生成零 diff 检查（CI/gates 用，卡文§1 第3条）：与已提交
    // `openapi.json` 逐字节比较，任何 diff（含新增/删除端点、字段变化、
    // operationId 变化）都判定为契约漂移，exit 1 阻断。
    if (!existsSync(outputPath)) {
      console.error(`[generate-openapi] 基线文件不存在：${outputPath}`);
      process.exitCode = 1;
      return;
    }
    const existing = readFileSync(outputPath, "utf8");
    if (existing !== serialized) {
      console.error(
        "[generate-openapi] ❌ 重新生成的 OpenAPI 与已提交基线不一致（契约漂移）。" +
          "请本地运行 `node scripts/generate-openapi.js` 重新生成并提交 openapi.json。",
      );
      process.exitCode = 1;
      return;
    }
    console.log("[generate-openapi] ✅ 零 diff：当前 openapi.json 与源码生成结果一致。");
    return;
  }

  writeFileSync(outputPath, serialized, "utf8");
  console.log(`[generate-openapi] 已写入 ${outputPath}（${Object.keys(document.paths ?? {}).length} 个 path）`);

  // 重复 operationId 检测（卡文验收④）：同一 operationId 出现在多个
  // path+method 组合视为契约生成错误（消费方生成 TS client 时会互相覆盖），
  // 检测到即 exit 1（写入文件之后检测：保留 openapi.json 供人工排查，
  // 但仍以非零退出码阻断门禁）。
  const seen = new Map<string, string[]>();
  for (const [routePath, methods] of Object.entries(document.paths ?? {})) {
    for (const [httpMethod, operation] of Object.entries(methods as Record<string, { operationId?: string }>)) {
      const opId = operation?.operationId;
      if (!opId) continue;
      const key = `${httpMethod.toUpperCase()} ${routePath}`;
      const list = seen.get(opId) ?? [];
      list.push(key);
      seen.set(opId, list);
    }
  }
  const duplicates = [...seen.entries()].filter(([, locations]) => locations.length > 1);
  if (duplicates.length > 0) {
    console.error("[generate-openapi] ❌ 发现重复 operationId：");
    for (const [opId, locations] of duplicates) {
      console.error(`  - ${opId}: ${locations.join(", ")}`);
    }
    process.exitCode = 1;
    return;
  }
  console.log(`[generate-openapi] ✅ operationId 唯一性检查通过（共 ${seen.size} 个唯一 operationId）。`);
}

main().catch((err) => {
  console.error("[generate-openapi] 失败：", err);
  process.exitCode = 1;
});
