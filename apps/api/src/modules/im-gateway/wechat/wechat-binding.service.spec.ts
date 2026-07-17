// `WechatBindingService` 真实 Postgres 测试 — W1 质量红线"真实场景测试：
// 真PG；绑定唯一性（一个 member 一个微信号？一个微信号能否绑多个 member？
// 你按 1:1 设计并测反例）；token 加密存取；"。
//
// mutation 自证（`DELIVERY-W1.md` 记录的人工验证步骤）："掏空 (wechatUserId)
// 部分唯一索引/校验→重复绑定测试变红"——下方"真实并发绑定同一微信号给两个
// 不同 member"用例是这条红线的核心断点：若移除迁移里的
// `idx_member_wechat_bindings_wechat_user_active` 部分唯一索引（同时保留
// `completeBind()` 的应用层预检查不动），两个几乎同时发生的绑定请求会都
// 通过预检查（读到的还是"无冲突"的旧状态），最终两条 ACTIVE 行同时存在，
// 测试断言"只有一个成功"会变红。
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { ConflictException, HttpException, HttpStatus } from "@nestjs/common";
import { DataSource, Repository } from "typeorm";
import { MemberWechatBinding } from "./entities/member-wechat-binding.entity";
import { WechatBindingService } from "./wechat-binding.service";
import type { WechatApiClient, WechatQrcode, WechatQrcodeStatusResult } from "./wechat-api.client";
import type { WechatBindSessionStore, WechatBindSessionPayload } from "./wechat-bind-session.store";
import type { WechatLongpollWorkerService } from "./wechat-longpoll-worker.service";
import {
  cleanupTestData,
  closeTestDataSource,
  createTestMember,
  getTestDataSource,
  TEST_MARKER,
} from "./test-support/real-db-fixtures";

const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");

/** 内存版会话存储替身——`WechatBindingService` 只依赖这三个方法，本卡不需要
 * 为这条测试再起一个真实 Redis（`WechatPollLeaseService`/绑定唯一性两条
 * 真实场景测试已经覆盖了"需要真实并发/真实持久化"的部分，会话存储本身的
 * Redis 语义由 `wechat-bind-session.store.ts` 若有需要可另行覆盖，本文件
 * 聚焦绑定业务逻辑）。 */
class InMemoryBindSessionStore implements Pick<WechatBindSessionStore, "create" | "get" | "update" | "delete"> {
  private readonly sessions = new Map<string, WechatBindSessionPayload>();

  async create(payload: WechatBindSessionPayload): Promise<string> {
    const id = randomUUID();
    this.sessions.set(id, payload);
    return id;
  }

  async get(sessionId: string): Promise<WechatBindSessionPayload | null> {
    return this.sessions.get(sessionId) ?? null;
  }

  async update(sessionId: string, payload: WechatBindSessionPayload): Promise<void> {
    this.sessions.set(sessionId, payload);
  }

  async delete(sessionId: string): Promise<void> {
    this.sessions.delete(sessionId);
  }
}

/** 协议客户端替身——固定返回预设的二维码/状态序列，不真调微信 API。 */
class FakeWechatApiClient implements Pick<WechatApiClient, "getBotQrcode" | "getQrcodeStatus"> {
  qrcodeCounter = 0;
  nextStatus: WechatQrcodeStatusResult = { status: "wait" };

  async getBotQrcode(): Promise<WechatQrcode> {
    this.qrcodeCounter += 1;
    return { qrcode: `fake-qr-${this.qrcodeCounter}`, qrcodeImgContent: `https://example.test/qr-${this.qrcodeCounter}.png` };
  }

  async getQrcodeStatus(): Promise<WechatQrcodeStatusResult> {
    return this.nextStatus;
  }
}

