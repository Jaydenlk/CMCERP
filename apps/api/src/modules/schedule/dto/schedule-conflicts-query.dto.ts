// `GET /schedule/conflicts` query — 《接口》§3.9 行4：
// `memberId`/`startAt`/`endAt`。
import { IsDateString, IsUUID } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

export class ScheduleConflictsQueryDto {
  @ApiProperty({ type: String })
  @IsUUID()
  memberId!: string;

  @ApiProperty({ type: String })
  @IsDateString()
  startAt!: string;

  @ApiProperty({ type: String })
  @IsDateString()
  endAt!: string;
}
