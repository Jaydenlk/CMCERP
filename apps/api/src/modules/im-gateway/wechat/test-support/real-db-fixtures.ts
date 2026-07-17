// 真实 Postgres 测试夹具 — W1 质量红线"真实场景测试：真PG；绑定唯一性…
// 并发轮询防护"要求真实并发调用，不接受用 mock 假装验证过并发（同
// `notification/announcement-delivery/test-support/real-db-fixtures.ts` 既有
// 先例）。直连 `DATABASE_URL` 指向的开发库，唯一实体注册源 `ALL_ENTITIES`
// 已含 `MemberWechatBinding`，迁移 `1783450000000-create-member-wechat-binding`
// 已在该库执行。所有由本文件创建的行都带 `TEST_MARKER` 前缀，测试结束统一
// 清理，不影响该库既有数据。
import { randomUUID } from "node:crypto";
import { DataSource } from "typeorm";
import { ALL_ENTITIES } from "../../../../entities";

export const TEST_MARKER = "wechat-w1-spec";

let sharedDataSource: DataSource | undefined;

export async function getTestDataSource(): Promise<DataSource> {
  if (sharedDataSource?.isInitialized) return sharedDataSource;
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error(
      "W1 real-PG spec 需要 DATABASE_URL：跑测试前用 env 注入（不得复制 .env 文件）",
    );
  }
  sharedDataSource = new DataSource({
    type: "postgres",
    url: databaseUrl,
    entities: [...ALL_ENTITIES],
    synchronize: false,
    logging: false,
  });
  await sharedDataSource.initialize();
  return sharedDataSource;
}

export async function closeTestDataSource(): Promise<void> {
  if (sharedDataSource?.isInitialized) {
    await sharedDataSource.destroy();
  }
  sharedDataSource = undefined;
}

export interface TestMemberFixture {
  readonly id: string;
}

export async function createTestMember(dataSource: DataSource): Promise<TestMemberFixture> {
  const suffix = randomUUID().slice(0, 8);
  const id = randomUUID();
  await dataSource.query(
    `INSERT INTO "members" (
       "id", "name", "studentId", "grade", "phone", "department", "baseRole", "status", "authProvider"
     ) VALUES ($1::uuid, $2, $3, '2026', $4, 'photo', 'staff', 'active', 'invite_code')`,
    [id, `${TEST_MARKER}-member-${suffix}`, `${TEST_MARKER}-sid-${suffix}`, `139${suffix.slice(0, 8)}`],
  );
  return { id };
}

/** 清理本文件创建的全部测试数据（按 FK 依赖逆序）。 */
export async function cleanupTestData(dataSource: DataSource): Promise<void> {
  await dataSource.query(
    `DELETE FROM "member_wechat_bindings" WHERE "wechatUserId" LIKE $1`,
    [`${TEST_MARKER}-%`],
  );
  await dataSource.query(`DELETE FROM "members" WHERE "name" LIKE $1`, [`${TEST_MARKER}-%`]);
}
