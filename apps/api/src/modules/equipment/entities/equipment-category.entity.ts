// `EquipmentCategory`（设备类别与分级配置）— 《数据模型》§7.1（PRD §4.5）。
//
// `tier` 决定 `BorrowRecord` 必填字段集（高价值需影像/签字+审批，低价值一键
// 借还免审批，见 `../borrow-record.service` 与《接口》§3.5 判据），本实体
// 自身只承载分级配置，不感知借还流程（trap-6：借还流程状态属于
// `BorrowRecord.status`，与本实体/`Equipment.status` 两条状态机分开）。
import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 由部长/器材管理员配置，决定 `BorrowRecord` 必填字段集（《数据模型》§7.1）。 */
export type EquipmentCategoryTier = "high_value" | "low_value";

@Entity("equipment_categories")
export class EquipmentCategory {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  /** 必填，唯一（机身/镜头/稳定器云台/三脚架/灯光/麦克风录音/无人机/监视器/存储卡硬盘/电池/配件）。 */
  @Column({ type: "varchar", length: 100, unique: true })
  name!: string;

  @Column({
    type: "enum",
    enum: ["high_value", "low_value"],
    enumName: "equipment_category_tier_enum",
  })
  tier!: EquipmentCategoryTier;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
