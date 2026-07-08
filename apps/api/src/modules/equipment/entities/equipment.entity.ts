// `Equipment`（设备台账）— 《数据模型》§7.2（PRD §4.5）。
//
// trap-6 红线（《任务卡》T18 禁止触碰清单）：`Equipment.status`
// （可用/借出/维修/报废/预留）与 `BorrowRecord.status`（待审批/已批/已领/
// 已还/逾期/驳回）是两条独立状态机分属两个实体，本实体的状态机守卫（见
// `../equipment-status.util.ts`）只处理 §7.2.1 五个取值间的迁移，禁止把
// 借还流程状态误写进本字段；`borrowed`/`available` 两值由
// `equipment.service.ts` 在借用领用/归还确认时联动写入（不经本实体自身的
// 状态机守卫，因为这两次迁移由 `BorrowRecord` 生命周期驱动，非
// `PATCH /equipment/:id` 用户直接发起的迁移，二者判据分开处理）。
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";
import { EquipmentCategory } from "./equipment-category.entity";
import { Member } from "../../org/entities/member.entity";

/** 状态机见 §7.2.1：`available⇄reserved`（任务联动预留）--借出--> `borrowed` --归还--> `available`；`available--转维修-->maintenance--完成-->available`；`available/maintenance--报废-->retired`（终态）。 */
export type EquipmentStatus =
  | "available"
  | "borrowed"
  | "maintenance"
  | "retired"
  | "reserved";

@Entity("equipment")
@Index("idx_equipment_category_status", ["categoryId", "status"])
export class Equipment {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  /** 服务端生成，唯一（编号）。生成规则见 `../equipment.service.ts` `generateAssetNo()`。 */
  @Column({ type: "varchar", length: 50, unique: true })
  assetNo!: string;

  @Column({ type: "uuid" })
  categoryId!: string;

  @ManyToOne(() => EquipmentCategory, { onDelete: "RESTRICT" })
  @JoinColumn({ name: "categoryId" })
  category!: EquipmentCategory;

  @Column({ type: "varchar", length: 200 })
  name!: string;

  @Column({
    type: "enum",
    enum: ["available", "borrowed", "maintenance", "retired", "reserved"],
    enumName: "equipment_status_enum",
    default: "available",
  })
  status!: EquipmentStatus;

  @Column({ type: "varchar", length: 200, nullable: true })
  location!: string | null;

  @Column({ type: "uuid", nullable: true })
  responsibleMemberId!: string | null;

  /** 责任人，选填。`Member` 依业务规则永不硬删除（§2.1.1 状态机），与 `ApprovalRecord.approverMemberId` 同一处理手法——`SET NULL` 而非 `RESTRICT`：责任人字段本身选填，人员离队/变更不应阻止该操作。 */
  @ManyToOne(() => Member, { onDelete: "SET NULL", nullable: true })
  @JoinColumn({ name: "responsibleMemberId" })
  responsibleMember!: Member | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
