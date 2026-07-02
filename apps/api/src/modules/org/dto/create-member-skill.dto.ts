// `POST /org/members/:id/skills` body — 《接口》§3.1 行5，字段对齐
// 《数据模型》§2.2 `MemberSkill`。
import { IsArray, IsIn, IsOptional } from "class-validator";
import type {
  SkillCategory,
  SkillProficiency,
} from "../entities/member-skill.entity";
import { SKILL_TAGS } from "./skill-tags.const";

const SKILL_CATEGORIES: SkillCategory[] = [
  "photography",
  "videography",
  "postproduction",
];
const PROFICIENCIES: SkillProficiency[] = ["novice", "skilled", "expert"];

export class CreateMemberSkillDto {
  @IsIn(SKILL_CATEGORIES)
  skillCategory!: SkillCategory;

  @IsIn(SKILL_TAGS)
  skillTag!: string;

  @IsIn(PROFICIENCIES)
  proficiency!: SkillProficiency;

  @IsOptional()
  @IsArray()
  equipmentProficiencyTags?: string[];
}
