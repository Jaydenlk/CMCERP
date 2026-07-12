// Recruitment 区块 DTO — 派工 prompt《固定区块》逐字字段与长度上限，禁增减字段。
import { IsBoolean, IsDateString, IsOptional, IsString, MaxLength } from "class-validator";

export class RecruitmentBlockDto {
  @IsBoolean()
  enabled!: boolean;

  @IsString()
  @MaxLength(60)
  title!: string;

  @IsString()
  @MaxLength(500)
  body!: string;

  @IsString()
  @MaxLength(20)
  ctaLabel!: string;

  @IsString()
  @MaxLength(2048)
  ctaHref!: string;

  @IsOptional()
  @IsDateString()
  startsAt?: string | null;

  @IsOptional()
  @IsDateString()
  endsAt?: string | null;
}
