// `POST /equipment/borrow-records` body — 《接口》§3.5 行6。
// 高价值设备缺 `conditionPhotoAttachment`/`signatureAttachment` → 服务层
// `VALIDATION_FAILED`（业务层校验，取决于 `equipment.category.tier`，非
// DTO 层静态必填，见《数据模型》§7.3 字段表"约束"列）。
import { IsArray, IsDateString, IsOptional, IsUUID } from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export class CreateBorrowRecordDto {
  @ApiProperty({ type: String })
  @IsUUID()
  equipmentId!: string;

  @ApiProperty({ type: String })
  @IsDateString()
  requestedStartAt!: string;

  @ApiProperty({ type: String })
  @IsDateString()
  requestedEndAt!: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsUUID()
  relatedTaskId?: string;

  @ApiPropertyOptional({ type: String, isArray: true })
  @IsOptional()
  @IsArray()
  conditionPhotoAttachment?: string[];

  @ApiPropertyOptional({ type: String, isArray: true })
  @IsOptional()
  @IsArray()
  signatureAttachment?: string[];
}
