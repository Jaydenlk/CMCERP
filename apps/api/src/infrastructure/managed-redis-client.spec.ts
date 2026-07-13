import "../load-env";
import { Test } from "@nestjs/testing";
import { ManagedRedisClient } from "./managed-redis-client";

describe("ManagedRedisClient", () => {
  it("disconnects its Redis socket when the Nest module closes", async () => {
    const client = new ManagedRedisClient(process.env.REDIS_URL ?? "redis://localhost:6379");
    const destroySpy = jest.spyOn(client, "onModuleDestroy");
    const moduleRef = await Test.createTestingModule({
      providers: [{ provide: ManagedRedisClient, useFactory: () => client }],
    }).compile();

    await client.ping();
    expect(client.status).toBe("ready");
    const disconnected = new Promise<void>((resolve) => client.once("end", resolve));

    await moduleRef.close();
    await disconnected;

    expect(destroySpy).toHaveBeenCalledTimes(1);
    expect(client.status).toBe("end");
  });
});
