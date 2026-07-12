import { spawnSync } from "node:child_process";
import path from "node:path";

describe("OpenAPI generator lifecycle", () => {
  it("write mode exits after writing the document instead of retaining AppModule handles", () => {
    const apiRoot = path.resolve(__dirname, "..", "..");
    const childEnv = { ...process.env };
    delete childEnv.FEISHU_APP_ID;
    delete childEnv.FEISHU_APP_SECRET;

    const result = spawnSync(process.execPath, [path.join(apiRoot, "scripts", "generate-openapi.js")], {
      cwd: apiRoot,
      env: childEnv,
      encoding: "utf8",
      timeout: 30_000,
    });

    expect({
      status: result.status,
      signal: result.signal,
      errorCode: result.error?.code,
      stderr: result.stderr,
    }).toEqual({
      status: 0,
      signal: null,
      errorCode: undefined,
      stderr: "",
    });
  });
});
