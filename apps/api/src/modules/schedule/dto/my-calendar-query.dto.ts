// `GET /schedule/my-calendar` query — 《接口》§3.9 行3 未显式登记 query 字段，
// 按"个人日程视图"语义补充可选范围过滤（不新增契约外能力，缺省时服务层
// 默认取当前月，见 `schedule.service.ts` `getMyCalendar()`）。
import { IsDateString, IsOptional } from "class-validator";

export class MyCalendarQueryDto {
  @IsOptional()
  @IsDateString()
  rangeStart?: string;

  @IsOptional()
  @IsDateString()
  rangeEnd?: string;
}
