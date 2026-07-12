import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import type { OpenAPIObject, SchemaObject } from "@nestjs/swagger";

describe("K-1 OpenAPI breaking-diff probes", () => {
  const apiRoot = path.resolve(__dirname, "..", "..");
  const baselinePath = path.join(apiRoot, "openapi.json");
  const diffScript = path.join(apiRoot, "scripts", "openapi-breaking-diff.mjs");
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), "k2-openapi-breaking-"));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  function runProbe(mutate: (document: OpenAPIObject) => void): ReturnType<typeof spawnSync> {
    const oldPath = path.join(tempDir, "old.json");
    const newPath = path.join(tempDir, "new.json");
    const original = readFileSync(baselinePath, "utf8");
    const changed = JSON.parse(original) as OpenAPIObject;
    mutate(changed);
    writeFileSync(oldPath, original, "utf8");
    writeFileSync(newPath, `${JSON.stringify(changed, null, 2)}\n`, "utf8");
    return spawnSync(process.execPath, [diffScript, "--old", oldPath, "--new", newPath], {
      cwd: apiRoot,
      encoding: "utf8",
    });
  }

  function announcementCreateSchema(document: OpenAPIObject): SchemaObject {
    const schema = document.components?.schemas?.AnnouncementRevisionResponseDto;
    if (!schema || "$ref" in schema) {
      throw new Error("AnnouncementRevisionResponseDto schema missing from generated OpenAPI");
    }
    return schema;
  }

  function componentSchema(document: OpenAPIObject, name: string): SchemaObject {
    const schema = document.components?.schemas?.[name];
    if (!schema || "$ref" in schema) {
      throw new Error(`${name} schema missing from generated OpenAPI`);
    }
    return schema;
  }

  it("blocks deletion of a success response field", () => {
    const result = runProbe((document) => {
      const schema = announcementCreateSchema(document);
      delete schema.properties?.revision;
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("response[201].revision: 字段被删除");
  });

  it("blocks a success response field type change", () => {
    const result = runProbe((document) => {
      const schema = announcementCreateSchema(document);
      if (!schema.properties) throw new Error("Response properties missing");
      schema.properties.announcement = { type: "string" };
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("response[201].announcement: 类型变化");
  });

  it("blocks deletion of a field in a referenced response component", () => {
    const result = runProbe((document) => {
      const schema = componentSchema(document, "AnnouncementRecordDto");
      delete schema.properties?.version;
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("response[201].announcement.version: 字段被删除");
  });

  it("blocks a type change in a referenced response component", () => {
    const result = runProbe((document) => {
      const schema = componentSchema(document, "AnnouncementRevisionRecordDto");
      if (!schema.properties) throw new Error("Revision properties missing");
      schema.properties.title = { type: "number" };
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("response[201].revision.title: 类型变化");
  });
});
