import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

  function addCombinationEndpoint(
    document: OpenAPIObject,
    keyword: "oneOf" | "anyOf" | "allOf",
    branches: SchemaObject[],
  ): void {
    document.paths["/combination-probe"] = {
      get: {
        responses: {
          "200": {
            description: "combination probe",
            content: { "application/json": { schema: { [keyword]: branches } } },
          },
        },
      },
    };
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

  it.each(["oneOf", "anyOf", "allOf"] as const)(
    "does not report an equivalent %s branch reorder",
    (keyword) => {
      const result = runProbe(
        (document) => {
          const schema = document.paths["/combination-probe"]?.get?.responses?.["200"];
          if (!schema || "$ref" in schema) throw new Error("Combination response missing");
          const branches = schema.content?.["application/json"]?.schema;
          if (!branches || "$ref" in branches || !branches[keyword]) {
            throw new Error("Combination branches missing");
          }
          branches[keyword] = [...branches[keyword]].reverse();
        },
        (document) =>
          addCombinationEndpoint(document, keyword, [
            { type: "object", properties: { alpha: { type: "string" } } },
            { type: "object", properties: { beta: { type: "number" } } },
          ]),
      );

      expect(result.status).toBe(0);
      expect(result.stdout).toContain("未检测到破坏性契约变更");
    },
  );

  it("allows an additive anyOf branch", () => {
    const result = runProbe(
      (document) => {
        const response = document.paths["/combination-probe"]?.get?.responses?.["200"];
        if (!response || "$ref" in response) throw new Error("Combination response missing");
        const schema = response.content?.["application/json"]?.schema;
        if (!schema || "$ref" in schema || !schema.anyOf) throw new Error("anyOf missing");
        schema.anyOf.unshift({ type: "boolean" });
      },
      (document) => addCombinationEndpoint(document, "anyOf", [{ type: "string" }]),
    );

    expect(result.status).toBe(0);
  });

  it.each(["oneOf", "allOf"] as const)("blocks an additive %s branch", (keyword) => {
    const result = runProbe(
      (document) => {
        const response = document.paths["/combination-probe"]?.get?.responses?.["200"];
        if (!response || "$ref" in response) throw new Error("Combination response missing");
        const schema = response.content?.["application/json"]?.schema;
        if (!schema || "$ref" in schema || !schema[keyword]) throw new Error(`${keyword} missing`);
        schema[keyword].push({
          type: "object",
          required: ["requiredByNewBranch"],
          properties: { requiredByNewBranch: { type: "string" } },
        });
      },
      (document) => addCombinationEndpoint(document, keyword, [{ type: "object" }]),
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${keyword} 新增组合分支`);
  });

  it.each([
    ["201", "success"],
    ["400", "client error"],
  ])("blocks removal of response content for %s (%s)", (status) => {
    const result = runProbe(
      (document) => {
        const response = document.paths["/response-content-probe"]?.post?.responses?.[status];
        if (!response || "$ref" in response) throw new Error("Probe response missing");
        delete response.content;
      },
      (document) => {
        document.paths["/response-content-probe"] = {
          post: {
            responses: {
              [status]: {
                description: "response content probe",
                content: {
                  "application/json": {
                    schema: { type: "object", properties: { value: { type: "string" } } },
                  },
                },
              },
            },
          },
        };
      },
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`response[${status}]: application/json 响应 schema 被删除`);
  });

  it.each([
    ["--old", "only-old.json"],
    ["--new", "only-new.json"],
    ["--base-ref", "HEAD", "--old", "old.json", "--new", "new.json"],
    ["--base-ref"],
    ["--base-ref", "HEAD", "--base-ref", "HEAD"],
    ["--unknown"],
  ])("rejects invalid or ambiguous CLI arguments: %s", (...args) => {
    const result = spawnSync(process.execPath, [diffScript, ...args], {
      cwd: apiRoot,
      encoding: "utf8",
      timeout: 10_000,
    });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain("用法");
  });

  it("exposes explicit package scripts for generation, drift check, and PR breaking gate", () => {
    const manifest = JSON.parse(readFileSync(path.join(apiRoot, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };

    expect(manifest.scripts).toMatchObject({
      "openapi:generate": "node scripts/generate-openapi.js write",
      "openapi:check": "node scripts/generate-openapi.js check",
      "openapi:breaking": "node scripts/openapi-breaking-diff.mjs",
    });
  });

  it("accepts the conventional literal argument separator forwarded by pnpm", () => {
    const direct = spawnSync(process.execPath, [diffScript, "--base-ref", "HEAD"], {
      cwd: apiRoot,
      encoding: "utf8",
      timeout: 30_000,
    });
    const separated = spawnSync(process.execPath, [diffScript, "--", "--base-ref", "HEAD"], {
      cwd: apiRoot,
      encoding: "utf8",
      timeout: 30_000,
    });

    expect({
      directStatus: direct.status,
      separatedStatus: separated.status,
      separatedStdout: separated.stdout,
      separatedStderr: separated.stderr,
    }).toEqual({
      directStatus: 0,
      separatedStatus: 0,
      separatedStdout: direct.stdout,
      separatedStderr: direct.stderr,
    });
  });

  it("compares an explicitly supplied base ref with the committed PR head", () => {
    const repo = path.join(tempDir, "repo");
    const scriptDir = path.join(repo, "apps", "api", "scripts");
    const openapiPath = path.join(repo, "apps", "api", "openapi.json");
    mkdirSync(scriptDir, { recursive: true });
    cpSync(diffScript, path.join(scriptDir, "openapi-breaking-diff.mjs"));
    const runGit = (...args: string[]): string =>
      spawnSync("git", args, { cwd: repo, encoding: "utf8" }).stdout.trim();
    runGit("init");
    runGit("config", "user.email", "k2@example.invalid");
    runGit("config", "user.name", "K2 Contract Test");
    const baseline = JSON.parse(readFileSync(baselinePath, "utf8")) as OpenAPIObject;
    writeFileSync(openapiPath, `${JSON.stringify(baseline, null, 2)}\n`, "utf8");
    runGit("add", ".");
    runGit("commit", "-m", "baseline");
    const baseRef = runGit("rev-parse", "HEAD");
    const schema = componentSchema(baseline, "AnnouncementRecordDto");
    delete schema.properties?.version;
    writeFileSync(openapiPath, `${JSON.stringify(baseline, null, 2)}\n`, "utf8");
    runGit("add", ".");
    runGit("commit", "-m", "breaking PR head");

    const result = spawnSync(
      process.execPath,
      [path.join(scriptDir, "openapi-breaking-diff.mjs"), "--base-ref", baseRef],
      { cwd: repo, encoding: "utf8", timeout: 10_000 },
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("response[201].announcement.version: 字段被删除");
  });
});
