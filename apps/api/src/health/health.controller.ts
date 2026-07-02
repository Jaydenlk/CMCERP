import { Controller, Get, HttpCode, HttpStatus } from "@nestjs/common";

interface HealthCheckResult {
  status: "ok";
}

@Controller("health")
export class HealthController {
  @Get()
  @HttpCode(HttpStatus.OK)
  check(): HealthCheckResult {
    return { status: "ok" };
  }
}
