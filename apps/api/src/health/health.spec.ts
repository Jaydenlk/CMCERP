import "reflect-metadata";
import { INestApplication } from "@nestjs/common";
import type { TestingModule } from "@nestjs/testing";
import request from "supertest";
import { AppModule } from "../app.module";
import { createSafeTestingModule } from "../../test-support/safe-testing-module";

describe("Health check (e2e placeholder)", () => {
  // G39：`Test.createTestingModule({ imports: [AppModule] }).compile()` 加上
  // `app.init()` 会冷启动整个 AppModule，包含真实 DB/Redis/BullMQ wiring。
  // 基线隔离单跑已实测 Jest 用时 12.638s（wall 14.182s），默认 5s 明显不足；
  // 2026-07-15/16 夜间并发全量门禁还曾出现套件级 boot 时序抖动。AppModule
  // 比 task.spec 的测试 harness 更重，故将本 describe 的超时余量设为 30s，
  // 不改变任何断言语义。基线 teardown 观察到 ws client 正常 closed manually，
  // 未出现 "Cannot log after tests are done"，当前按超时类处理而非句柄泄漏。
  jest.setTimeout(30_000);

  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef: TestingModule = await createSafeTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("GET /health returns 200", async () => {
    const response = await request(app.getHttpServer() as never).get(
      "/health",
    );
    expect(response.status).toBe(200);
  });
});
