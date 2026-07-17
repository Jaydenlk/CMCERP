// `GET /wechat-binding/qrcode/:sessionId/status` query — 官方协议罕见状态
// `need_verifycode`（手机微信要求输入配对数字）的重试通道，可选，绝大多数
// 扫码流程不会用到（`probes/w0-wechat/src/qr-login.ts` 头部注释同一结论：
// "文档没提过的真实状态，遇到就必须能应对，不能假装不存在"）。
import { ApiPropertyOptional } from "@nestjs/swagger";
import { IsOptional, IsString, Length } from "class-validator";

export class PollBindStatusQueryDto {
  @ApiPropertyOptional({ type: String, description: "need_verify_code 状态下重试携带的配对数字" })
  @IsOptional()
  @IsString()
  @Length(1, 20)
  verifyCode?: string;
}
