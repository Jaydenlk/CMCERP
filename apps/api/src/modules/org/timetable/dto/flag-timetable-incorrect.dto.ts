// `PATCH /org/timetable/submissions/:id/flag-incorrect` body — 《接口》§3.1.1 行3。
import { IsOptional, IsString } from "class-validator";

export class FlagTimetableIncorrectDto {
  @IsOptional()
  @IsString()
  correctionNote?: string;
}
