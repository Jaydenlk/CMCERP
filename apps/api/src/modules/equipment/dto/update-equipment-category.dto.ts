// `PATCH /equipment/categories/:id` body — 《接口》§3.5 行2：`{ tier }`。
// 《接口》§3.5 表格未登记建类目端点（无 `POST /equipment/categories`），本
// 模块不擅自新增文档未登记的端点（KISS/最简代码原则），类目数据由迁移/
// 种子数据预置或未来任务按需补充。
import { IsIn } from "class-validator";
import type { EquipmentCategoryTier } from "../entities/equipment-category.entity";
import { ApiProperty } from "@nestjs/swagger";

const TIERS: EquipmentCategoryTier[] = ["high_value", "low_value"];

export class UpdateEquipmentCategoryDto {
  @ApiProperty({ enum: ["high_value", "low_value"] })
  @IsIn(TIERS)
  tier!: EquipmentCategoryTier;
}
