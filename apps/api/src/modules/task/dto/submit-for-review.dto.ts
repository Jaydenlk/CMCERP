// `POST /tasks/:id/submit-for-review` body — 《接口》§3.2 行9。
import { IsUrl } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

export class SubmitForReviewDto {
  @ApiProperty({ type: String })
  @IsUrl({ require_tld: false })
  deliverableUrl!: string;
}
