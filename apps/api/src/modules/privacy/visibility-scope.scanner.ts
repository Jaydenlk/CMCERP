// `VisibilityScopeScannerService` — 启动期扫描器，《任务卡》T04 禁止触碰
// 清单第2条落地："本任务需产出一个声明校验器（如自定义 Decorator +
// 编译期/启动期扫描），供后续任务强制使用，不是留待人工记忆检查"。
//
// 机制：应用启动（`onModuleInit`，全部模块装配完毕后跑一次）时，用
// `@nestjs/core` 的 `DiscoveryService` 枚举当前 Nest 应用内已注册的全部
// Controller，用 `MetadataScanner` 找出每个 Controller 原型上真正映射了
// HTTP 路由的方法（用 Nest 自己写入的 `PATH_METADATA` 判定，区别于普通
// 辅助方法），再用 `Reflector` 检查该方法是否贴过 `@VisibilityScope`。任一
// 路由方法缺失该 metadata，直接 `throw`，阻止应用启动——不区分测试/生产
// 环境，同一套逻辑（防止"生产环境才生效"这种打折扣的实现）。
//
// STOP 点已知豁免（《任务卡》T04 STOP 点）：`@VisibilityScope('PUBLIC')`
// 视为已声明，不触发本扫描器报错；豁免的是"报错"，不是"必须贴装饰器"这件
// 事本身——未贴任何装饰器（`scope === undefined`）永远触发报错。
import { Injectable, OnModuleInit } from "@nestjs/common";
import { PATH_METADATA } from "@nestjs/common/constants";
import { DiscoveryService, MetadataScanner, Reflector } from "@nestjs/core";
import { VISIBILITY_SCOPE_KEY } from "./decorators/visibility-scope.decorator";

export class MissingVisibilityScopeError extends Error {
  constructor(violations: readonly string[]) {
    super(
      `[privacy] 以下端点未声明 @VisibilityScope，按《数据模型》§16 判据禁止启动` +
        `（若确实无可见性范围概念，请显式标注 @VisibilityScope('PUBLIC')）：` +
        violations.join(", "),
    );
    this.name = "MissingVisibilityScopeError";
  }
}

@Injectable()
export class VisibilityScopeScannerService implements OnModuleInit {
  constructor(
    private readonly discoveryService: DiscoveryService,
    private readonly metadataScanner: MetadataScanner,
    private readonly reflector: Reflector,
  ) {}

  onModuleInit(): void {
    this.assertAllRoutesDeclareVisibilityScope();
  }

  /**
   * 独立导出为公开方法，便于测试直接调用（不必每次都经完整
   * `app.init()` 生命周期），行为与 `onModuleInit` 触发时完全一致。
   */
  assertAllRoutesDeclareVisibilityScope(): void {
    const violations = this.findViolations();
    if (violations.length > 0) {
      throw new MissingVisibilityScopeError(violations);
    }
  }

  private findViolations(): string[] {
    const violations: string[] = [];
    const controllers = this.discoveryService.getControllers();

    for (const wrapper of controllers) {
      const instance = wrapper.instance as object | undefined;
      if (!instance || !wrapper.metatype) continue;

      const prototype = Object.getPrototypeOf(instance) as object;
      const methodNames = this.metadataScanner.getAllMethodNames(prototype);

      for (const methodName of methodNames) {
        const handler = (prototype as Record<string, unknown>)[methodName];
        if (typeof handler !== "function") continue;

        const isHttpRoute = Reflect.hasMetadata(PATH_METADATA, handler);
        if (!isHttpRoute) continue;

        const scope = this.reflector.get(VISIBILITY_SCOPE_KEY, handler);
        if (scope === undefined) {
          violations.push(`${wrapper.metatype.name}.${methodName}`);
        }
      }
    }

    return violations;
  }
}
