import { createApiClient } from "../../../../packages/api-client/src/index";

describe("typed API client base URL", () => {
  it("rejects an API-version path because generated operations already include /api/v1", () => {
    expect(() => createApiClient("https://api.example.test/api/v1")).toThrow(
      "baseUrl must be an origin without a path",
    );
  });

  it("joins an origin with a generated operation path exactly once", async () => {
    const fetchMock = jest.fn(async () => new Response(JSON.stringify({ data: [], meta: {} }), { status: 200 }));
    const client = createApiClient("https://api.example.test", { fetch: fetchMock as typeof fetch });

    await client.GET("/api/v1/announcements");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((fetchMock.mock.calls[0]?.[0] as Request).url).toBe("https://api.example.test/api/v1/announcements");
  });
});
