// `GET /dashboard/overview` query — 《接口》§3.8 行1"query：时间维度（周/月/学期）"。
import { IsIn, IsOptional } from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

export type DashboardTimeRange = "week" | "month" | "semester";

const TIME_RANGES: DashboardTimeRange[] = ["week", "month", "semester"];

export class OverviewQueryDto {
  @ApiPropertyOptional({ enum: ["week", "month", "semester"] })
  @IsOptional()
  @IsIn(TIME_RANGES)
  range?: DashboardTimeRange;
}
