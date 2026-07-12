import { ApiProperty, getSchemaPath } from "@nestjs/swagger";

export class LandingContentRecordDto {
  @ApiProperty({ type: String, format: "uuid" })
  id!: string;

  @ApiProperty({ type: String, format: "uuid" })
  draftRevisionId!: string;

  @ApiProperty({ type: String, format: "uuid", nullable: true })
  publishedRevisionId!: string | null;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt!: string;

  @ApiProperty({ type: String, format: "date-time" })
  updatedAt!: string;
}

export class LandingFooterLinkRecordDto {
  @ApiProperty({ type: String })
  label!: string;

  @ApiProperty({ type: String })
  href!: string;
}

export class LandingRevisionRecordDto {
  @ApiProperty({ type: String, format: "uuid" })
  id!: string;

  @ApiProperty({ type: String, format: "uuid" })
  landingContentId!: string;

  @ApiProperty({ type: Number })
  revisionNumber!: number;

  @ApiProperty({ type: String })
  heroEyebrow!: string;

  @ApiProperty({ type: String })
  heroTitle!: string;

  @ApiProperty({ type: String })
  heroSubtitle!: string;

  @ApiProperty({ type: String })
  heroPrimaryCtaLabel!: string;

  @ApiProperty({ type: String })
  heroPrimaryCtaHref!: string;

  @ApiProperty({ type: String, format: "uuid", nullable: true })
  heroAssetId!: string | null;

  @ApiProperty({ type: Boolean })
  recruitmentEnabled!: boolean;

  @ApiProperty({ type: String })
  recruitmentTitle!: string;

  @ApiProperty({ type: String })
  recruitmentBody!: string;

  @ApiProperty({ type: String })
  recruitmentCtaLabel!: string;

  @ApiProperty({ type: String })
  recruitmentCtaHref!: string;

  @ApiProperty({ type: String, format: "date-time", nullable: true })
  recruitmentStartsAt!: string | null;

  @ApiProperty({ type: String, format: "date-time", nullable: true })
  recruitmentEndsAt!: string | null;

  @ApiProperty({ type: Boolean })
  announcementSectionEnabled!: boolean;

  @ApiProperty({ type: String })
  announcementSectionHeading!: string;

  @ApiProperty({ type: Number })
  announcementSectionMaxItems!: number;

  @ApiProperty({ type: Boolean })
  featuredWorksSectionEnabled!: boolean;

  @ApiProperty({ type: String })
  featuredWorksSectionHeading!: string;

  @ApiProperty({ type: Number })
  featuredWorksSectionMaxItems!: number;

  @ApiProperty({ type: String })
  footerContactText!: string;

  @ApiProperty({ type: [LandingFooterLinkRecordDto] })
  footerLinks!: LandingFooterLinkRecordDto[];

  @ApiProperty({ type: String, format: "uuid" })
  createdByMemberId!: string;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt!: string;
}

export class LandingContentResponseDto {
  @ApiProperty({ type: () => LandingContentRecordDto })
  content!: LandingContentRecordDto;

  @ApiProperty({
    oneOf: [
      { $ref: getSchemaPath(LandingRevisionRecordDto) },
      { type: "string", enum: [null], nullable: true },
    ],
  })
  draftRevision!: LandingRevisionRecordDto | null;

  @ApiProperty({
    oneOf: [
      { $ref: getSchemaPath(LandingRevisionRecordDto) },
      { type: "string", enum: [null], nullable: true },
    ],
  })
  publishedRevision!: LandingRevisionRecordDto | null;
}

export class LandingUpdateResponseDto {
  @ApiProperty({ type: () => LandingContentRecordDto })
  content!: LandingContentRecordDto;

  @ApiProperty({ type: () => LandingRevisionRecordDto })
  revision!: LandingRevisionRecordDto;
}

export class LandingPublishResponseDto {
  @ApiProperty({ type: () => LandingContentRecordDto })
  content!: LandingContentRecordDto;

  @ApiProperty({
    oneOf: [
      { $ref: getSchemaPath(LandingRevisionRecordDto) },
      { type: "string", enum: [null], nullable: true },
    ],
  })
  publishedRevision!: LandingRevisionRecordDto | null;
}
