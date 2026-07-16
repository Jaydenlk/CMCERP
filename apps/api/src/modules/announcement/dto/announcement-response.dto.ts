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

// ---------------------------------------------------------------------
// D16：GET /:id/publications/:publicationId/delivery-stats
// 口径逐字对齐 docs/17d §7"响应字段口径说明"（D5/D9 终值）：feishu 四桶、
// inApp 五桶，禁止合成的总成功率/百分比字段，禁止 wechat 桶（连全零桶也不
// 输出，D13 推翻结论）。
// ---------------------------------------------------------------------

export class AnnouncementDeliveryFeishuStatsDto {
  @ApiProperty({ type: Number })
  sent!: number;

  @ApiProperty({ type: Number })
  waitingBinding!: number;

  @ApiProperty({ type: Number })
  failed!: number;

  @ApiProperty({ type: Number })
  pending!: number;
}

export class AnnouncementDeliveryInAppStatsDto {
  @ApiProperty({ type: Number })
  delivered!: number;

  @ApiProperty({ type: Number })
  read!: number;

  @ApiProperty({ type: Number })
  unread!: number;

  @ApiProperty({ type: Number })
  failed!: number;

  @ApiProperty({ type: Number })
  pending!: number;
}

export class AnnouncementDeliveryStatsDto {
  @ApiProperty({ type: Number })
  totalRecipients!: number;

  @ApiProperty({ type: () => AnnouncementDeliveryFeishuStatsDto })
  feishu!: AnnouncementDeliveryFeishuStatsDto;

  @ApiProperty({ type: () => AnnouncementDeliveryInAppStatsDto })
  inApp!: AnnouncementDeliveryInAppStatsDto;
}

export class AnnouncementDeliveryStatsResponseDto {
  @ApiProperty({ type: () => AnnouncementDeliveryStatsDto })
  data!: AnnouncementDeliveryStatsDto;
}
