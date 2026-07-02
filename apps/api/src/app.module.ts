import { Module } from "@nestjs/common";
import { HealthController } from "./health/health.controller";
import { ImGatewayModule } from "./modules/im-gateway/im-gateway.module";
import { LlmModule } from "./modules/llm/llm.module";

@Module({
  imports: [LlmModule, ImGatewayModule],
  controllers: [HealthController],
})
export class AppModule {}
