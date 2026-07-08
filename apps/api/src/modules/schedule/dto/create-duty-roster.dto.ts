// `POST /schedule/duty-roster` body — 《接口》§3.9 行1：
// `{ periodStart, periodEnd, candidateMemberIds? }`（智能排班生成）。
import { IsArray, IsDateString, IsOptional, IsUUID } from "class-validator";

export class CreateDutyRosterDto {
  @IsDateString()
  periodStart!: string;

  @IsDateString()
  periodEnd!: string;

  @IsOptional()
  @IsArray()
  @IsUUID(undefined, { each: true })
  candidateMemberIds?: string[];
}
