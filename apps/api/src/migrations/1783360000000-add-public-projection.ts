import { MigrationInterface, QueryRunner } from "typeorm";

/** PUB-1 D1/D2：只增加独立公开控制列及其查询索引，不改写既有状态或 revision 数据。 */
export class AddPublicProjection1783360000000 implements MigrationInterface {
  name = "AddPublicProjection1783360000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "announcements" ADD "publicVisible" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "projects" ADD "published" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `ALTER TABLE "projects" ADD "publicVisible" boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_announcements_public_projection" ON "announcements" ("status", "publicVisible", "publishedRevisionNumber")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_projects_public_projection" ON "projects" ("published", "publicVisible", "startAt")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "public"."idx_projects_public_projection"`);
    await queryRunner.query(`DROP INDEX "public"."idx_announcements_public_projection"`);
    await queryRunner.query(`ALTER TABLE "projects" DROP COLUMN "publicVisible"`);
    await queryRunner.query(`ALTER TABLE "projects" DROP COLUMN "published"`);
    await queryRunner.query(`ALTER TABLE "announcements" DROP COLUMN "publicVisible"`);
  }
}
