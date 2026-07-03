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

const PRIORITIES: TaskPriority[] = ["urgent", "high", "medium", "low"];

export class UpdateTaskDto {
  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsDateString()
  shootStartAt?: string;

  @IsOptional()
  @IsString()
  shootLocation?: string;

  @IsOptional()
  @IsString()
  deliverableType?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  deliverableCount?: number;

  @IsOptional()
  @IsString()
  deliverableFormat?: string;

  @IsOptional()
  @IsDateString()
  deliverableDeadline?: string;

  @IsOptional()
  @IsString()
  deliverableUsage?: string;

  @IsOptional()
  @IsIn(PRIORITIES)
  priority?: TaskPriority;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  requiredHeadcount?: number;

  @IsOptional()
  @IsArray()
  requiredSkillTags?: TaskRequiredSkillTag[];

  @IsOptional()
  @IsArray()
  requiredEquipmentIds?: string[];

  @IsOptional()
  @IsString()
  requesterContact?: string;

  @IsOptional()
  @IsUrl({ require_tld: false })
  originalVideoUrl?: string;

  @IsOptional()
  @IsUrl({ require_tld: false })
  cloudDriveLink?: string;
}
