// `POST /knowledge/items/:id/review` body — 《接口》§3.7 行5：
// `{ decision: 'approved'/'rejected' }`。
import { IsIn } from "class-validator";

export type KnowledgeReviewDecision = "approved" | "rejected";

export class ReviewKnowledgeItemDto {
  @IsIn(["approved", "rejected"])
  decision!: KnowledgeReviewDecision;
}
