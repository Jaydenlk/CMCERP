// `GET /knowledge/daily-digests` query — 《接口》§3.7 行7：`{ date }`。
// 路由与查询逻辑本任务负责，定时生成职责归 T45（《06》T24 step3）。
import { IsDateString } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

export class ListDailyDigestsQueryDto {
  @ApiProperty({ type: String })
  @IsDateString()
  date!: string;
}
