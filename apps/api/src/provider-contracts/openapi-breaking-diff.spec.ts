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

  function runProbe(
    mutate: (document: OpenAPIObject) => void,
    arrange?: (document: OpenAPIObject) => void,
  ): ReturnType<typeof spawnSync> {
    const oldPath = path.join(tempDir, "old.json");
    const newPath = path.join(tempDir, "new.json");
    const original = readFileSync(baselinePath, "utf8");
    const baseline = JSON.parse(original) as OpenAPIObject;
    const changed = JSON.parse(original) as OpenAPIObject;
    arrange?.(baseline);
    arrange?.(changed);
    mutate(changed);
    writeFileSync(oldPath, `${JSON.stringify(baseline, null, 2)}\n`, "utf8");
    writeFileSync(newPath, `${JSON.stringify(changed, null, 2)}\n`, "utf8");
    return spawnSync(process.execPath, [diffScript, "--old", oldPath, "--new", newPath], {
      cwd: apiRoot,
      encoding: "utf8",
      timeout: 10_000,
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

  function addRecursiveCombinationProbe(document: OpenAPIObject): void {
    if (!document.components?.schemas) throw new Error("OpenAPI components missing");
    document.components.schemas.RecursiveNode = {
      allOf: [
        {
          type: "object",
          properties: {
            label: { type: "string", enum: ["alpha", "beta"] },
            next: { $ref: "#/components/schemas/RecursiveNode" },
          },
        },
      ],
    };
    document.components.schemas.RecursiveEnvelope = {
      oneOf: [
        {
          type: "object",
          properties: {
            data: {
              type: "array",
              items: {
                anyOf: [
                  { $ref: "#/components/schemas/RecursiveNode" },
                  { type: "string" },
                ],
              },
            },
          },
        },
      ],
    };
    document.paths["/recursive-probe"] = {
      get: {
        responses: {
          "200": {
            description: "recursive probe",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/RecursiveEnvelope" },
              },
            },
          },
        },
      },
    };
  }

  function recursiveNodeObjectSchema(document: OpenAPIObject): SchemaObject {
    const node = componentSchema(document, "RecursiveNode");
    const objectBranch = node.allOf?.[0];
    if (!objectBranch || "$ref" in objectBranch || !objectBranch.properties) {
      throw new Error("RecursiveNode object branch missing");
    }
    return objectBranch;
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

  it("blocks a type change through arrays and combination schemas", () => {
    const result = runProbe((document) => {
      const objectBranch = recursiveNodeObjectSchema(document);
      objectBranch.properties.label = { type: "number" };
    }, addRecursiveCombinationProbe);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "GET /recursive-probe response[200].oneOf[0].data[].anyOf[0].allOf[0].label: 类型变化",
    );
  });

  it("does not hang on unchanged circular references", () => {
    const result = runProbe(() => undefined, addRecursiveCombinationProbe);

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("未检测到破坏性契约变更");
  });

  it("blocks optional to required through recursive schema branches", () => {
    const result = runProbe((document) => {
      recursiveNodeObjectSchema(document).required = ["label"];
    }, addRecursiveCombinationProbe);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "GET /recursive-probe response[200].oneOf[0].data[].anyOf[0].allOf[0].label: optional → required",
    );
  });

  it("blocks enum value deletion through recursive schema branches", () => {
    const result = runProbe((document) => {
      const label = recursiveNodeObjectSchema(document).properties?.label;
      if (!label || "$ref" in label) throw new Error("RecursiveNode label schema missing");
      label.enum = ["alpha"];
    }, addRecursiveCombinationProbe);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'GET /recursive-probe response[200].oneOf[0].data[].anyOf[0].allOf[0].label: 删除枚举值 "beta"',
    );
  });
});
