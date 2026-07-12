// FeaturedWorksSection 区块 DTO — 派工 prompt《固定区块》逐字：数据源固定为
// published+publicVisible 作品，本 DTO 不接受任何作品副本字段。
import { IsBoolean, IsInt, IsString, Max, MaxLength, Min } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

export class FeaturedWorksSectionBlockDto {
  @ApiProperty({ type: Boolean })
  @IsBoolean()
  enabled!: boolean;

  @ApiProperty({ type: String, maxLength: 40 })
  @IsString()
  @MaxLength(40)
  heading!: string;

  @ApiProperty({ type: Number, minimum: 1, maximum: 12 })
  @IsInt()
  @Min(1)
  @Max(12)
  maxItems!: number;
}
