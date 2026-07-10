# T42 privacy-sweep — GET 端点清单（侦察段产出物）

> 侦察方式：subagent 逐一读全部 controller（19 个 `*.controller.ts`），
> 提取每个 `@Get(...)` 方法的路由、`@VisibilityScope`、越权向量、期望行为。
> 权威交叉核对：《接口》§3 全部表格 GET 行 + 《数据模型》§16 可见性表。
>
> 运行期路由：测试用 `Test.createTestingModule({imports:[AppModule]})` +
> supertest，**不经 `main.ts`**，故 **无 `/api/v1` 全局前缀**，路径为裸路径。
> `health` 端点与 dingtalk/wecom/resend webhook 走签名校验、非 JWT+可见性
> 语义，**不属本 ST 越权扫描范围**（见下"排除项"）。

## 覆盖统计（复核定稿）
- 纳入扫描的 JWT+VisibilityScope GET 端点：**N=40**（分模块明细见下）
  - 全仓 controller `@Get` 合计 42，减 `/health`（运维探针）+
    `GET /webhooks/wecom/events`（企微 echostr 签名入站、非 JWT）= 40。
  - ≥《接口》§3 全 GET 行 floor=39，无遗漏。
- 分模块：org 3、timetable 1、task 3、handoff 2、project 2、equipment 3、
  contribution 4、knowledge 3、dashboard 4、schedule 3、notification 3、
  recruitment 2、privacy 3、approval 1、auth 3（2 PUBLIC 冒烟 + 1 SELF `/auth/me`）。
  （早期估算曾写 42：把 task 记成 4、handoff 记成 3；实测 task 3 / handoff 2。）
- 精确清单以本套件 `privacy-sweep.spec.ts` 各模块 `describe`/`it` 为唯一事实源
  （代码即清单，避免文档漂移）；42 条 `it` = 40 端点（越权面大者拆常规+越权）
  + 2 条 DH+ 对照组。

## 排除项（非 ST 越权扫描范围，逐条给理由）
- `GET /health`：运维存活探针，非业务 API 契约（`main.ts` 亦 exclude 前缀）。
- dingtalk / wecom webhook GET（URL 验证 echostr 等）：走 IM 签名校验，
  非 JWT+VisibilityGuard 语义，属《接口》§5 webhook 而非 §3 REST。
- resend webhook：同上，签名校验入站。
- `GET /auth/feishu/authorize-url`、`GET /auth/feishu/callback`：`PUBLIC`
  可见性，无"他人数据"概念（未登录端点），不构成越权泄露面；仍可作为
  smoke（可选）。

## 真实产出：见 privacy-sweep.spec.ts 内 GET_ENDPOINTS 常量
（含每端点：path / 是否需登录 / 越权向量 / 期望 = 403 | 静默过滤空 | 全体可见）
