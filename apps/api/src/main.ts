import "./load-env";
import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { assertAuthMode } from "./config/auth-mode";
import { resolveCorsOrigins } from "./config/cors-origins";

async function bootstrap(): Promise<void> {
  // AUTH_MODE 启动期断言（docs/11 §4.3 红线）— 必须最前置，早于 NestFactory：
  // NODE_ENV=production 且 AUTH_MODE=mock（假登录）→ 抛错拒启，防止把 mock
  // 假登录误发布到公测/生产环境；AUTH_MODE 拼写错误亦在此兜底抛错。
  assertAuthMode();

  // `rawBody: true`（Resend webhook 签名校验修复新增）：Express body parser
  // 默认只把请求体解析成 JS 对象、丢弃原始字节；`POST /webhooks/resend/events`
  // 的 Svix HMAC 校验必须对**原始请求体字节**做 HMAC，而非重新
  // `JSON.stringify()` 解析后对象（键序/空格/转义差异会导致签名不匹配）。
  // 该选项底层走 Express body-parser 的 `verify` 回调把原始 Buffer 挂到
  // `req.rawBody`，不改变任何路由既有的"解析后 body"行为——全仓其余 100+
  // 路由的 `@Body()` 用法不受影响（NestJS 官方支持的标准做法，非本仓臆造）。
  const app = await NestFactory.create(AppModule, { rawBody: true });

  // 只有显式配置可信代理时才让 Express 解析转发来源；默认使用直接 socket
  // 地址，避免匿名公开端点被伪造 X-Forwarded-For 绕过限流。
  app.getHttpAdapter().getInstance().set(
    "trust proxy",
    process.env.PUBLIC_TRUSTED_PROXY === "true",
  );

  // CORS（docs/11 §5 mobile-portal 推荐策略"页面组件直调真实 apps/api"的前提
  // 条件——浏览器跨源请求不经反向代理/服务端转发时必须后端显式放行，此前
  // apps/api 从未配置过 CORS，本轮试点联调（真实浏览器 fetch 打 3105 端口）
  // 实测复现 `OPTIONS /api/v1/tasks` 404（无 CORS 中间件时 Nest 对预检请求
  // 直接 404，而非返回带 Access-Control-* 头的 204），是接线工程必须补的
  // 基础设施一环，非某个业务模块的缺陷。admin-console 的 route.ts 薄代理
  // 场景（服务端到服务端转发）不经过浏览器 CORS 检查，不受影响。
  app.enableCors({
    origin: resolveCorsOrigins(),
    credentials: true,
  });

  // 全局路径前缀 —《接口设计》§1.1"全局前缀 `/api/v1` 由 NestJS
  // `setGlobalPrefix` 统一加，业务模块代码不感知前缀"（本任务侦察阶段发现
  // 此前从未真正接线，属应用从未真实启动过所致的装配缺陷，随 TASM 任务
  // 一并补齐，见交付报告"暴露并修复的装配缺陷清单"）。
  // `health` 端点排除在外：`health/health.controller.ts` 头部注释明确其为
  // "运维/监控用存活探针"，不属于《接口设计》登记的业务 API 契约，且
  // docker-compose/反向代理等基础设施探活约定不应跟随业务 API 版本前缀迁移。
  app.setGlobalPrefix("api/v1", { exclude: ["health"] });

  // 优雅退出（`SIGINT`/`SIGTERM`，即 Ctrl-C）— 使 NestJS 在收到终止信号时
  // 依次调用各模块的 `onModuleDestroy`/`beforeApplicationShutdown` 钩子
  // （关闭 TypeORM 连接池等），而非被系统直接杀死进程。默认不开启，本任务
  // 真实启动验证要求"Ctrl-C 优雅退出"，随 TASM 任务一并接线。
  app.enableShutdownHooks();

  const port = process.env.PORT ? Number(process.env.PORT) : 3000;
  await app.listen(port);
}

void bootstrap();
