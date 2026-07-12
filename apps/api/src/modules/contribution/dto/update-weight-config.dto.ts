// `PATCH /contribution/weight-config/:dimension` body — 《接口》§3.6：
// `{ weightValue, effectiveFrom }`，写入新记录而非覆盖历史（《数据模型》§8.2）。
import { IsDateString, IsNumber } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

export class UpdateWeightConfigDto {
  @ApiProperty({ type: Number })
  @IsNumber()
  weightValue!: number;

  @ApiProperty({ type: String })
  @IsDateString()
  effectiveFrom!: string;
}
