import { ApiProperty, getSchemaPath } from "@nestjs/swagger";

const ANNOUNCEMENT_STATUSES = ["DRAFT", "PUBLISHED", "ARCHIVED"] as const;
const AUDIENCE_KINDS = ["PUBLIC", "ALL_MEMBERS", "DEPARTMENTS", "ROLES"] as const;
const DELIVERY_MODES = ["BROADCAST", "SILENT"] as const;

export class AnnouncementRecordDto {
  @ApiProperty({ type: String, format: "uuid" })
  id!: string;

  @ApiProperty({ enum: ANNOUNCEMENT_STATUSES })
  status!: (typeof ANNOUNCEMENT_STATUSES)[number];

  @ApiProperty({ type: Number })
  currentRevisionNumber!: number;

  @ApiProperty({ type: Number, nullable: true })
  publishedRevisionNumber!: number | null;

  @ApiProperty({ type: Boolean })
  publicVisible!: boolean;

  @ApiProperty({ type: String, format: "uuid" })
  createdByMemberId!: string;

  @ApiProperty({ type: Number })
  version!: number;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt!: string;

  @ApiProperty({ type: String, format: "date-time" })
  updatedAt!: string;
}

export class AnnouncementRevisionRecordDto {
  @ApiProperty({ type: String, format: "uuid" })
  id!: string;

  @ApiProperty({ type: String, format: "uuid" })
  announcementId!: string;

  @ApiProperty({ type: Number })
  revisionNumber!: number;

  @ApiProperty({ type: String })
  title!: string;

  @ApiProperty({ type: String })
  bodyMarkdown!: string;

  @ApiProperty({ enum: AUDIENCE_KINDS })
  audienceKind!: (typeof AUDIENCE_KINDS)[number];

  @ApiProperty({ type: [String] })
  audienceValues!: string[];

  @ApiProperty({ type: String, format: "date-time", nullable: true })
  eventStartAt!: string | null;

  @ApiProperty({ type: String, format: "date-time", nullable: true })
  eventEndAt!: string | null;

  @ApiProperty({ type: String, format: "uuid" })
  createdByMemberId!: string;

  @ApiProperty({ type: String, format: "date-time" })
  createdAt!: string;
}

export class AnnouncementPublicationRecordDto {
  @ApiProperty({ type: String, format: "uuid" })
  id!: string;

  @ApiProperty({ type: String, format: "uuid" })
  announcementId!: string;

  @ApiProperty({ type: String, format: "uuid" })
  revisionId!: string;

  @ApiProperty({ type: Number })
  sequence!: number;

  @ApiProperty({ enum: DELIVERY_MODES })
  deliveryMode!: (typeof DELIVERY_MODES)[number];

  @ApiProperty({ type: Number })
  recipientCount!: number;

  @ApiProperty({ type: String, format: "uuid" })
  publishedByMemberId!: string;

  @ApiProperty({ type: String, format: "date-time" })
  publishedAt!: string;
}

export class AnnouncementRevisionResponseDto {
  @ApiProperty({ type: () => AnnouncementRecordDto })
  announcement!: AnnouncementRecordDto;

  @ApiProperty({ type: () => AnnouncementRevisionRecordDto })
  revision!: AnnouncementRevisionRecordDto;
}

export class AnnouncementDetailResponseDto {
  @ApiProperty({ type: () => AnnouncementRecordDto })
  announcement!: AnnouncementRecordDto;

  @ApiProperty({
    oneOf: [
      { $ref: getSchemaPath(AnnouncementRevisionRecordDto) },
      { type: "string", enum: [null], nullable: true },
    ],
  })
  currentRevision!: AnnouncementRevisionRecordDto | null;
}

export class AnnouncementListMetaDto {
  @ApiProperty({ type: Number })
  page!: number;

  @ApiProperty({ type: Number })
  pageSize!: number;

  @ApiProperty({ type: Number })
  total!: number;
}

export class AnnouncementListResponseDto {
  @ApiProperty({ type: [AnnouncementRecordDto] })
  data!: AnnouncementRecordDto[];

  @ApiProperty({ type: () => AnnouncementListMetaDto })
  meta!: AnnouncementListMetaDto;
}

export class AnnouncementPublicationResponseDto {
  @ApiProperty({ type: () => AnnouncementRecordDto })
  announcement!: AnnouncementRecordDto;

  @ApiProperty({ type: () => AnnouncementPublicationRecordDto })
  publication!: AnnouncementPublicationRecordDto;
}

export class AnnouncementOnlyResponseDto {
  @ApiProperty({ type: () => AnnouncementRecordDto })
  announcement!: AnnouncementRecordDto;
}
