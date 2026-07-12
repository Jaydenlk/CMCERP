// `PATCH /org/timetable/submissions/:id/flag-incorrect` body — 《接口》§3.1.1 行3。
import { IsOptional, IsString } from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

export class FlagTimetableIncorrectDto {
  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  correctionNote?: string;
}
