// `POST /equipment/categories` body — G8（docs/14 §4 缺口台账）补齐端点，
// 《接口》§3.5 原表格未登记本端点（详见 `update-equipment-category.dto.ts`
// 头部注释"KISS 原则不擅自新增"的既有决定）；本 DTO 与新增端点由
// docs/17 任务卡 C-3 明确指派补齐，最小实现：`name` 非空唯一（唯一性在
// 服务层查库校验，DTO 层只做非空/类型），`tier` 复用既有枚举。
import { IsIn, IsNotEmpty, IsString, MaxLength } from "class-validator";
import type { EquipmentCategoryTier } from "../entities/equipment-category.entity";
import { ApiProperty } from "@nestjs/swagger";

const TIERS: EquipmentCategoryTier[] = ["high_value", "low_value"];

export class CreateEquipmentCategoryDto {
  // 实体列定义 `@Column({ type: "varchar", length: 100, unique: true })`，
  // `MaxLength` 与之对齐，防止服务层 save() 前未做长度校验直接触发 DB 层报错。
  @ApiProperty({ type: String })
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name!: string;

  @ApiProperty({ enum: ["high_value", "low_value"] })
  @IsIn(TIERS)
  tier!: EquipmentCategoryTier;
}
