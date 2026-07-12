import { ApiProperty } from "@nestjs/swagger";

export class AppErrorDetailDto {
  @ApiProperty({ type: String, example: "VALIDATION_FAILED" })
  code!: string;

  @ApiProperty({ type: String, example: "提交的内容有问题，检查一下再试" })
  message!: string;
}

/** Swagger-only metadata for the runtime `{ error: { code, message } }` envelope. */
export class AppErrorResponseDto {
  @ApiProperty({ type: () => AppErrorDetailDto })
  error!: AppErrorDetailDto;
}
