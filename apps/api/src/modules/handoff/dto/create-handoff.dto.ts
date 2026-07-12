// `POST /tasks/:id/handoff` body — 《接口》§3.3 行1：
// `{ toMemberId, progressSummary?, materialLocationUrl, completedSummary?,
// remainingSummary?, notesAndPitfalls? }`。
//
// 关键决定（交付报告"关键决定"一节详述）：《接口》原文"未填字段由 Bot 依据
// 对话上下文/任务当前记录自动补全"——本任务未落地 Bot 编排层（T28/T30），
// 本 DTO 按接口文档字面把 `progressSummary`/`completedSummary`/
// `remainingSummary` 声明为可选（为未来 Bot 调用同一服务方法时可预先补全后
// 传入留出接口空间），但 `../handoff.service.ts` `createHandoff()` 在服务层
// 对三者做非空校验，缺失时返回 `VALIDATION_FAILED`（说人话文案），不做任何
// 未经真实上下文支撑的"自动生成"猜测填充（开发原则第5条"文档置信度原则"）。
import { IsOptional, IsString, IsUUID, IsUrl } from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export class CreateHandoffDto {
  @ApiProperty({ type: String })
  @IsUUID()
  toMemberId!: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  progressSummary?: string;

  @ApiProperty({ type: String })
  @IsUrl({ require_tld: false })
  materialLocationUrl!: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  completedSummary?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  remainingSummary?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  notesAndPitfalls?: string;
}
