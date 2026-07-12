// AnnouncementSection 区块 DTO — 派工 prompt《固定区块》逐字：数据源固定为
// PUBLIC 公告，本 DTO 不接受任何公告文本字段（编辑者不能手填公告副本）。
import { IsBoolean, IsInt, IsString, Max, MaxLength, Min } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

export class AnnouncementSectionBlockDto {
  @ApiProperty({ type: Boolean })
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({ type: String, maxLength: 40 })
  @IsString()
  @MaxLength(40)
  heading!: string;

  @ApiProperty({ type: Number, minimum: 1, maximum: 6 })
  @IsInt()
  @Min(1)
  @Max(6)
  maxItems!: number;
}
