// `POST /announcements/:id/publications` body — docs/17 §4 ANN-1《接口契约》
// 行5："首发 SILENT=400 INITIAL_PUBLICATION_MUST_BROADCAST"。
import { IsIn } from "class-validator";
import type { AnnouncementDeliveryMode } from "../entities/announcement-publication.entity";
import { ApiProperty } from "@nestjs/swagger";

const DELIVERY_MODES: AnnouncementDeliveryMode[] = ["BROADCAST", "SILENT"];

export class CreatePublicationDto {
  @ApiProperty({ enum: ["BROADCAST", "SILENT"] })
  @IsIn(DELIVERY_MODES)
  deliveryMode!: AnnouncementDeliveryMode;
}
