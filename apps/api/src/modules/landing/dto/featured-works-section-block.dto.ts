// FeaturedWorksSection 区块 DTO — 派工 prompt《固定区块》逐字：数据源固定为
// published+publicVisible 作品，本 DTO 不接受任何作品副本字段。
import { IsBoolean, IsInt, IsString, Max, MaxLength, Min } from "class-validator";

export class FeaturedWorksSectionBlockDto {
  @IsBoolean()
  enabled!: boolean;

  @IsString()
  @MaxLength(40)
  heading!: string;

  @IsInt()
  @Min(1)
  @Max(12)
  maxItems!: number;
}
