// `Badge`（荣誉徽章）实体 — 《数据模型》§8.3（PRD §4.6"可视化……荣誉徽章"）。
import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn, UpdateDateColumn } from "typeorm";

@Entity("badges")
export class Badge {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Index("idx_badges_name", { unique: true })
  @Column({ type: "varchar", length: 100, unique: true })
  name!: string;

  /** ATTACH，选填——本仓库附件类字段落库约定（见 `timetable-submission.entity.ts` `rawImageAttachment` 先例）：`text[]` 存对象存储 key 数组，不建独立附件表。 */
  @Column({ type: "text", array: true, nullable: true })
  iconAttachment!: string[] | null;

  /** 人工登记的获取条件说明，选填。 */
  @Column({ type: "text", nullable: true })
  criteria!: string | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
