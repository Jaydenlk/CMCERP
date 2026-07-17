// `POST /projects` body — 《接口》§3.4 行1，字段对齐《数据模型》§6.1 `Project`。
// 服务端管理字段（`id`/`status`/`wrapupReportKnowledgeItemId`）不出现在本
// DTO——`status` 由服务层写死初值 `'active'`（《数据模型》§6.1 约束列），
// `wrapupReportKnowledgeItemId` 只在结项时由 `POST /projects/:id/close` 写入。
import { IsDateString, IsIn, IsOptional, IsString, IsUUID } from "class-validator";
import type { ProjectDepartment } from "../entities/project.entity";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

const DEPARTMENTS: ProjectDepartment[] = ["photo", "video", "joint"];

export class CreateProjectDto {
  @ApiProperty({ type: String })
  @IsString()
  name!: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  goal?: string;

  @ApiProperty({ enum: ["photo", "video", "joint"] })
  @IsIn(DEPARTMENTS)
  department!: ProjectDepartment;

  @ApiProperty({ type: String })
  @IsDateString()
  startAt!: string;

  @ApiProperty({ type: String })
  @IsDateString()
  endAt!: string;

  @ApiPropertyOptional({ type: Boolean, default: false })
  @IsOptional()
  publicVisible?: boolean;

  @ApiPropertyOptional({ type: Boolean, default: false })
  @IsOptional()
  published?: boolean;

  /** G57：作品封面，`uploaded_files.id` 引用，创建时选填（多数项目创建时尚未有素材，见 `../dto/update-project.dto.ts` 同字段注释）。 */
  @ApiPropertyOptional({ type: String, format: "uuid", nullable: true })
  @IsOptional()
  @IsUUID()
  coverAssetId?: string | null;
}
