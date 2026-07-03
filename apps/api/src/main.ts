import "./load-env";
import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);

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
