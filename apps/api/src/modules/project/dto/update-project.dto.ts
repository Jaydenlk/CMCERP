// `PATCH /projects/:id` body — 《接口》§3.4 行4。
// 红线：本 DTO 刻意不含 `status` 字段——`Project.status` 的唯一合法写入入口
// 是 `POST /projects/:id/close`（经 `../project-state-machine.ts` 校验），
// 本端点不得绕过状态机直改 `status`（与 `task.service.ts`
// `UPDATABLE_TASK_FIELDS` 白名单同一设计精神）。`ValidationPipe({ whitelist:
// true })` 会静默剔除请求体中任何本 DTO 未声明的字段（含误传的 `status`）。
import { IsDateString, IsIn, IsOptional, IsString } from "class-validator";
import type { ProjectDepartment } from "../entities/project.entity";
import { ApiPropertyOptional } from "@nestjs/swagger";

const DEPARTMENTS: ProjectDepartment[] = ["photo", "video", "joint"];

export class UpdateProjectDto {
  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  name?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  goal?: string;

  @ApiPropertyOptional({ enum: ["photo", "video", "joint"] })
  @IsOptional()
  @IsIn(DEPARTMENTS)
  department?: ProjectDepartment;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsDateString()
  startAt?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsDateString()
  endAt?: string;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  publicVisible?: boolean;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  published?: boolean;
}
