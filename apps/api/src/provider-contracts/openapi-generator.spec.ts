import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

describe("OpenAPI generator lifecycle", () => {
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
        stderr: "",
        isolatedOutputExists: true,
        trackedOutputUnchanged: true,
        usesForcedSuccessExit: false,
      });
    } finally {
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });
});
