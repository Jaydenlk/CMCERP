import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

describe("OpenAPI generator lifecycle", () => {
  it.each([
    ["an unknown mode", ["chekc", "--output", "<output>"]],
    ["a missing mode", ["--output", "<output>"]],
    ["a repeated output option", ["write", "--output", "<output>", "--output", "<output>"]],
  ])("fails closed for %s without writing output", (_scenario, argv) => {
    const apiRoot = path.resolve(__dirname, "..", "..");
    const trackedOutput = path.join(apiRoot, "openapi.json");
    const trackedBefore = readFileSync(trackedOutput, "utf8");
    const tempDirectory = mkdtempSync(path.join(os.tmpdir(), "mediahub-openapi-invalid-cli-"));
    const isolatedOutput = path.join(tempDirectory, "openapi.json");
    const args = argv.map((arg) => (arg === "<output>" ? isolatedOutput : arg));

    try {
      const result = spawnSync(
        process.execPath,
        [path.join(apiRoot, "scripts", "generate-openapi.js"), ...args],
        { cwd: apiRoot, encoding: "utf8", timeout: 30_000 },
      );

      expect({
        status: result.status,
        isolatedOutputExists: existsSync(isolatedOutput),
        trackedOutputUnchanged: readFileSync(trackedOutput, "utf8") === trackedBefore,
      }).toEqual({
        status: 2,
        isolatedOutputExists: false,
        trackedOutputUnchanged: true,
      });
    } finally {
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  it("writes to an isolated output and exits naturally after closing AppModule resources", () => {
    const apiRoot = path.resolve(__dirname, "..", "..");
    const trackedOutput = path.join(apiRoot, "openapi.json");
    const trackedBefore = readFileSync(trackedOutput, "utf8");
    const tempDirectory = mkdtempSync(path.join(os.tmpdir(), "mediahub-openapi-"));
    const isolatedOutput = path.join(tempDirectory, "openapi.json");
    const childEnv = { ...process.env };
    delete childEnv.FEISHU_APP_ID;
    delete childEnv.FEISHU_APP_SECRET;

    try {
      const result = spawnSync(
        process.execPath,
        [path.join(apiRoot, "scripts", "generate-openapi.js"), "write", "--output", isolatedOutput],
        {
          cwd: apiRoot,
          env: childEnv,
          encoding: "utf8",
          timeout: 30_000,
        },
      );

      expect({
        status: result.status,
        signal: result.signal,
        errorCode: result.error?.code,
        stderr: result.stderr,
        isolatedOutputExists: existsSync(isolatedOutput),
        trackedOutputUnchanged: readFileSync(trackedOutput, "utf8") === trackedBefore,
        usesForcedSuccessExit: readFileSync(path.join(apiRoot, "scripts", "generate-openapi.ts"), "utf8").includes(
          "process.exit(0)",
        ),
      }).toEqual({
        status: 0,
        signal: null,
        errorCode: undefined,
        stderr: expect.any(String),
        isolatedOutputExists: true,
        trackedOutputUnchanged: true,
        usesForcedSuccessExit: false,
      });
    } finally {
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  it("closes the Nest app when document generation throws", () => {
    const apiRoot = path.resolve(__dirname, "..", "..");
    const tempDirectory = mkdtempSync(path.join(os.tmpdir(), "mediahub-openapi-failure-"));
    const markerPath = path.join(tempDirectory, "closed");
    const preloadPath = path.join(tempDirectory, "force-document-failure.cjs");
    const childEnv = { ...process.env, K2_OPENAPI_CLOSE_MARKER: markerPath };
    delete childEnv.FEISHU_APP_ID;
    delete childEnv.FEISHU_APP_SECRET;

    writeFileSync(
      preloadPath,
      [
        "const fs = require('node:fs');",
        "const Module = require('node:module');",
        "const originalLoad = Module._load;",
        "Module._load = function(request, parent, isMain) {",
        "  const loaded = originalLoad.apply(this, arguments);",
        "  if (request === '@nestjs/core') {",
        "    return { ...loaded, NestFactory: { ...loaded.NestFactory, create: async () => ({",
        "      setGlobalPrefix() {},",
        "      close: async () => fs.writeFileSync(process.env.K2_OPENAPI_CLOSE_MARKER, 'closed'),",
        "    }) } };",
        "  }",
        "  if (request === '@nestjs/swagger') {",
        "    return { ...loaded, SwaggerModule: { ...loaded.SwaggerModule, createDocument() { throw new Error('forced document failure'); } } };",
        "  }",
        "  return loaded;",
        "};",
      ].join("\n"),
      "utf8",
    );

    try {
      const result = spawnSync(
        process.execPath,
        ["--require", preloadPath, path.join(apiRoot, "scripts", "generate-openapi.js"), "write", "--output", path.join(tempDirectory, "openapi.json")],
        {
          cwd: apiRoot,
          env: childEnv,
          encoding: "utf8",
          timeout: 30_000,
        },
      );

      expect({
        status: result.status,
        signal: result.signal,
        errorCode: result.error?.code,
        closeMarkerExists: existsSync(markerPath),
        stderr: result.stderr,
      }).toEqual({
        status: 1,
        signal: null,
        errorCode: undefined,
        closeMarkerExists: true,
        stderr: expect.stringContaining("forced document failure"),
      });
    } finally {
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });
});
