// Footer 区块 DTO — 派工 prompt《固定区块》逐字：`contactText≤120,
// links:Array<{label≤20,href}> 最多5个`。
import { ArrayMaxSize, IsArray, IsString, MaxLength, ValidateNested } from "class-validator";
import { Type } from "class-transformer";
import { FooterLinkDto } from "./footer-link.dto";

export class FooterBlockDto {
  @IsString()
  @MaxLength(120)
  contactText!: string;

  @IsArray()
  @ArrayMaxSize(5)
  @ValidateNested({ each: true })
  @Type(() => FooterLinkDto)
  links!: FooterLinkDto[];
}
