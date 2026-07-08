// `POST /equipment` body — 《接口》§3.5 行4：`Equipment` 字段。
// 服务端管理字段（`id`/`assetNo`/`status`）不出现在本 DTO——`assetNo` 由
// 服务层生成（`equipment.service.ts` `generateAssetNo()`），`status` 默认
// `available`，不接受客户端直接指定，防止越权伪造非法初始状态。
import { IsOptional, IsString, IsUUID } from "class-validator";

export class CreateEquipmentDto {
  @IsUUID()
  categoryId!: string;

  @IsString()
  name!: string;

  @IsOptional()
  @IsString()
  location?: string;

  @IsOptional()
  @IsUUID()
  responsibleMemberId?: string;
}
