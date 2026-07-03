// `POST /tasks/assignments/:id/respond` body — 《接口》§3.2 行6。
import { IsIn, IsOptional, IsString } from "class-validator";

const DECISIONS = ["accept", "decline"] as const;
export type RespondAssignmentDecision = (typeof DECISIONS)[number];

export class RespondAssignmentDto {
  @IsIn(DECISIONS)
  decision!: RespondAssignmentDecision;

  @IsOptional()
  @IsString()
  declineReason?: string;
}
