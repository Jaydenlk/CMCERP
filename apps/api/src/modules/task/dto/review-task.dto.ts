// `POST /tasks/:id/review` body — 《接口》§3.2 行10。
//
// 关键决定（交付报告详述）：`decision='rejected'` 是《接口》文档字面列出的
// 取值，但《数据模型》§13.1.1 `ApprovalRecord.decision` 状态机明确"rejected"
// 仅适用于 `subjectType='task_self_creation'`（立项审批），交付审核
// （`task_delivery_review`/`creative_video_dual_review`）的非通过结果只有
// `rework_required` 一种（无"直接驳回"）。本 DTO 类型仍保留 `rejected` 字面值
// （不缩窄文档已写的类型），但服务层 `reviewTask()` 对交付审核场景收到
// `rejected` 时返回 `VALIDATION_FAILED`，不会尝试迁移一个状态机未定义的弧。
import { IsBoolean, IsIn, IsOptional, IsString } from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

const DECISIONS = ["approved", "rejected", "rework_required"] as const;
export type ReviewDecision = (typeof DECISIONS)[number];

export class ReviewTaskDto {
  @ApiProperty({ enum: DECISIONS })
  @IsIn(DECISIONS)
  decision!: ReviewDecision;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  comment?: string;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  extendDeadline?: boolean;
}
