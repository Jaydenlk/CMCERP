// `WechatBindingController` HTTP 契约层测试 — 覆盖鉴权（401）、SELF 权限
// 装配、ParseUUIDPipe 校验（C-INPUT 对齐，任务书"你新建的 controller 自己就
// 带上 ParseUUIDPipe"）、路由→service 委托是否传对参数。绑定业务逻辑（唯一性/
// 并发/加密存取）已在 `wechat-binding.service.spec.ts` 用真实 PG 覆盖，本文件
// 用 mock `WechatBindingService` 聚焦 HTTP 层本身，不重复造真实 DB 依赖。
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { INestApplication } from "@nestjs/common";
import { JwtModule, JwtService } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import request from "supertest";

import { WechatBindingController } from "./wechat-binding.controller";
import { WechatBindingService } from "./wechat-binding.service";
import { Member } from "../../org/entities/member.entity";
import { RoleAssignment } from "../../org/entities/role-assignment.entity";
import { VisibilityGuard } from "../../privacy/guards/visibility.guard";
import { JwtStrategy } from "../../auth/strategies/jwt.strategy";
import { TokenBlacklistService } from "../../auth/token-blacklist.service";
import { JWT_SECRET_TOKEN, REDIS_CLIENT } from "../../auth/auth.constants";

const TEST_JWT_SECRET = "wechat-binding-controller-spec-test-secret-32c";

interface FakeRepo<T extends { id: string }> {
  rows: T[];
  find(opts?: { where?: Partial<T> }): Promise<T[]>;
  findOneBy(where: Partial<T>): Promise<T | null>;
}

function makeFakeRepo<T extends { id: string }>(rows: T[]): FakeRepo<T> {
  return {
    rows,
    async find(opts = {}) {
      if (!opts.where) return rows;
      return rows.filter((row) =>
        (Object.keys(opts.where!) as (keyof T)[]).every((key) => row[key] === opts.where![key]),
      );
    },
    async findOneBy(where) {
      return (
        rows.find((row) =>
          (Object.keys(where) as (keyof T)[]).every((key) => row[key] === where[key]),
        ) ?? null
      );
    },
  };
}

