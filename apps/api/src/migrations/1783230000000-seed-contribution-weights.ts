// 手写迁移 — 贡献度四维权重默认值 seed（G2🔴，《总计划》§4 台账："G2 |
// ContributionWeightConfig 无 seed，缺维度权重时 leaderboard 抛错（上线即
// 炸）"）。
//
// 【任务卡 C-1 §1 逐字要求】"默认值先读 docs/04-数据模型.md §8.2，文档给了
// 就用文档值；没给量化值则四维等权并在报告披露（PRD §10 开放问题 3 已授权
// "先用默认值上线再调"）"。核对结果（详见交付报告"改动前三问"第1问）：
// `docs/04-数据模型.md` §8.2 `weightValue` 字段约束列原文"必填，默认值由
// 第一次上线时写入初值（PRD §10 开放问题 3：先用默认值上线再调）"——未给出
// 任何量化数值，故本迁移四维（difficulty/quality/timeliness/role）等权，
// 均取 1.0000（`ContributionWeightConfigSnapshot` 全 1 时 `computeWeightedScore()`
// 恒等于原始分，即"默认不加权"这一最保守的上线初态，`contribution-scoring.spec.ts`
// "全部权重为 1 时加权分等于原始分（默认权重上线场景，PRD §10 开放问题3）"
// 一条已固化此语义）。
//
// 幂等设计（任务卡"seed 不得覆盖已存在的运行时配置（幂等：仅当维度缺失时
// 插入）"逐字要求）：`up()` 对每个维度分别用
// `INSERT ... SELECT ... WHERE NOT EXISTS (SELECT 1 FROM
// contribution_weight_configs WHERE dimension = X)` ——只在该维度当前
// **零行**（完全缺失）时插入，任何已存在的运行时配置（无论是此前手工写入
// 还是 `PATCH /contribution/weight-config/:dimension` 产生的历史记录）都不
// 会被本迁移覆盖或新增行。
//
// `effectiveFrom` 锚点选 `1970-01-01T00:00:00.000Z`（Unix 纪元）而非当前
// 业务时间——这既保证本 seed 在任何回放时刻都"早于"一切真实业务权重变更
// （`pickEffectiveWeightSnapshot()` 取 `effectiveFrom<=asOf` 中最新一条，
// epoch 值确保只要后续有任何一次真实 `PATCH` 写入更新的 `effectiveFrom`，
// 该新纪录会覆盖 seed 生效），也让 `down()` 能用该 epoch 锚点安全定位「本
// 迁移插入的那些行」并只删除它们，不误删任何用户此后通过 PATCH 写入的历史
// 记录（真实业务 `effectiveFrom` 不会有 agent/用户手动填成 1970 年的可能，
// 与 `weightValue=1.0000` 双重匹配进一步收窄误删面）。
//
// down() 语义：删除"仍是 seed 原样、未被后续 PATCH 覆盖"的那些行——若运营
// 后来对某维度做过 PATCH（写入新纪录，不覆盖旧行，《数据模型》§8.2"写入新
// 记录而非覆盖历史"），seed 行本身仍完整保留在表内（原样未变），故
// down() 精确匹配 `effectiveFrom=epoch AND weightValue=1.0000` 删除的仍然
// 只是 seed 自己插入的行，不会误删 PATCH 产生的新纪录。
import { MigrationInterface, QueryRunner } from "typeorm";

const SEED_EFFECTIVE_FROM = "1970-01-01T00:00:00.000Z";
const SEED_WEIGHT_VALUE = "1.0000";
const DIMENSIONS = ["difficulty", "quality", "timeliness", "role"] as const;

export class SeedContributionWeights1783230000000 implements MigrationInterface {
  name = "SeedContributionWeights1783230000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const dimension of DIMENSIONS) {
      await queryRunner.query(
        `INSERT INTO "contribution_weight_configs" ("id", "dimension", "weightValue", "effectiveFrom", "createdAt", "updatedAt")
         SELECT gen_random_uuid(), $1::"public"."contribution_weight_dimension_enum", $2, $3::timestamptz, now(), now()
         WHERE NOT EXISTS (
           SELECT 1 FROM "contribution_weight_configs" WHERE "dimension" = $1::"public"."contribution_weight_dimension_enum"
         )`,
        [dimension, SEED_WEIGHT_VALUE, SEED_EFFECTIVE_FROM],
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 严格匹配 seed 特征（epoch 锚点 + 默认权重值），只删本迁移自己插入且
    // 此后未被覆盖/未新增历史记录抹平的那些行，见文件头"down() 语义"一节。
    await queryRunner.query(
      `DELETE FROM "contribution_weight_configs"
       WHERE "dimension" = ANY($1::"public"."contribution_weight_dimension_enum"[])
         AND "effectiveFrom" = $2::timestamptz
         AND "weightValue" = $3`,
      [DIMENSIONS as unknown as string[], SEED_EFFECTIVE_FROM, SEED_WEIGHT_VALUE],
    );
  }
}
