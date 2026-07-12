// `GET /dashboard/export` query — 《接口》§3.8 行4"query：格式(csv/xlsx)、范围"。
import { IsIn, IsOptional } from "class-validator";
import type { DashboardTimeRange } from "./overview-query.dto";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export type DashboardExportFormat = "csv" | "xlsx";

const FORMATS: DashboardExportFormat[] = ["csv", "xlsx"];
const RANGES: DashboardTimeRange[] = ["week", "month", "semester"];

export class ExportQueryDto {
  @ApiProperty({ enum: ["csv", "xlsx"] })
  @IsIn(FORMATS)
  format!: DashboardExportFormat;

  @ApiPropertyOptional({ enum: ["week", "month", "semester"] })
  @IsOptional()
  @IsIn(RANGES)
  range?: DashboardTimeRange;
}
