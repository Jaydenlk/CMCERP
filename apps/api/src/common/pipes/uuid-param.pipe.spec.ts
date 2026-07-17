// `uuid-param.pipe.spec.ts` — C-INPUT：`UuidParamPipe` 自身行为单测。
//
// 这是本卡新增管道的最小单元验证（合法/非法格式两侧 + 信封形状 + metadata.data
// 反映在错误信息里）；"这个管道真的被挂到了具体路由上"这件事由每个改动过的
// controller 各自 `*.spec.ts` 里新增的 supertest HTTP 级用例覆盖（管道只有
// 真的经过 Nest 请求管线才会被触发，直接 `new Controller().method()` 调用
// 不会经过它），本文件不重复。
import "reflect-metadata";
import { ArgumentMetadata, HttpException, HttpStatus } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { UuidParamPipe } from "./uuid-param.pipe";

describe("UuidParamPipe", () => {
  const pipe = new UuidParamPipe();
  const metadata: ArgumentMetadata = { type: "param", data: "id" };

  it("合法 UUID（v4）原样放行，不抛错", () => {
    const id = randomUUID();
    expect(pipe.transform(id, metadata)).toBe(id);
  });

  it("非 UUID 字符串 → 抛 400 VALIDATION_FAILED，信封为 { error: { code, message } }", () => {
    expect.assertions(4);
    try {
      pipe.transform("not-a-uuid", metadata);
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      const httpError = error as HttpException;
      expect(httpError.getStatus()).toBe(HttpStatus.BAD_REQUEST);
      const body = httpError.getResponse() as { error: { code: string; message: string } };
      expect(body.error.code).toBe("VALIDATION_FAILED");
      expect(body.error.message).toContain("id");
    }
  });

  it("空字符串 → 同样 400（不是把空值当成'跳过校验'）", () => {
    expect(() => pipe.transform("", metadata)).toThrow(HttpException);
  });

  it("metadata.data 是别的参数名（如 memberId）时，错误信息里带上该参数名，不是写死的 'id'", () => {
    expect.assertions(1);
    try {
      pipe.transform("bad-value", { type: "param", data: "memberId" });
    } catch (error) {
      const body = (error as HttpException).getResponse() as { error: { message: string } };
      expect(body.error.message).toContain("memberId");
    }
  });

  it("[MUTATION 锚点] UUID v1（非 v4）也判定合法——isUUID() 默认接受全版本，不是只认 v4", () => {
    // class-validator 的 isUUID(value) 无版本参数时默认 version="all"，本测试
    // 锁定这一行为不被意外收紧（若未来误改成 isUUID(value, 4) 会导致 v1/v5
    // 生成的历史数据 id 被拒，属破坏性收窄，应视为 bug）。
    const v1 = "4f4d0877-a30b-1a73-b1d4-df506b61cd2c";
    expect(pipe.transform(v1, metadata)).toBe(v1);
  });
});
