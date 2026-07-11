// `POST /announcements` body — docs/17 §4 ANN-1《接口契约》行1："201 DRAFT rev1"。
// 服务端管理字段（`id`/`status`/`currentRevisionNumber`/`version`）不出现在
// 本 DTO，由服务层写死初值，防止客户端伪造初始状态（同
// `equipment/dto/create-equipment.dto.ts` 头部注释同一防越权思路）。
import {
  ArrayUnique,
  IsArray,
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from "class-validator";
import type { AnnouncementAudienceKind } from "../entities/announcement-revision.entity";
import { ANNOUNCEMENT_TITLE_MAX_LENGTH, ANNOUNCEMENT_BODY_MAX_LENGTH } from "../announcement-content.util";

const AUDIENCE_KINDS: AnnouncementAudienceKind[] = [
  "PUBLIC",
  "ALL_MEMBERS",
  "DEPARTMENTS",
  "ROLES",
];

export class CreateAnnouncementDto {
  @IsString()
  @MaxLength(ANNOUNCEMENT_TITLE_MAX_LENGTH)
  title!: string;

  @IsString()
  @MaxLength(ANNOUNCEMENT_BODY_MAX_LENGTH)
  bodyMarkdown!: string;

  @IsIn(AUDIENCE_KINDS)
  audienceKind!: AnnouncementAudienceKind;

  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @IsString({ each: true })
  audienceValues?: string[];

  @IsOptional()
  @IsDateString()
  eventStartAt?: string;

  @IsOptional()
  @IsDateString()
  eventEndAt?: string;
}
