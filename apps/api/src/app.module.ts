import { Module } from "@nestjs/common";
import { HealthController } from "./health/health.controller";
import { LlmModule } from "./modules/llm/llm.module";

@Module({
  imports: [LlmModule],
  controllers: [HealthController],
})
export class AppModule {}
