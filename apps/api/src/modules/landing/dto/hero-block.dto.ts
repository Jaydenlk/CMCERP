// Hero 区块 DTO — 派工 prompt《固定区块》逐字字段与长度上限，禁增减字段。
import { IsOptional, IsString, IsUUID, MaxLength } from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export class HeroBlockDto {
  @ApiProperty({ type: String, maxLength: 40 })
  @IsString()
  @MaxLength(40)
  eyebrow!: string;

  @ApiProperty({ type: String, maxLength: 60 })
  @IsString()
  @MaxLength(60)
  title!: string;

  @ApiProperty({ type: String, maxLength: 200 })
  @IsString()
  @MaxLength(200)
  subtitle!: string;

  @ApiProperty({ type: String, maxLength: 20 })
  @IsString()
  @MaxLength(20)
  primaryCtaLabel!: string;

  @ApiProperty({ type: String, maxLength: 2048 })
  @IsString()
  @MaxLength(2048)
  primaryCtaHref!: string;

  @ApiPropertyOptional({ type: String, format: "uuid", nullable: true })
  @IsOptional()
  @IsUUID()
  heroAssetId?: string | null;
}
