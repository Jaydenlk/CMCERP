// `POST /org/timetable/submissions` body — 《接口》§3.1.1 行1，字段对齐
// 《数据模型》§3.2 `TimetableSubmission`。
import { Type } from "class-transformer";
import {
  IsArray,
  IsIn,
  IsOptional,
  IsUUID,
  ValidateNested,
} from "class-validator";
import { SUBMIT_CHANNELS } from "./timetable-enums.const";
import type { TimetableSubmitChannel } from "./timetable-enums.const";
import { TimetableSlotInputDto } from "./timetable-slot-input.dto";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export class CreateTimetableSubmissionDto {
  /** 课表归属人（可不同于调用者本人——部长/项目组长代填场景） */
  @ApiProperty({ type: String })
  @IsUUID()
  memberId!: string;

  @ApiProperty({ enum: SUBMIT_CHANNELS })
  @IsIn(SUBMIT_CHANNELS)
  submitChannel!: TimetableSubmitChannel;

  /** `submitChannel='bot_ocr'` 时必填，跨字段规则由服务层校验 */
  @ApiPropertyOptional({ type: String, isArray: true })
  @IsOptional()
  @IsArray()
  rawImageAttachment?: string[];

  @ApiPropertyOptional({ type: String, isArray: true })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TimetableSlotInputDto)
  slots?: TimetableSlotInputDto[];
}
