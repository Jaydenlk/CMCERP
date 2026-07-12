// `PATCH /landing` body — 派工 prompt《实现顺序》第4步："patch 编辑区块建
// 新 revision"。字段与 5 个固定区块一一对应（同 `../announcement/dto/
// update-announcement.dto.ts` 设计思路：整版本重建，非字段级增量合并——
// 每次 PATCH 必须携带全部 5 个区块完整内容，服务层据此新建一行
// `LandingRevision`，绝不合并旧行字段）。
import { Type } from "class-transformer";
import { ValidateNested } from "class-validator";
import { HeroBlockDto } from "./hero-block.dto";
import { RecruitmentBlockDto } from "./recruitment-block.dto";
import { AnnouncementSectionBlockDto } from "./announcement-section-block.dto";
import { FeaturedWorksSectionBlockDto } from "./featured-works-section-block.dto";
import { FooterBlockDto } from "./footer-block.dto";
import { ApiProperty } from "@nestjs/swagger";

export class UpdateLandingContentDto {
  @ApiProperty({ type: () => HeroBlockDto })
  @ValidateNested()
  @Type(() => HeroBlockDto)
  hero!: HeroBlockDto;

  @ApiProperty({ type: () => RecruitmentBlockDto })
  @ValidateNested()
  @Type(() => RecruitmentBlockDto)
  recruitment!: RecruitmentBlockDto;

  @ApiProperty({ type: () => AnnouncementSectionBlockDto })
  @ValidateNested()
  @Type(() => AnnouncementSectionBlockDto)
  announcementSection!: AnnouncementSectionBlockDto;

  @ApiProperty({ type: () => FeaturedWorksSectionBlockDto })
  @ValidateNested()
  @Type(() => FeaturedWorksSectionBlockDto)
  featuredWorksSection!: FeaturedWorksSectionBlockDto;

  @ApiProperty({ type: () => FooterBlockDto })
  @ValidateNested()
  @Type(() => FooterBlockDto)
  footer!: FooterBlockDto;
}
