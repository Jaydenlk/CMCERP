// `POST /tasks/assignments/:id/respond` body — 《接口》§3.2 行6。
import { IsIn, IsOptional, IsString } from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

const DECISIONS = ["accept", "decline"] as const;
export type RespondAssignmentDecision = (typeof DECISIONS)[number];

export class RespondAssignmentDto {
  @ApiProperty({ enum: DECISIONS })
  @IsIn(DECISIONS)
  decision!: RespondAssignmentDecision;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  declineReason?: string;
}
