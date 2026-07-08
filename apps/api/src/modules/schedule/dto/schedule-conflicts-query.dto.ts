// `GET /schedule/conflicts` query — 《接口》§3.9 行4：
// `memberId`/`startAt`/`endAt`。
import { IsDateString, IsUUID } from "class-validator";

export class ScheduleConflictsQueryDto {
  @IsUUID()
  memberId!: string;

  @IsDateString()
  startAt!: string;

  @IsDateString()
  endAt!: string;
}
