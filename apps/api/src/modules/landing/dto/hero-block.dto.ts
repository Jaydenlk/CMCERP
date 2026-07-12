// Hero 区块 DTO — 派工 prompt《固定区块》逐字字段与长度上限，禁增减字段。
import { IsOptional, IsString, IsUUID, MaxLength } from "class-validator";

export class HeroBlockDto {
  @IsString()
  @MaxLength(40)
  eyebrow!: string;

  @IsString()
  @MaxLength(60)
  title!: string;

  @IsString()
  @MaxLength(200)
  subtitle!: string;

  @IsString()
  @MaxLength(20)
  primaryCtaLabel!: string;

  @IsString()
  @MaxLength(2048)
  primaryCtaHref!: string;

  @IsOptional()
  @IsUUID()
  heroAssetId?: string | null;
}
