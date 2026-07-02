// auth 模块内部 DI token 与固定参数集中登记处，避免散落各文件的字符串魔法值。
export const REDIS_CLIENT = "AUTH_REDIS_CLIENT";
export const FEISHU_HTTP_CLIENT = "AUTH_FEISHU_HTTP_CLIENT";
export const JWT_SECRET_TOKEN = "AUTH_JWT_SECRET";

/**
 * JWT 会话有效期。PRD/《架构》/《接口》均未对该数值给出明文规定
 * （已核对 `PRD §2.5`、`《架构》§1.1/§7`、`《接口》§2.1` 三处，均无登记），
 * 按 KISS 原则取一个适合日常办公场景的默认值，非"待用户复核"的阻断项——
 * 纯会话时长参数，用户可随时通过环境变量之外的后续任务调整，不影响
 * 本任务红线判据。
 */
export const JWT_EXPIRES_IN = "12h";

/** 邀请码/失败登录/黑名单等 Redis key 均加此前缀，避免与其他模块 key 冲突 */
export const REDIS_KEY_PREFIX = "auth:";

/** 登录失败限流窗口（《接口》§2.1 `POST /auth/login` 异常测试要点：连续5次错误密码） */
export const LOGIN_FAIL_MAX_ATTEMPTS = 5;
export const LOGIN_FAIL_WINDOW_SECONDS = 10 * 60;

/** OAuth `state` 防 CSRF 一次性令牌有效期 */
export const OAUTH_STATE_TTL_SECONDS = 10 * 60;
