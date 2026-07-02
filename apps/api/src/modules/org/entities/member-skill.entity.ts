// `MemberSkill`（成员技能标签，含熟练度）实体 — 《数据模型》§2.2。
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
import { Member } from "./member.entity";

export type SkillCategory = "photography" | "videography" | "postproduction";

/**
 * 技能标签，取值必须与飞书单选选项列表逐条对齐（《数据模型》§0 `ENUM-1` 备注），
 * 中文字面量即飞书单选选项文案，PRD §4.1 技能标签枚举全集共 17 项。
 */
export type SkillTag =
  | "人像"
  | "活动跟拍"
  | "纪实"
  | "风光"
  | "产品"
  | "证件合影"
  | "采访"
  | "延时"
  | "航拍"
  | "Vlog"
  | "直播导播"
  | "修图"
  | "调色"
  | "剪辑"
  | "字幕"
  | "动效包装"
  | "音频";

export type SkillProficiency = "novice" | "skilled" | "expert";

@Entity("member_skills")
@Index("idx_member_skills_unique_tag", ["memberId", "skillCategory", "skillTag"], {
  unique: true,
})
export class MemberSkill {
  @PrimaryGeneratedColumn("uuid")
  id!: string;

  @Column({ type: "uuid" })
  memberId!: string;

  @ManyToOne(() => Member, (member) => member.skills, { onDelete: "CASCADE" })
  @JoinColumn({ name: "memberId" })
  member!: Member;

  @Column({
    type: "enum",
    enum: ["photography", "videography", "postproduction"],
    enumName: "member_skill_category_enum",
  })
  skillCategory!: SkillCategory;

  @Column({
    type: "enum",
    enum: [
      "人像",
      "活动跟拍",
      "纪实",
      "风光",
      "产品",
      "证件合影",
      "采访",
      "延时",
      "航拍",
      "Vlog",
      "直播导播",
      "修图",
      "调色",
      "剪辑",
      "字幕",
      "动效包装",
      "音频",
    ],
    enumName: "member_skill_tag_enum",
  })
  skillTag!: SkillTag;

  @Column({
    type: "enum",
    enum: ["novice", "skilled", "expert"],
    enumName: "member_skill_proficiency_enum",
  })
  proficiency!: SkillProficiency;

  /** 选填，"能独立使用哪些设备"，多选，取值开放不做字面量枚举收敛 */
  @Column({ type: "text", array: true, nullable: true })
  equipmentProficiencyTags!: string[] | null;

  @CreateDateColumn({ type: "timestamptz" })
  createdAt!: Date;

  @UpdateDateColumn({ type: "timestamptz" })
  updatedAt!: Date;
}
