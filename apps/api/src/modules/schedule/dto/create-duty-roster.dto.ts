// `POST /schedule/duty-roster` body — 《接口》§3.9 行1：
// `{ periodStart, periodEnd, candidateMemberIds? }`（智能排班生成）。
import { IsArray, IsDateString, IsOptional, IsUUID } from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export class CreateDutyRosterDto {
  @ApiProperty({ type: String })
  @IsDateString()
  periodStart!: string;

  @ApiProperty({ type: String })
  @IsDateString()
  periodEnd!: string;

  @ApiPropertyOptional({ type: String, isArray: true })
  @IsOptional()
  @IsArray()
  @IsUUID(undefined, { each: true })
  candidateMemberIds?: string[];
}
