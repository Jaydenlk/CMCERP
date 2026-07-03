// `retention-config-seed.spec.ts` — 覆盖 `RetentionConfigSeedService`
// （TASM 任务交付内容第2条"DataRetentionConfig 种子默认值处理策略"）三个
// 分支：①缺失时按 `.env` 值 seed；②`.env` 缺失/非法时按兜底默认值 seed；
// ③已存在时不重复插入/不覆盖（"首次 seed，后续以库内当前值为准"语义）。
import "reflect-metadata";
import { Test } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import {
  FakeDataRetentionConfigRepo,
  FakePrivacyDb,
} from "./test-support/fake-privacy-db";
import { DataRetentionConfig } from "./entities/data-retention-config.entity";
import {
  FALLBACK_TIMETABLE_RETENTION_DAYS,
  RetentionConfigSeedService,
} from "./retention-config-seed.service";

async function buildService(
  db: FakePrivacyDb,
): Promise<RetentionConfigSeedService> {
  const moduleRef = await Test.createTestingModule({
    providers: [
      RetentionConfigSeedService,
      {
        provide: getRepositoryToken(DataRetentionConfig),
        useValue: new FakeDataRetentionConfigRepo(db),
      },
    ],
  }).compile();

  return moduleRef.get(RetentionConfigSeedService);
}

describe("RetentionConfigSeedService", () => {
  const originalEnv = process.env.DATA_RETENTION_DAYS_TIMETABLE;

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.DATA_RETENTION_DAYS_TIMETABLE;
    } else {
      process.env.DATA_RETENTION_DAYS_TIMETABLE = originalEnv;
    }
  });

  it("[seed-1] 缺失时按 .env 值 seed 一行 timetable 默认配置", async () => {
    process.env.DATA_RETENTION_DAYS_TIMETABLE = "120";
    const db = new FakePrivacyDb();
    const service = await buildService(db);

    await service.ensureTimetableDefault();

    expect(db.dataRetentionConfigs).toHaveLength(1);
    const [row] = db.dataRetentionConfigs;
    expect(row?.dataCategory).toBe("timetable");
    expect(row?.retentionDays).toBe(120);
    expect(row?.cleanupAction).toBe("anonymize");
  });

  it("[seed-2] .env 缺失/非法时使用兜底默认值（90 天）", async () => {
    delete process.env.DATA_RETENTION_DAYS_TIMETABLE;
    const db = new FakePrivacyDb();
    const service = await buildService(db);

    await service.ensureTimetableDefault();

    expect(db.dataRetentionConfigs).toHaveLength(1);
    expect(db.dataRetentionConfigs[0]?.retentionDays).toBe(
      FALLBACK_TIMETABLE_RETENTION_DAYS,
    );
  });

  it("[seed-2b] .env 值为非正数时视为非法，回退兜底默认值", async () => {
    process.env.DATA_RETENTION_DAYS_TIMETABLE = "-5";
    const db = new FakePrivacyDb();
    const service = await buildService(db);

    await service.ensureTimetableDefault();

    expect(db.dataRetentionConfigs[0]?.retentionDays).toBe(
      FALLBACK_TIMETABLE_RETENTION_DAYS,
    );
  });

  it("[seed-3] 已存在 timetable 行时不重复插入、不覆盖已有值", async () => {
    process.env.DATA_RETENTION_DAYS_TIMETABLE = "999";
    const db = new FakePrivacyDb();
    db.dataRetentionConfigs.push({
      id: "existing-row",
      dataCategory: "timetable",
      retentionDays: 30,
      cleanupAction: "anonymize",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const service = await buildService(db);

    await service.ensureTimetableDefault();

    expect(db.dataRetentionConfigs).toHaveLength(1);
    expect(db.dataRetentionConfigs[0]?.retentionDays).toBe(30);
  });
});