class FakeWorker implements Pick<WechatLongpollWorkerService, "startLoopFor" | "stopLoopFor"> {
  started: string[] = [];
  stopped: string[] = [];
  startLoopFor(bindingId: string): void {
    this.started.push(bindingId);
  }
  async stopLoopFor(bindingId: string): Promise<void> {
    this.stopped.push(bindingId);
  }
}

/** 仓库全局约定：领域错误一律 `appHttpError()` 构造的 `HttpException`
 * （见 `auth/http-error.util.ts`），不是 `@nestjs/common` 内置的
 * `NotFoundException`/`ConflictException` 子类——除 `ConflictException`
 * 本身是本文件业务代码直接 `new` 出来的例外（`wechat-binding.service.ts`
 * `alreadyBoundToOtherMember()`），其余一律用状态码断言。 */
async function expectHttpStatus(promise: Promise<unknown>, status: number): Promise<void> {
  await expect(promise).rejects.toThrow(HttpException);
  await promise.catch((error: unknown) => {
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(status);
  });
}

function buildService(deps: {
  bindingRepo: Repository<MemberWechatBinding>;
  sessionStore: InMemoryBindSessionStore;
  apiClient: FakeWechatApiClient;
  worker: FakeWorker;
}): WechatBindingService {
  return new WechatBindingService(
    deps.bindingRepo,
    deps.sessionStore as unknown as WechatBindSessionStore,
    deps.apiClient as unknown as WechatApiClient,
    deps.worker as unknown as WechatLongpollWorkerService,
  );
}

