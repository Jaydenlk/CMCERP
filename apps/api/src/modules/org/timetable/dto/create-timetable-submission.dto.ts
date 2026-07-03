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

export class CreateTimetableSubmissionDto {
  /** 课表归属人（可不同于调用者本人——部长/项目组长代填场景） */
  @IsUUID()
  memberId!: string;

  @IsIn(SUBMIT_CHANNELS)
  submitChannel!: TimetableSubmitChannel;

  /** `submitChannel='bot_ocr'` 时必填，跨字段规则由服务层校验 */
  @IsOptional()
  @IsArray()
  rawImageAttachment?: string[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TimetableSlotInputDto)
  slots?: TimetableSlotInputDto[];
}
