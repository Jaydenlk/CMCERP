// `PATCH /announcements/:id` body — docs/17 §4 ANN-1《接口契约》行4："expectedVersion
// 必带→新 revision"。字段与 `CreateAnnouncementDto` 同形（新 revision 需要
// title/bodyMarkdown/audienceKind 完整覆盖，不支持"只改一个字段"的部分
// PATCH 语义——卡文《固定领域模型》"AnnouncementRevision 不可变"意味着每次
// PATCH 都是整版本重建，不是字段级增量合并）。
import {
  ArrayUnique,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from "class-validator";
import type { AnnouncementAudienceKind } from "../entities/announcement-revision.entity";
import { ANNOUNCEMENT_TITLE_MAX_LENGTH, ANNOUNCEMENT_BODY_MAX_LENGTH } from "../announcement-content.util";

const AUDIENCE_KINDS: AnnouncementAudienceKind[] = [
  "PUBLIC",
  "ALL_MEMBERS",
  "DEPARTMENTS",
  "ROLES",
];

export class UpdateAnnouncementDto {
  @IsInt()
  @Min(1)
  expectedVersion!: number;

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
