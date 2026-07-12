// `POST /badges` body — 《接口》§3.6：`Badge` 字段（《数据模型》§8.3）。
import { IsArray, IsOptional, IsString } from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export class CreateBadgeDto {
  @ApiProperty({ type: String })
  @IsString()
  name!: string;

  @ApiPropertyOptional({ type: String, isArray: true })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  iconAttachment?: string[];

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  criteria?: string;
}
