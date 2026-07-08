// `PATCH /equipment/:id` body — 《接口》§3.5 行5。`status` 变更经
// `../equipment-status.util.ts` 状态机守卫（非法迁移 → 409），其余字段为
// 直接覆盖式更新。
import { IsIn, IsOptional, IsString, IsUUID } from "class-validator";
import type { EquipmentStatus } from "../entities/equipment.entity";

const STATUSES: EquipmentStatus[] = [
  "available",
  "borrowed",
  "maintenance",
  "retired",
  "reserved",
];

export class UpdateEquipmentDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  location?: string;

  @IsOptional()
  @IsUUID()
  responsibleMemberId?: string;

  @IsOptional()
  @IsIn(STATUSES)
  status?: EquipmentStatus;
}
