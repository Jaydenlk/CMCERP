// `POST /tasks` body — 《接口》§3.2 行1，字段对齐《数据模型》§4.2 `Task`。
// 服务端管理字段（`id`/`taskNo`/`status`/`progressStage`/`reworkCount`/
// `currentReworkSourceApprovalId`/`deadlineExtendedOnRework`/
// `requiresApprovalToPublish`/`retentionArchivedAt`/`createdByMemberId`）不出现
// 在本 DTO——`createdByMemberId` 取自 JWT（`req.user.memberId`），其余由服务层
// 按状态机/业务规则计算，不接受客户端直接指定，防止越权伪造。
import { Type } from "class-transformer";
import {
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  IsUrl,
  Min,
} from "class-validator";
import type {
  TaskPriority,
  TaskRequiredSkillTag,
  TaskSourceChannel,
} from "../entities/task.entity";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

const PRIORITIES: TaskPriority[] = ["urgent", "high", "medium", "low"];
const SOURCE_CHANNELS: TaskSourceChannel[] = [
  "wechat_forward",
  "staff_self_created",
  "bot_dialogue",
  "web_manual",
  "feishu_form",
];

export class CreateTaskDto {
  @ApiProperty({ type: String })
  @IsString()
  title!: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiProperty({ type: String })
  @IsUUID()
  taskTypeId!: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsUUID()
  projectId?: string;

  @ApiProperty({ type: String })
  @IsDateString()
  shootStartAt!: string;

  @ApiProperty({ type: String })
  @IsString()
  shootLocation!: string;

  @ApiProperty({ type: String })
  @IsString()
  deliverableType!: string;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  deliverableCount?: number;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  deliverableFormat?: string;

  @ApiProperty({ type: String })
  @IsDateString()
  deliverableDeadline!: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  deliverableUsage?: string;

  @ApiProperty({ enum: ["urgent", "high", "medium", "low"] })
  @IsIn(PRIORITIES)
  priority!: TaskPriority;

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

  /** `taskType.requiresOriginalVideoUrl=true`（内置 `creative_video`）时必填，服务层校验 */
  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsUrl({ require_tld: false })
  originalVideoUrl?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsUrl({ require_tld: false })
  cloudDriveLink?: string;

  @ApiProperty({ enum: ["wechat_forward", "staff_self_created", "bot_dialogue", "web_manual", "feishu_form"] })
  @IsIn(SOURCE_CHANNELS)
  sourceChannel!: TaskSourceChannel;
}
