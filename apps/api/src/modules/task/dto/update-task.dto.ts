// `PATCH /tasks/:id` body — 《接口》§3.2 行4。
// 仅 `status='pending_dispatch'` 时允许编辑，服务层校验（`task.service.ts`
// `updateTask()`），本 DTO 只声明"核心字段"白名单，均可选（PATCH 语义）。
import { Type } from "class-transformer";
import {
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Min,
} from "class-validator";
import type { TaskPriority, TaskRequiredSkillTag } from "../entities/task.entity";
import { ApiPropertyOptional } from "@nestjs/swagger";

const PRIORITIES: TaskPriority[] = ["urgent", "high", "medium", "low"];

export class UpdateTaskDto {
  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  title?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsDateString()
  shootStartAt?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  shootLocation?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  deliverableType?: string;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  deliverableCount?: number;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  deliverableFormat?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsDateString()
  deliverableDeadline?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  deliverableUsage?: string;

  @ApiPropertyOptional({ enum: ["urgent", "high", "medium", "low"] })
  @IsOptional()
  @IsIn(PRIORITIES)
  priority?: TaskPriority;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  requiredHeadcount?: number;

  @ApiPropertyOptional({ type: String, isArray: true })
  @IsOptional()
  @IsArray()
  requiredSkillTags?: TaskRequiredSkillTag[];

  @ApiPropertyOptional({ type: String, isArray: true })
  @IsOptional()
  @IsArray()
  requiredEquipmentIds?: string[];

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  requesterContact?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsUrl({ require_tld: false })
  originalVideoUrl?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsUrl({ require_tld: false })
  cloudDriveLink?: string;
}
