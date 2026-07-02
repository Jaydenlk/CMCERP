import { Module } from "@nestjs/common";
import { LlmService } from "./llm.service";
import { GlmProvider } from "./providers/glm.provider";
import { MockProvider } from "./providers/mock.provider";
import { ReplayProvider } from "./providers/replay.provider";

/**
 * `llm/` 模块（GLM5.1 接入层，见《架构》§3.3）。
 * 导出 `LlmService` 作为对外唯一入口；同时导出 `MockProvider` 供
 * T29-T32 各工具任务注入后调用 `registerRule()` 注册各自的固定规则，
 * 不在本模块内写死任何具体业务 mock 规则。
 */
@Module({
  providers: [MockProvider, ReplayProvider, GlmProvider, LlmService],
  exports: [LlmService, MockProvider],
})
export class LlmModule {}
