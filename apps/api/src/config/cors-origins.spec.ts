// `cors-origins.spec.ts` — `resolveCorsOrigins()` 纯函数测试。
import { resolveCorsOrigins } from "./cors-origins";

describe("resolveCorsOrigins（CORS 允许源解析）", () => {
  it("[正常] 未设置 CORS_ORIGINS 时返回本地开发默认端口集合", () => {
    const origins = resolveCorsOrigins({});
    expect(origins).toContain("http://localhost:3101");
    expect(origins).toContain("http://localhost:3102");
    expect(origins.length).toBeGreaterThan(0);
  });

  it("[正常] 设置 CORS_ORIGINS 时按逗号切分并 trim 后返回", () => {
    const origins = resolveCorsOrigins({
      CORS_ORIGINS: "https://console.example.com, https://m.example.com ,https://example.com",
    });
    expect(origins).toEqual([
      "https://console.example.com",
      "https://m.example.com",
      "https://example.com",
    ]);
  });

  it("[异常] CORS_ORIGINS 为空字符串时回退默认值（非返回空数组）", () => {
    const origins = resolveCorsOrigins({ CORS_ORIGINS: "" });
    expect(origins).toEqual(expect.arrayContaining(["http://localhost:3101"]));
  });

  it("[异常] CORS_ORIGINS 含多余逗号/空白项时过滤掉空字符串", () => {
    const origins = resolveCorsOrigins({ CORS_ORIGINS: "https://a.example.com,,  ,https://b.example.com" });
    expect(origins).toEqual(["https://a.example.com", "https://b.example.com"]);
  });
});
