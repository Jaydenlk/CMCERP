import { Controller, Get, HttpCode, HttpStatus } from "@nestjs/common";
import { VisibilityScope } from "../modules/privacy/decorators/visibility-scope.decorator";

interface HealthCheckResult {
  status: "ok";
}

@Controller("health")
export class HealthController {
  // `@VisibilityScope('PUBLIC')`（T04 补充）：本端点是运维/监控用存活探针，
  // 无业务数据、无需登录，属于 `privacy/` 启动期扫描器（
  // `VisibilityScopeScannerService`）STOP 点明确豁免的 `PUBLIC` 场景——本
  // Controller 已注册进 `apps/api/src/app.module.ts`（真实应用的一部分），
  // 一旦未来把 `PrivacyModule` 接入 `AppModule`（使扫描器真正生效），本端点
  // 若缺失标注会立即阻断应用启动；此处提前补齐，避免给后续集成任务埋雷。
  @Get()
  @HttpCode(HttpStatus.OK)
  @VisibilityScope("PUBLIC")
  check(): HealthCheckResult {
    return { status: "ok" };
  }
}
