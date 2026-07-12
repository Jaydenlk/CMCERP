// Footer 区块 DTO — 派工 prompt《固定区块》逐字：`contactText≤120,
// links:Array<{label≤20,href}> 最多5个`。
import { ArrayMaxSize, IsArray, IsString, MaxLength, ValidateNested } from "class-validator";
import { Type } from "class-transformer";
import { FooterLinkDto } from "./footer-link.dto";
import { ApiProperty } from "@nestjs/swagger";

export class FooterBlockDto {
  @ApiProperty({ type: String, maxLength: 120 })
  @IsString()
  @MaxLength(120)
  contactText!: string;

  @ApiProperty({ type: [FooterLinkDto], maxItems: 5 })
  @IsArray()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => FooterLinkDto)
  links!: FooterLinkDto[];
}