function makeMember(overrides: Partial<Member> = {}): Member {
  const id = overrides.id ?? randomUUID();
  return {
    id,
    name: "测试成员",
    studentId: `S-${id.slice(0, 8)}`,
    grade: "2024",
    major: null,
    phone: `138${id.replace(/-/g, "").slice(0, 8)}`,
    email: null,
    department: "video",
    baseRole: "staff",
    status: "active",
    authProvider: "invite_code",
    passwordHash: null,
    departedAt: null,
    retentionArchivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as Member;
}

interface Harness {
  app: INestApplication;
  jwtService: JwtService;
  members: Member[];
  bindingService: {
    startBindSession: jest.Mock;
    pollBindStatus: jest.Mock;
    getMine: jest.Mock;
    revoke: jest.Mock;
  };
}

async function buildHarness(): Promise<Harness> {
  const members: Member[] = [];
  const authRedis = { get: async () => null, set: async () => "OK" };

  const bindingService = {
    startBindSession: jest.fn(),
    pollBindStatus: jest.fn(),
    getMine: jest.fn(),
    revoke: jest.fn(),
  };

  const moduleRef = await Test.createTestingModule({
    imports: [
      PassportModule,
      JwtModule.register({ secret: TEST_JWT_SECRET, signOptions: { expiresIn: "1h" } }),
    ],
    controllers: [WechatBindingController],
    providers: [
      VisibilityGuard,
      JwtStrategy,
      TokenBlacklistService,
      { provide: JWT_SECRET_TOKEN, useValue: TEST_JWT_SECRET },
      { provide: REDIS_CLIENT, useValue: authRedis },
      { provide: getRepositoryToken(Member), useValue: makeFakeRepo(members) },
      { provide: getRepositoryToken(RoleAssignment), useValue: makeFakeRepo<RoleAssignment>([]) },
      { provide: WechatBindingService, useValue: bindingService },
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  await app.init();
  const jwtService = moduleRef.get(JwtService);
  return { app, jwtService, members, bindingService };
}

async function issueJwt(jwtService: JwtService, memberId: string): Promise<string> {
  return jwtService.signAsync({ sub: memberId }, { jwtid: randomUUID() });
}

describe("WechatBindingController（HTTP 契约：鉴权/SELF/ParseUUIDPipe）", () => {
  let harness: Harness;

  afterEach(async () => {
    if (harness) await harness.app.close();
  });

  describe("POST /wechat-binding/qrcode", () => {
    it("[异常] 未认证 → 401", async () => {
      harness = await buildHarness();
      const res = await request(harness.app.getHttpServer()).post("/wechat-binding/qrcode");
      expect(res.status).toBe(401);
    });

    it("[正常] 已认证：委托给 service.startBindSession(自己的 memberId)，原样返回结果", async () => {
      harness = await buildHarness();
      const member = makeMember();
      harness.members.push(member);
      const jwt = await issueJwt(harness.jwtService, member.id);
      harness.bindingService.startBindSession.mockResolvedValue({
        sessionId: "sess-1",
        qrcodeImgContent: "https://example.test/qr.png",
      });

      const res = await request(harness.app.getHttpServer())
        .post("/wechat-binding/qrcode")
        .set("Authorization", `Bearer ${jwt}`)
        .expect(201);

      expect(harness.bindingService.startBindSession).toHaveBeenCalledWith(member.id);
      expect(res.body).toEqual({ sessionId: "sess-1", qrcodeImgContent: "https://example.test/qr.png" });
    });
  });

  describe("GET /wechat-binding/qrcode/:sessionId/status", () => {
    it("[核心/C-INPUT] sessionId 非法 UUID → 400（ParseUUIDPipe，非 500/非静默通过）", async () => {
      harness = await buildHarness();
      const member = makeMember();
      harness.members.push(member);
      const jwt = await issueJwt(harness.jwtService, member.id);

      const res = await request(harness.app.getHttpServer())
        .get("/wechat-binding/qrcode/not-a-uuid/status")
        .set("Authorization", `Bearer ${jwt}`);

      expect(res.status).toBe(400);
      expect(harness.bindingService.pollBindStatus).not.toHaveBeenCalled();
    });

    it("[正常] 合法 UUID：委托 service.pollBindStatus(sessionId, memberId, verifyCode)", async () => {
      harness = await buildHarness();
      const member = makeMember();
      harness.members.push(member);
      const jwt = await issueJwt(harness.jwtService, member.id);
      const sessionId = randomUUID();
      harness.bindingService.pollBindStatus.mockResolvedValue({ status: "wait" });

      const res = await request(harness.app.getHttpServer())
        .get(`/wechat-binding/qrcode/${sessionId}/status`)
        .query({ verifyCode: "8842" })
        .set("Authorization", `Bearer ${jwt}`)
        .expect(200);

      expect(harness.bindingService.pollBindStatus).toHaveBeenCalledWith(sessionId, member.id, "8842");
      expect(res.body).toEqual({ status: "wait" });
    });

    it("[异常] 未认证 → 401", async () => {
      harness = await buildHarness();
      const res = await request(harness.app.getHttpServer()).get(
        `/wechat-binding/qrcode/${randomUUID()}/status`,
      );
      expect(res.status).toBe(401);
    });
  });

  describe("GET /wechat-binding/me", () => {
    it("[正常] 未绑定时返回 { binding: null }（不是 404，未绑定是合法状态）", async () => {
      harness = await buildHarness();
      const member = makeMember();
      harness.members.push(member);
      const jwt = await issueJwt(harness.jwtService, member.id);
      harness.bindingService.getMine.mockResolvedValue(null);

      const res = await request(harness.app.getHttpServer())
        .get("/wechat-binding/me")
        .set("Authorization", `Bearer ${jwt}`)
        .expect(200);

      expect(res.body).toEqual({ binding: null });
      expect(harness.bindingService.getMine).toHaveBeenCalledWith(member.id);
    });
  });

  describe("DELETE /wechat-binding/:id", () => {
    it("[核心/C-INPUT] id 非法 UUID → 400（ParseUUIDPipe）", async () => {
      harness = await buildHarness();
      const member = makeMember();
      harness.members.push(member);
      const jwt = await issueJwt(harness.jwtService, member.id);

      const res = await request(harness.app.getHttpServer())
        .delete("/wechat-binding/not-a-uuid")
        .set("Authorization", `Bearer ${jwt}`);

      expect(res.status).toBe(400);
      expect(harness.bindingService.revoke).not.toHaveBeenCalled();
    });

    it("[正常] 合法 UUID：委托 service.revoke(id, 自己的 memberId)", async () => {
      harness = await buildHarness();
      const member = makeMember();
      harness.members.push(member);
      const jwt = await issueJwt(harness.jwtService, member.id);
      const bindingId = randomUUID();
      harness.bindingService.revoke.mockResolvedValue(undefined);

      const res = await request(harness.app.getHttpServer())
        .delete(`/wechat-binding/${bindingId}`)
        .set("Authorization", `Bearer ${jwt}`)
        .expect(200);

      expect(harness.bindingService.revoke).toHaveBeenCalledWith(bindingId, member.id);
      expect(res.body).toEqual({ success: true });
    });

    it("[异常] 未认证 → 401", async () => {
      harness = await buildHarness();
      const res = await request(harness.app.getHttpServer()).delete(`/wechat-binding/${randomUUID()}`);
      expect(res.status).toBe(401);
    });
  });
});
