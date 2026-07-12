// Footer.links[] 单个链接项 DTO — 派工 prompt《固定区块》逐字：
// `links:Array<{label≤20,href}> 最多5个`。
import { IsString, MaxLength } from "class-validator";
import { ApiProperty } from "@nestjs/swagger";

export class FooterLinkDto {
  @ApiProperty({ type: String, maxLength: 20 })
  @IsString()
  @MaxLength(20)
  label!: string;

  @ApiProperty({ type: String, maxLength: 2048 })
  @IsString()
  @MaxLength(2048)
  href!: string;
}
