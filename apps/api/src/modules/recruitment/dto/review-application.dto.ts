// `POST /recruitment/applications/:id/review` body — 《接口》§3.11 行2。
import { IsIn, IsOptional, IsString } from "class-validator";

export type ReviewApplicationDecision = "approved" | "rejected";

const DECISIONS: ReviewApplicationDecision[] = ["approved", "rejected"];

export class ReviewApplicationDto {
  @IsIn(DECISIONS)
  decision!: ReviewApplicationDecision;

  @IsOptional()
  @IsString()
  comment?: string;
}
