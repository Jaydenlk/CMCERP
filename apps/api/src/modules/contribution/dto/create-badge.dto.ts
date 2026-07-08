// `POST /badges` body — 《接口》§3.6：`Badge` 字段（《数据模型》§8.3）。
import { IsArray, IsOptional, IsString } from "class-validator";

export class CreateBadgeDto {
  @IsString()
  name!: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  iconAttachment?: string[];

  @IsOptional()
  @IsString()
  criteria?: string;
}
