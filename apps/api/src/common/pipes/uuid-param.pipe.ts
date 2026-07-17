// `common/pipes/uuid-param.pipe.ts` — C-INPUT（docs/17 波C 表格"C-INPUT UUID
// 校验"行，修 GAP-C3-2）：全局 `:id` 形态路径参数的 UUID 格式校验管道。
//
// 背景（docs/30 §3 核实结论 + 本任务逐一核实）：本仓库全部业务实体主键均为
// `@PrimaryGeneratedColumn("uuid")`/`@PrimaryColumn({ type: "uuid" })`（见
// worktree 根 `DELIVERY-C-INPUT.md`"实体主键核实"节，逐个模块列出核实证据）。
// `@Param()` 取到的路径参数是裸字符串，不经过 `@Body()` DTO 走的
// `ValidationPipe`（该 pipe 的 `toValidate()` 对 `String` 原生类型直接跳过，
// 见 NestJS 源码），非法值（如 `"abc"`）此前会原样传入 service 层
// `repo.findOneBy({ id })`/`repo.findOne({ where: { id } })`，被 TypeORM 拼进
// SQL 交给 Postgres，触发 `22P02 invalid input syntax for type uuid`——该
// 错误未被本仓库任何异常过滤器转译，最终以 500 落地（属"请求格式本身不对"
// 的 400 语义，不是"记录不存在"的 404 语义，两者不可混淆）。
//
// 用法：`@Param("id", UuidParamPipe) id: string`（用法同 NestJS 内置
// `ParseUUIDPipe`，唯一区别是错误信封改用本仓统一的
// `{ error: { code, message } }` 形状——对齐 `dashboard.service.ts:150`/
// `recruitment.service.ts:354`/`announcement.service.ts:319` 三处既有
// `isUUID()` 手动校验的判定逻辑与错误码约定（`VALIDATION_FAILED` + 400），
// 不新造一套独立机制）。合法 UUID 但查无记录，仍由各 service 自身的
// `notFound()` 产出 404——本管道只管"格式对不对"，不改变"存在性判断"语义。
//
// 范围说明（任务卡"逐个核实实体主键类型，别一刀切"红线）：只用于路径参数
// 本身就是某个实体 UUID 主键的路由。以下路径参数经核实是业务枚举值（查
// 对应实体的非主键 `enum` 列，不是主键），不是 UUID，不适用本管道，各自已
// 有独立校验，本任务未触碰：
//   - `contribution.controller.ts` `PATCH weight-config/:dimension`
//     （`ContributionWeightConfig.dimension`，enum 列）
//   - `notification.controller.ts` `PATCH rules/:triggerEvent`
//     （`NOTIFICATION_TRIGGER_EVENTS` 白名单，controller 内联校验）
//   - `privacy.controller.ts` `PATCH retention-config/:dataCategory`
//     （`DataRetentionConfig.dataCategory`，enum 列）
import { ArgumentMetadata, HttpStatus, Injectable, PipeTransform } from "@nestjs/common";
import { isUUID } from "class-validator";
import { appHttpError } from "../../modules/auth/http-error.util";

@Injectable()
export class UuidParamPipe implements PipeTransform<string, string> {
  transform(value: string, metadata: ArgumentMetadata): string {
    if (!isUUID(value)) {
      const label = metadata.data ?? "id";
      throw appHttpError(
        HttpStatus.BAD_REQUEST,
        "VALIDATION_FAILED",
        `路径参数 ${label} 不是合法的 UUID 格式，检查一下再试`,
      );
    }
    return value;
  }
}
