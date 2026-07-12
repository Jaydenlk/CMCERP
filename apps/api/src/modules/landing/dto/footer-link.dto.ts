// Footer.links[] 单个链接项 DTO — 派工 prompt《固定区块》逐字：
// `links:Array<{label≤20,href}> 最多5个`。
import { IsString, MaxLength } from "class-validator";

export class FooterLinkDto {
  @IsString()
  @MaxLength(20)
  label!: string;

  @IsString()
  @MaxLength(2048)
  href!: string;
}
