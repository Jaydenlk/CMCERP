// `POST /tasks/:id/submit-for-review` body — 《接口》§3.2 行9。
import { IsUrl } from "class-validator";

export class SubmitForReviewDto {
  @IsUrl({ require_tld: false })
  deliverableUrl!: string;
}
