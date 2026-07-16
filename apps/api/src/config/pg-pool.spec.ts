// `pg-pool.spec.ts` — `resolvePgPoolMax()` 纯函数测试（波P③容器资源预算）。
import { resolvePgPoolMax } from "./pg-pool";

describe("resolvePgPoolMax（PostgreSQL 连接池大小解析）", () => {
  it("[正常] 未设置 PG_POOL_MAX 时返回默认值 10", () => {
    expect(resolvePgPoolMax({})).toBe(10);
  });

  it("[正常] 设置合法正整数时按该值返回", () => {
    expect(resolvePgPoolMax({ PG_POOL_MAX: "20" })).toBe(20);
  });

  it("[异常] 空字符串回退默认值（非报错）", () => {
    expect(resolvePgPoolMax({ PG_POOL_MAX: "" })).toBe(10);
  });

  it("[异常] 非法值（非正整数）抛错", () => {
    expect(() => resolvePgPoolMax({ PG_POOL_MAX: "abc" })).toThrow(
      "PG_POOL_MAX 取值非法",
    );
    expect(() => resolvePgPoolMax({ PG_POOL_MAX: "0" })).toThrow(
      "PG_POOL_MAX 取值非法",
    );
    expect(() => resolvePgPoolMax({ PG_POOL_MAX: "-5" })).toThrow(
      "PG_POOL_MAX 取值非法",
    );
    expect(() => resolvePgPoolMax({ PG_POOL_MAX: "3.5" })).toThrow(
      "PG_POOL_MAX 取值非法",
    );
  });

  it("[异常] 超过安全上限 50 抛错，提示同时调整 max_connections", () => {
    expect(() => resolvePgPoolMax({ PG_POOL_MAX: "51" })).toThrow(
      "超过安全上限 50",
    );
  });

  it("[边界] 恰好等于上限 50 时允许", () => {
    expect(resolvePgPoolMax({ PG_POOL_MAX: "50" })).toBe(50);
  });
});
