// `ContributionWeightConfig`（贡献度权重配置，后台可配）实体 — 《数据模型》
// §8.2（PRD §4.6/§10 开放问题3"先用默认值上线再调"）。
//
// 红线（《任务卡》T20"禁止触碰清单"第3条）："权重变更需有对应回归测试快照，
// 缺失判定该模块未完成"——权重变更写入新记录而非覆盖历史（《接口》§3.6
// `PATCH /contribution/weight-config/:dimension` 行），本实体 `effectiveFrom`
// 即为历史快照的时间锚点，不设 `updatedAt` 覆盖式更新语义之外的隐藏字段。
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from "typeorm";

/** 权重维度，《数据模型》§8.2 ENUM-1（难度×质量×时效×角色，PRD §4.6），必填唯一。 */
export type ContributionWeightDimension = "difficulty" | "quality" | "timeliness" | "role";

@Entity("contribution_weight_configs")
@Index("idx_contribution_weight_configs_dimension_effective", ["dimension", "effectiveFrom"])
export class ContributionWeightConfig {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({
    type: "enum",
    enum: ["difficulty", "quality", "timeliness", "role"],
    enumName: "contribution_weight_dimension_enum",
  })
  dimension!: ContributionWeightDimension;

  @Column({ type: "numeric", precision: 10, scale: 4 })
  weightValue!: number;

  @Column({ type: "timestamptz" })
  effectiveFrom!: Date;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
