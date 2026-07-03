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

const PRIORITIES: TaskPriority[] = ["urgent", "high", "medium", "low"];
const SOURCE_CHANNELS: TaskSourceChannel[] = [
  "wechat_forward",
  "staff_self_created",
  "bot_dialogue",
  "web_manual",
  "feishu_form",
];

export class CreateTaskDto {
  @IsString()
  title!: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsUUID()
  taskTypeId!: string;

  @IsOptional()
  @IsUUID()
  projectId?: string;

  @IsDateString()
  shootStartAt!: string;

  @IsString()
  shootLocation!: string;

  @IsString()
  deliverableType!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  deliverableCount?: number;

  @IsOptional()
  @IsString()
  deliverableFormat?: string;

  @IsDateString()
  deliverableDeadline!: string;

  @IsOptional()
  @IsString()
  deliverableUsage?: string;

  @IsIn(PRIORITIES)
  priority!: TaskPriority;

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

  /** `taskType.requiresOriginalVideoUrl=true`（内置 `creative_video`）时必填，服务层校验 */
  @IsOptional()
  @IsUrl({ require_tld: false })
  originalVideoUrl?: string;

  @IsOptional()
  @IsUrl({ require_tld: false })
  cloudDriveLink?: string;

  @IsIn(SOURCE_CHANNELS)
  sourceChannel!: TaskSourceChannel;
}