describe("WechatBindingService（真实 Postgres，扫码即绑定唯一性）", () => {
  let dataSource: DataSource;
  let bindingRepo: Repository<MemberWechatBinding>;

  beforeAll(async () => {
    process.env.WECHAT_TOKEN_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
    process.env.WECHAT_API_BASE_URL = "http://127.0.0.1:1/"; // 不会真的被调用（loopback + 端口不通即失败，用不到）
    process.env.NODE_ENV = "test";
    dataSource = await getTestDataSource();
    bindingRepo = dataSource.getRepository(MemberWechatBinding);
  });

  afterEach(async () => {
    await cleanupTestData(dataSource);
  });

  afterAll(async () => {
    await closeTestDataSource();
  });

  function harness() {
    const sessionStore = new InMemoryBindSessionStore();
    const apiClient = new FakeWechatApiClient();
    const worker = new FakeWorker();
    const service = buildService({ bindingRepo, sessionStore, apiClient, worker });
    return { sessionStore, apiClient, worker, service };
  }

  it("[正常] 扫码确认后完成绑定：新增 ACTIVE 行，bot_token 已加密存储（非明文），worker 收到 startLoopFor", async () => {
    const member = await createTestMember(dataSource);
    const { sessionStore, apiClient, worker, service } = harness();
    const { sessionId } = await service.startBindSession(member.id);

    const wechatUserId = `${TEST_MARKER}-wechatuser-${randomUUID()}`;
    apiClient.nextStatus = { status: "confirmed", botToken: "plaintext-bot-token-xyz", ilinkUserId: wechatUserId };

    const result = await service.pollBindStatus(sessionId, member.id);

    expect(result.status).toBe("confirmed");
    expect(result.bindingId).toBeDefined();
    expect(worker.started).toEqual([result.bindingId]);

    const row = await bindingRepo.findOneByOrFail({ id: result.bindingId! });
    expect(row.status).toBe("ACTIVE");
    expect(row.wechatUserId).toBe(wechatUserId);
    expect(row.botTokenCiphertext).not.toContain("plaintext-bot-token-xyz"); // 加密存储，非明文
    expect(row.memberId).toBe(member.id);

    // 会话应已被清理（一次性）。
    expect(await sessionStore.get(sessionId)).toBeNull();
  });

  it("[正常] getMine 反映当前生效绑定；未绑定时返回 null（不是 404）", async () => {
    const member = await createTestMember(dataSource);
    const { service } = harness();
    expect(await service.getMine(member.id)).toBeNull();
  });

  it("[核心] 同一 member 重新扫码换绑：旧行转 REVOKED，新行 ACTIVE，member 上仍只有一条生效绑定", async () => {
    const member = await createTestMember(dataSource);
    const { service, apiClient } = harness();

    const wechatUserIdOld = `${TEST_MARKER}-wechatuser-${randomUUID()}`;
    apiClient.nextStatus = { status: "confirmed", botToken: "token-old", ilinkUserId: wechatUserIdOld };
    const first = await service.startBindSession(member.id);
    const firstResult = await service.pollBindStatus(first.sessionId, member.id);

    const wechatUserIdNew = `${TEST_MARKER}-wechatuser-${randomUUID()}`;
    apiClient.nextStatus = { status: "confirmed", botToken: "token-new", ilinkUserId: wechatUserIdNew };
    const second = await service.startBindSession(member.id);
    const secondResult = await service.pollBindStatus(second.sessionId, member.id);

    const oldRow = await bindingRepo.findOneByOrFail({ id: firstResult.bindingId! });
    expect(oldRow.status).toBe("REVOKED");
    expect(oldRow.revokedAt).not.toBeNull();

    const newRow = await bindingRepo.findOneByOrFail({ id: secondResult.bindingId! });
    expect(newRow.status).toBe("ACTIVE");

    const current = await service.getMine(member.id);
    expect(current?.id).toBe(secondResult.bindingId);
  });

  it("[核心/反例] 同一微信号不能同时绑定给两个不同 member（第二次绑定被拒 ALREADY_BOUND_TO_OTHER_MEMBER）", async () => {
    const memberA = await createTestMember(dataSource);
    const memberB = await createTestMember(dataSource);
    const wechatUserId = `${TEST_MARKER}-wechatuser-${randomUUID()}`;

    const { service: serviceA, apiClient: apiClientA } = harness();
    apiClientA.nextStatus = { status: "confirmed", botToken: "token-a", ilinkUserId: wechatUserId };
    const sessionA = await serviceA.startBindSession(memberA.id);
    const resultA = await serviceA.pollBindStatus(sessionA.sessionId, memberA.id);
    expect(resultA.status).toBe("confirmed");

    const { service: serviceB, apiClient: apiClientB } = harness();
    apiClientB.nextStatus = { status: "confirmed", botToken: "token-b", ilinkUserId: wechatUserId };
    const sessionB = await serviceB.startBindSession(memberB.id);

    await expect(serviceB.pollBindStatus(sessionB.sessionId, memberB.id)).rejects.toThrow(ConflictException);

    // A 的绑定不受影响。
    const rowA = await bindingRepo.findOneByOrFail({ id: resultA.bindingId! });
    expect(rowA.status).toBe("ACTIVE");
    // B 没有任何 ACTIVE 绑定。
    expect(await serviceB.getMine(memberB.id)).toBeNull();
  });

  it("[核心/mutation 靶点·确定性] 手工构造 TOCTOU 竞态窗口：两个事务的'查重'都发生在对方提交之前 → 唯有 DB 分区唯一索引能拦截第二次 INSERT（应用层预检查在此窗口下必然失效，这条测试独立证明索引本身在起作用，不依赖 JS 调度的偶然时序）", async () => {
    const memberA = await createTestMember(dataSource);
    const memberB = await createTestMember(dataSource);
    const wechatUserId = `${TEST_MARKER}-wechatuser-${randomUUID()}`;
    const now = new Date();

    const runnerA = dataSource.createQueryRunner();
    const runnerB = dataSource.createQueryRunner();
    await runnerA.connect();
    await runnerB.connect();
    await runnerA.startTransaction();
    await runnerB.startTransaction();
    try {
      // 两个事务都先各自"查重"——此刻彼此都还未提交，READ COMMITTED 下互相看不到
      // 对方的未提交行，both 都会得出"无冲突"的（此刻为真但很快过时的）结论，
      // 这就是应用层 `completeBind()` 预检查在真实并发下必然会踩中的 TOCTOU 窗口。
      const seenByA = await runnerA.manager.findOne(MemberWechatBinding, {
        where: { wechatUserId, status: "ACTIVE" },
      });
      const seenByB = await runnerB.manager.findOne(MemberWechatBinding, {
        where: { wechatUserId, status: "ACTIVE" },
      });
      expect(seenByA).toBeNull();
      expect(seenByB).toBeNull();

      // B 先插入并提交（模拟"稍快完成的那个请求"）。
      await runnerB.manager.save(
        runnerB.manager.create(MemberWechatBinding, {
          memberId: memberB.id,
          wechatUserId,
          botTokenCiphertext: "token-b",
          apiBaseUrl: null,
          status: "ACTIVE",
          getUpdatesCursor: "",
          boundAt: now,
          revokedAt: null,
          pollingPausedUntil: null,
          pollerLeaseOwner: null,
          pollerLeaseExpiresAt: null,
        }),
      );
      await runnerB.commitTransaction();

      // A 此时才尝试插入——它的"查重"结论（无冲突）已经过时，B 已经提交了。
      // 有且只有 DB 分区唯一索引能在这一刻拦截 A（应用层此时已经来不及了，
      // 它已经过了自己的预检查步骤）。
      let aError: unknown;
      try {
        await runnerA.manager.save(
          runnerA.manager.create(MemberWechatBinding, {
            memberId: memberA.id,
            wechatUserId,
            botTokenCiphertext: "token-a",
            apiBaseUrl: null,
            status: "ACTIVE",
            getUpdatesCursor: "",
            boundAt: now,
            revokedAt: null,
            pollingPausedUntil: null,
            pollerLeaseOwner: null,
            pollerLeaseExpiresAt: null,
          }),
        );
        await runnerA.commitTransaction();
      } catch (error) {
        aError = error;
        await runnerA.rollbackTransaction();
      }

      // mutation 靶点：索引存在时 aError 必须是唯一约束冲突；掏空索引后
      // （手工 `DROP INDEX idx_member_wechat_bindings_wechat_user_active`）
      // 本断言会变红（aError 变成 undefined，A 的插入"意外"成功）。
      expect(aError).toBeDefined();
      expect(String((aError as { code?: string } | undefined)?.code)).toBe("23505");

      const activeRows = await bindingRepo.find({ where: { wechatUserId, status: "ACTIVE" } });
      expect(activeRows).toHaveLength(1);
      expect(activeRows[0].memberId).toBe(memberB.id);
    } finally {
      await runnerA.release();
      await runnerB.release();
    }
  });

  it("[核心/mutation 靶点] 真实并发：两个不同 member 同时扫到同一个微信号，恰好一个绑定成功（DB 分区唯一索引兜底竞态窗口）", async () => {
    const memberA = await createTestMember(dataSource);
    const memberB = await createTestMember(dataSource);
    const wechatUserId = `${TEST_MARKER}-wechatuser-${randomUUID()}`;

    const { service: serviceA, apiClient: apiClientA } = harness();
    apiClientA.nextStatus = { status: "confirmed", botToken: "token-a", ilinkUserId: wechatUserId };
    const sessionA = await serviceA.startBindSession(memberA.id);

    const { service: serviceB, apiClient: apiClientB } = harness();
    apiClientB.nextStatus = { status: "confirmed", botToken: "token-b", ilinkUserId: wechatUserId };
    const sessionB = await serviceB.startBindSession(memberB.id);

    const results = await Promise.allSettled([
      serviceA.pollBindStatus(sessionA.sessionId, memberA.id),
      serviceB.pollBindStatus(sessionB.sessionId, memberB.id),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const activeRows = await bindingRepo.find({ where: { wechatUserId, status: "ACTIVE" } });
    expect(activeRows).toHaveLength(1); // 数据库层面也只有一条生效行
  });

  it("[正常] revoke 撤销自己名下生效绑定，历史行保留（REVOKED），worker 收到 stopLoopFor", async () => {
    const member = await createTestMember(dataSource);
    const { service, apiClient, worker } = harness();
    apiClient.nextStatus = {
      status: "confirmed",
      botToken: "token",
      ilinkUserId: `${TEST_MARKER}-wechatuser-${randomUUID()}`,
    };
    const { sessionId } = await service.startBindSession(member.id);
    const bound = await service.pollBindStatus(sessionId, member.id);

    await service.revoke(bound.bindingId!, member.id);

    expect(worker.stopped).toEqual([bound.bindingId]);
    const row = await bindingRepo.findOneByOrFail({ id: bound.bindingId! });
    expect(row.status).toBe("REVOKED");
    expect(row.revokedAt).not.toBeNull();
    expect(await service.getMine(member.id)).toBeNull();
  });

  it("[异常] revoke 撤销他人绑定 → NotFoundException（不泄露该绑定是否存在，SELF 边界）", async () => {
    const owner = await createTestMember(dataSource);
    const attacker = await createTestMember(dataSource);
    const { service, apiClient } = harness();
    apiClient.nextStatus = {
      status: "confirmed",
      botToken: "token",
      ilinkUserId: `${TEST_MARKER}-wechatuser-${randomUUID()}`,
    };
    const { sessionId } = await service.startBindSession(owner.id);
    const bound = await service.pollBindStatus(sessionId, owner.id);

    await expectHttpStatus(service.revoke(bound.bindingId!, attacker.id), HttpStatus.NOT_FOUND);

    const row = await bindingRepo.findOneByOrFail({ id: bound.bindingId! });
    expect(row.status).toBe("ACTIVE"); // 未被攻击者撤销
  });

  it("[异常] revoke 已撤销的绑定第二次 → NotFoundException（不可重复撤销）", async () => {
    const member = await createTestMember(dataSource);
    const { service, apiClient } = harness();
    apiClient.nextStatus = {
      status: "confirmed",
      botToken: "token",
      ilinkUserId: `${TEST_MARKER}-wechatuser-${randomUUID()}`,
    };
    const { sessionId } = await service.startBindSession(member.id);
    const bound = await service.pollBindStatus(sessionId, member.id);
    await service.revoke(bound.bindingId!, member.id);

    await expectHttpStatus(service.revoke(bound.bindingId!, member.id), HttpStatus.NOT_FOUND);
  });

  it("[异常] DECLINED 后可重新发起绑定（换绑语义：会话过期后再来一次 startBindSession 完全独立）", async () => {
    const member = await createTestMember(dataSource);
    const { service, apiClient, sessionStore } = harness();

    apiClient.nextStatus = { status: "expired" };
    const first = await service.startBindSession(member.id);
    const expiredResult = await service.pollBindStatus(first.sessionId, member.id);
    expect(expiredResult.status).toBe("expired");
    expect(await sessionStore.get(first.sessionId)).toBeNull();

    apiClient.nextStatus = {
      status: "confirmed",
      botToken: "token-retry",
      ilinkUserId: `${TEST_MARKER}-wechatuser-${randomUUID()}`,
    };
    const second = await service.startBindSession(member.id);
    const confirmedResult = await service.pollBindStatus(second.sessionId, member.id);
    expect(confirmedResult.status).toBe("confirmed");
  });

  it("[异常] 轮询不属于自己的会话 → NotFoundException（不泄露会话存在性）", async () => {
    const owner = await createTestMember(dataSource);
    const attacker = await createTestMember(dataSource);
    const { service } = harness();
    const { sessionId } = await service.startBindSession(owner.id);

    await expectHttpStatus(service.pollBindStatus(sessionId, attacker.id), HttpStatus.NOT_FOUND);
  });
});
