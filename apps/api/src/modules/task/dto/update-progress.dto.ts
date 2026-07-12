// `PATCH /tasks/:id/progress` body — 《接口》§3.2 行8。
// 红线（《数据模型》§4.2.1 判据/PRD §4.2.7）：`progressStage` 与 `status` 相互
// 独立维护，本 DTO/服务层方法不得调用 `../task-state-machine.ts`。
import { IsIn } from "class-validator";
import type { TaskProgressStage } from "../entities/task.entity";
import { ApiProperty } from "@nestjs/swagger";

const PROGRESS_STAGES: TaskProgressStage[] = [
  "pre_communication",
  "shooting",
  "rough_cut",
  "fine_cut",
  "delivery",
];

export class UpdateProgressDto {
  @ApiProperty({ enum: ["pre_communication", "shooting", "rough_cut", "fine_cut", "delivery"] })
  @IsIn(PROGRESS_STAGES)
  progressStage!: TaskProgressStage;
}
