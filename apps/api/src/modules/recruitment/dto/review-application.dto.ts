// `POST /recruitment/applications/:id/review` body — 《接口》§3.11 行2。
import { IsIn, IsOptional, IsString } from "class-validator";
import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";

export type ReviewApplicationDecision = "approved" | "rejected";

const DECISIONS: ReviewApplicationDecision[] = ["approved", "rejected"];

export class ReviewApplicationDto {
  @ApiProperty({ enum: ["approved", "rejected"] })
  @IsIn(DECISIONS)
  decision!: ReviewApplicationDecision;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  comment?: string;
}
