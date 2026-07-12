// `POST /equipment/borrow-records/:id/pickup` body — 《接口》§3.5 行9。
// 高价值设备未提供影像/签字 → 服务层 `VALIDATION_FAILED`（同创建端点，
// 若创建阶段已提供可不重复提交，见 `equipment.service.ts` `pickupBorrowRecord()`）。
import { IsArray, IsOptional } from "class-validator";
import { ApiPropertyOptional } from "@nestjs/swagger";

export class PickupBorrowRecordDto {
  @ApiPropertyOptional({ type: String, isArray: true })
  @IsOptional()
  @IsArray()
  conditionPhotoAttachment?: string[];

  @ApiPropertyOptional({ type: String, isArray: true })
  @IsOptional()
  @IsArray()
  signatureAttachment?: string[];
}
