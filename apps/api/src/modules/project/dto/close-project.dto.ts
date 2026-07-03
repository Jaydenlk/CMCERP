// `POST /projects/:id/close` body — 《接口》§3.4 行7（《数据模型》§6.1.1）。
import { IsOptional, IsUUID } from "class-validator";

export class CloseProjectDto {
  @IsOptional()
  @IsUUID()
  wrapupReportKnowledgeItemId?: string;
}
