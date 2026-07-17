import { ApiProperty } from "@nestjs/swagger";

export class PublicLandingHeroDto {
  @ApiProperty() eyebrow!: string;
  @ApiProperty() title!: string;
  @ApiProperty() subtitle!: string;
  @ApiProperty() primaryCtaLabel!: string;
  @ApiProperty() primaryCtaHref!: string;
  /** G62：hero 背景图匿名可读 URL（指向 `GET /public/landing/hero`）；无图时为 `null`（前端按空态处理）。 */
  @ApiProperty({ type: String, nullable: true }) heroImageUrl!: string | null;
}

export class PublicLandingRecruitmentDto {
  @ApiProperty() enabled!: boolean;
  @ApiProperty() title!: string;
  @ApiProperty() body!: string;
  @ApiProperty() ctaLabel!: string;
  @ApiProperty() ctaHref!: string;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) startsAt!: string | null;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) endsAt!: string | null;
}

export class PublicLandingSectionDto {
  @ApiProperty() enabled!: boolean;
  @ApiProperty() heading!: string;
  @ApiProperty() maxItems!: number;
}

export class PublicLandingFooterDto {
  @ApiProperty() contactText!: string;
  @ApiProperty({ type: "array", items: { type: "object" } })
  links!: Array<{ label: string; href: string }>;
}

export class PublicLandingDto {
  @ApiProperty({ type: () => PublicLandingHeroDto }) hero!: PublicLandingHeroDto;
  @ApiProperty({ type: () => PublicLandingRecruitmentDto }) recruitment!: PublicLandingRecruitmentDto;
  @ApiProperty({ type: () => PublicLandingSectionDto }) announcementSection!: PublicLandingSectionDto;
  @ApiProperty({ type: () => PublicLandingSectionDto }) featuredWorksSection!: PublicLandingSectionDto;
  @ApiProperty({ type: () => PublicLandingFooterDto }) footer!: PublicLandingFooterDto;
}

export class AnnouncementPublicItemDto {
  @ApiProperty({ format: "uuid" }) id!: string;
  @ApiProperty() title!: string;
  @ApiProperty() bodyMarkdown!: string;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) eventStartAt!: string | null;
  @ApiProperty({ type: String, format: "date-time", nullable: true }) eventEndAt!: string | null;
  @ApiProperty({ format: "date-time" }) publishedAt!: string;
}

export class WorkPublicItemDto {
  @ApiProperty({ format: "uuid" }) id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ nullable: true }) goal!: string | null;
  @ApiProperty({ enum: ["photo", "video", "joint"] }) department!: "photo" | "video" | "joint";
  @ApiProperty({ format: "date" }) startAt!: string;
  @ApiProperty({ format: "date" }) endAt!: string;
  /** G57：作品封面（片子截帧）匿名可读 URL；无封面时为 `null`（前端按空态处理）。 */
  @ApiProperty({ type: String, nullable: true }) coverImageUrl!: string | null;
}

export class PublicListMetaDto {
  @ApiProperty() page!: number;
  @ApiProperty() pageSize!: number;
  @ApiProperty() total!: number;
}

export class PublicLandingResponseDto {
  @ApiProperty({ type: () => PublicLandingDto }) data!: PublicLandingDto;
}

export class AnnouncementPublicListResponseDto {
  @ApiProperty({ type: () => [AnnouncementPublicItemDto] }) data!: AnnouncementPublicItemDto[];
  @ApiProperty({ type: () => PublicListMetaDto }) meta!: PublicListMetaDto;
}

export class AnnouncementPublicDetailResponseDto {
  @ApiProperty({ type: () => AnnouncementPublicItemDto }) data!: AnnouncementPublicItemDto;
}

export class WorkPublicListResponseDto {
  @ApiProperty({ type: () => [WorkPublicItemDto] }) data!: WorkPublicItemDto[];
  @ApiProperty({ type: () => PublicListMetaDto }) meta!: PublicListMetaDto;
}
