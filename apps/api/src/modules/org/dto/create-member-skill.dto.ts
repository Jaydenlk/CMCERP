// `POST /org/members/:id/skills` body — 《接口》§3.1 行5，字段对齐
// 《数据模型》§2.2 `MemberSkill`。
import { IsArray, IsIn, IsOptional } from "class-validator";
import type {
  SkillCategory,
  SkillProficiency,
} from "../entities/member-skill.entity";
import { SKILL_TAGS } from "./skill-tags.const";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

const SKILL_CATEGORIES: SkillCategory[] = [
  "photography",
  "videography",
  "postproduction",
];
const PROFICIENCIES: SkillProficiency[] = ["novice", "skilled", "expert"];

export class CreateMemberSkillDto {
  @ApiProperty({ enum: ["photography", "videography", "postproduction"] })
  @IsIn(SKILL_CATEGORIES)
  skillCategory!: SkillCategory;

  @ApiProperty({ type: String })
  @IsIn(SKILL_TAGS)
  skillTag!: string;

  @ApiProperty({ enum: ["novice", "skilled", "expert"] })
  @IsIn(PROFICIENCIES)
  proficiency!: SkillProficiency;

  @ApiPropertyOptional({ type: String, isArray: true })
  @IsOptional()
  @IsArray()
  equipmentProficiencyTags?: string[];
}
