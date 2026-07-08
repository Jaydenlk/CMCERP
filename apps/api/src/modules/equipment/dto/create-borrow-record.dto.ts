// `POST /equipment/borrow-records` body — 《接口》§3.5 行6。
// 高价值设备缺 `conditionPhotoAttachment`/`signatureAttachment` → 服务层
// `VALIDATION_FAILED`（业务层校验，取决于 `equipment.category.tier`，非
// DTO 层静态必填，见《数据模型》§7.3 字段表"约束"列）。
import { IsArray, IsDateString, IsOptional, IsUUID } from "class-validator";

export class CreateBorrowRecordDto {
  @IsUUID()
  equipmentId!: string;

  @IsDateString()
  requestedStartAt!: string;

  @IsDateString()
  requestedEndAt!: string;

  @IsOptional()
  @IsUUID()
  relatedTaskId?: string;

  @IsOptional()
  @IsArray()
  conditionPhotoAttachment?: string[];

  @IsOptional()
  @IsArray()
  signatureAttachment?: string[];
}
