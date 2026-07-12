import type { OnModuleDestroy } from "@nestjs/common";
import Redis from "ioredis";

/** Redis client whose socket is owned by the Nest module lifecycle. */
export class ManagedRedisClient extends Redis implements OnModuleDestroy {
  onModuleDestroy(): void {
    this.disconnect();
  }
}
