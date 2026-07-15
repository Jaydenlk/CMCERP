import { Module } from "@nestjs/common";
import { ManagedRedisClient } from "../../infrastructure/managed-redis-client";
import { PUBLIC_PROJECTION_READER, PUBLIC_REDIS_CLIENT } from "./public.constants";
import { PublicController } from "./public.controller";
import { TypeOrmPublicProjectionReader } from "./public-query.reader";
import { PublicRateLimiter } from "./public-rate-limiter.service";
import { PublicService } from "./public.service";

@Module({
  controllers: [PublicController],
  providers: [
    PublicService,
    PublicRateLimiter,
    TypeOrmPublicProjectionReader,
    {
      provide: PUBLIC_PROJECTION_READER,
      useExisting: TypeOrmPublicProjectionReader,
    },
    {
      provide: PUBLIC_REDIS_CLIENT,
      useFactory: () => new ManagedRedisClient(process.env.REDIS_URL ?? "redis://localhost:6379"),
    },
  ],
})
export class PublicModule {}
