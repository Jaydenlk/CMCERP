# CMC ERP（MediaHub）一页纸运维 Runbook

文档编号：波P⑨（docs/14 §4 波P A档）
适用范围：`docker-compose.prod.yml` 单机部署（单机 2C，docs/14 §59/§70 拍板基准）
生成基准：`docker-compose.prod.yml` + `Caddyfile` + `apps/api/scripts/migrate.js` + `apps/api/src/data-source.ts`（本 Runbook 命令逐条对照这些真实文件写出，不是凭空杜撰的通用模板）

约定：以下命令均在**仓库根目录**（含 `docker-compose.prod.yml` 的目录）执行，Windows 上用 PowerShell（禁 git-bash 跑 `docker build`，见 docs/15 §7）；`.env` 已就位于同目录（不提交，见 `.gitignore`）。

---

## 1. 启动

```powershell
# 首次启动（含镜像构建）——务必 PowerShell，不要 git-bash（会把路径转译坏 Next.js bundle 里的 API 地址）。
docker compose -f docker-compose.prod.yml build
docker compose -f docker-compose.prod.yml up -d

# 日常重启（镜像已存在，不需要重新 build）。
docker compose -f docker-compose.prod.yml up -d

# 只重启单个服务（例如改了 .env 里的通知类配置，只需重启 api）。
docker compose -f docker-compose.prod.yml restart api
```

启动顺序由 `depends_on: condition: service_healthy` 保证（postgres/redis 健康后才起 api，api 健康后才起三个前端与 reverse-proxy），不需要手工排序等待。

---

## 2. 状态

```powershell
# 容器级健康状态（STATUS 列应全部为 Up ... (healthy)）。
docker compose -f docker-compose.prod.yml ps

# 应用级健康探针（对应 apps/api/src/health/health.controller.ts，公开无鉴权）。
curl.exe -f http://localhost/health
# 预期响应：{"status":"ok"}

# 三个前端首页可达性（2xx/3xx 均视为存活，未登录重定向到 /login 属正常）。
curl.exe -sk -o NUL -w "%{http_code}\n" http://localhost/
curl.exe -sk -o NUL -w "%{http_code}\n" http://console.<你的域名>/
curl.exe -sk -o NUL -w "%{http_code}\n" http://m.<你的域名>/

# 查看某服务最近日志（日志已配置轮转，见 docker-compose.prod.yml logging.options，
# 单文件最大 20m/10m，最多保留 5/3 份，不会无限增长打满磁盘）。
docker compose -f docker-compose.prod.yml logs --tail=200 api
docker compose -f docker-compose.prod.yml logs -f api   # 持续跟踪

# 容器资源实际占用（对照 docker-compose.prod.yml 里声明的 cpus/memory 上限核对是否逼近）。
docker stats --no-stream
```

---

## 3. 备份

> 完整异机备份策略与恢复演练是波P①（需部署环境，见"波P 联调待办清单"），以下是**单机本地备份**的可执行命令，供日常/演练使用；异机同步（scp/rsync 到备份目标机）由波P①在用户在场时补齐并写入 cron。

```powershell
# --- PostgreSQL 全库备份（pg_dump，在宿主机跑，走 compose exec 进容器执行更省事，不需要宿主机装 pg 客户端）。
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
docker compose -f docker-compose.prod.yml exec -T postgres `
  pg_dump -U mediahub -d mediahub --format=custom --file=/tmp/backup.dump
docker compose -f docker-compose.prod.yml cp postgres:/tmp/backup.dump ".\backups\mediahub-$stamp.dump"

# --- 本地上传文件目录备份（UPLOAD_DIR，默认 ./uploads，见 .env.example；
#     这是 P-2b 拍板"本地磁盘+multer"方案下唯一的非数据库持久化状态，
#     必须与数据库备份同批次做，否则备份点之间的文件/记录会不一致）。
Compress-Archive -Path ".\uploads" -DestinationPath ".\backups\uploads-$stamp.zip" -Force

# --- Redis：BullMQ 队列状态是可重建的瞬时数据（AOF 只为防止进程重启丢失
#     排队中的 job，不是需要长期保存的业务数据），不纳入常规备份范围；
#     若需要保留 AOF 文件本身用于故障排查，可选做：
docker compose -f docker-compose.prod.yml exec -T redis redis-cli BGSAVE
docker compose -f docker-compose.prod.yml cp redis:/data/appendonlydir ".\backups\redis-aof-$stamp"
```

**备份验证**（每次备份后建议至少跑一次，防止"备份文件存在但损坏"）：

```powershell
docker compose -f docker-compose.prod.yml exec -T postgres `
  pg_restore --list /tmp/backup.dump | Select-Object -First 5
# 能列出 TOC 条目即证明 dump 文件结构完整，非损坏文件。
```

---

## 4. 恢复

> ⚠️ 恢复是不可逆操作，会覆盖目标库当前数据。生产环境执行前必须再三确认目标库/目标机，按 docs/15 §1 铁律9"删库/`--force`/部署等不可逆操作一律 STOP 等 leader"执行。以下命令用于**演练环境**或经确认的真实恢复场景。

```powershell
# --- 恢复到一个全新空库（演练/验证场景，不影响现网库）。
docker compose -f docker-compose.prod.yml exec -T postgres `
  psql -U mediahub -d postgres -c "CREATE DATABASE mediahub_restore_drill"
docker compose -f docker-compose.prod.yml cp ".\backups\mediahub-<时间戳>.dump" postgres:/tmp/restore.dump
docker compose -f docker-compose.prod.yml exec -T postgres `
  pg_restore -U mediahub -d mediahub_restore_drill --no-owner /tmp/restore.dump

# --- 核心记录可查验证（演练判据：恢复→迁移已跑过→核心表有数据且行数合理）。
docker compose -f docker-compose.prod.yml exec -T postgres `
  psql -U mediahub -d mediahub_restore_drill -c "SELECT count(*) FROM members; SELECT count(*) FROM tasks;"

# --- 恢复上传文件目录（与数据库恢复同批次，保证 UploadedFile.objectKey 在
#     数据库里的记录和磁盘上的实际文件一一对应，不出现有记录无文件/有文件
#     无记录的孤儿态）。
Expand-Archive -Path ".\backups\uploads-<时间戳>.zip" -DestinationPath ".\uploads-restore-drill" -Force

# --- 演练完成后清理（不要在真实恢复场景后误删）。
docker compose -f docker-compose.prod.yml exec -T postgres `
  psql -U mediahub -d postgres -c "DROP DATABASE mediahub_restore_drill"
```

**真实生产恢复**（替换现网库，非演练）：把上面 `mediahub_restore_drill` 换成真实库名前，必须先 `docker compose -f docker-compose.prod.yml down api`（停应用避免恢复过程中有新写入）、备份"恢复前状态"（双重保险）、恢复后按"发布/回退演练"（波P②，见联调清单）验证一遍再 `up -d api`。

---

## 5. 回滚

```powershell
# --- 应用版本回滚（固定旧镜像 tag，需在构建时打好版本标签，如
#     docker compose -f docker-compose.prod.yml build 前先 git checkout <上一个稳定 tag>）。
git log --oneline -10                       # 找到上一个已验证稳定的提交
git checkout <上一个稳定提交或 tag>
docker compose -f docker-compose.prod.yml build
docker compose -f docker-compose.prod.yml up -d

# --- 数据库迁移回滚（单步 revert，见 apps/api/scripts/migrate.js；
#     danger：down() 必须严格逆序，见 docs/15 §4，禁止跳跃式回滚多步再
#     手工修补，一步步来）。
docker compose -f docker-compose.prod.yml exec -T api `
  node apps/api/scripts/migrate.js revert
docker compose -f docker-compose.prod.yml exec -T api `
  node apps/api/scripts/migrate.js show
# show 命令核对回滚后的迁移列表状态与预期一致。

# --- 回滚后必做：真实登录冒烟（docs/15 §7"部署后必做真实登录冒烟"）。
curl.exe -f http://localhost/health
# 再走一次真实浏览器登录，确认核心页面渲染正常、无 500。
```

完整的"发布→迁移成功但新版启动失败→回退"场景演练是波P②（需部署环境固定旧镜像），本节只提供演练时会用到的原子命令。

---

## 6. 查失败队列

```powershell
# --- TaskSync Outbox（飞书文档/Bitable 三方同步）失败/重试中的记录（PostgreSQL
#     是本队列的权威结算存储，见 apps/api/test/task-sync-outbox-worker.spec.ts；
#     此表随时可查，与下方 "TaskSyncWorkerModule 是否已装配" 无关）。
docker compose -f docker-compose.prod.yml exec -T postgres psql -U mediahub -d mediahub -c "
  SELECT id, \"bindingId\", status, attempts, \"lastErrorSummary\", \"lastErrorKind\", \"nextAttemptAt\", \"updatedAt\"
  FROM sync_outbox
  WHERE status IN ('failed', 'retry_wait')
  ORDER BY \"updatedAt\" DESC
  LIMIT 50;
"

# --- TaskSync 未解决 incident（对账发现的持续性冲突/异常，见 docs/18）。
docker compose -f docker-compose.prod.yml exec -T postgres psql -U mediahub -d mediahub -c "
  SELECT id, \"incidentKey\", type, severity, status, \"bindingId\", summary, \"firstSeenAt\", \"lastSeenAt\"
  FROM sync_incidents
  WHERE status != 'recovered'
  ORDER BY \"lastSeenAt\" DESC
  LIMIT 50;
"

# --- 通知投递失败记录（飞书 IM / Resend 邮件双通道降级链，见 notification/）。
docker compose -f docker-compose.prod.yml exec -T postgres psql -U mediahub -d mediahub -c "
  SELECT id, \"ruleId\", \"recipientMemberId\", channel, status, \"failureReason\", \"createdAt\"
  FROM notification_records
  WHERE status = 'failed'
  ORDER BY \"createdAt\" DESC
  LIMIT 50;
"

# --- G47 飞书 Wiki 创建结果未知（人工调和队列，knowledge_items.feishuSyncUnknownAt）。
#     背景：飞书 Wiki create 节点端点无服务端幂等键，listAllChildren 也无
#     读后写一致性 SLA（docs/20 第26/27行 VERIFIED）——worker 崩溃重放时若
#     "feishuNodeCreationStartedAt 已落但 feishuDocId 仍空"，客户端无法安全
#     判断飞书侧到底建没建，processor 不再猜、不再自动重建（两轮 sol 审计
#     判定"按标题探测找回"方案 FAIL 后的换设计结论），直接落
#     feishuSyncUnknownAt 并停止（apps/api/src/modules/knowledge/queue/
#     feishu-write.processor.ts FeishuSyncUnknownError）。以下查询列出全部
#     待人工确认的条目（本表随时可查，是本状态的唯一权威来源，不依赖 BullMQ
#     job 是否还留着）：
docker compose -f docker-compose.prod.yml exec -T postgres psql -U mediahub -d mediahub -c "
  SELECT id, title, \"feishuNodeCreationStartedAt\", \"feishuSyncUnknownAt\", \"createdByMemberId\"
  FROM knowledge_items
  WHERE \"feishuSyncUnknownAt\" IS NOT NULL
  ORDER BY \"feishuSyncUnknownAt\" ASC
  LIMIT 50;
"

#     调和步骤（人工判断，不由代码自动化——这正是换设计要达成的目的：宁可
#     多一步人工确认，也不允许客户端在不确定态下自己猜是否已经创建过）：
#     1. 用上面查到的 title 与 feishuNodeCreationStartedAt 时间戳，去飞书
#        Wiki 目标目录（FEISHU_WIKI_SPACE_ID / FEISHU_TASK_FOLDER_NODE_TOKEN，
#        见 .env）人工核对该时间点前后是否存在对应节点。
#     2a. 情形A——确认节点已创建：记下其 node token（obj_token），直接绑定，
#         不触发任何新建：
docker compose -f docker-compose.prod.yml exec -T postgres psql -U mediahub -d mediahub -c "
  UPDATE knowledge_items
  SET \"feishuDocId\" = '<人工核实到的 obj_token>', \"feishuSyncUnknownAt\" = NULL
  WHERE id = '<knowledge_item id>';
"
#     2b. 情形B——确认飞书侧确实没有创建过：先清空两个标记，让这一行回到
#         "从未尝试过"的初始态：
docker compose -f docker-compose.prod.yml exec -T postgres psql -U mediahub -d mediahub -c "
  UPDATE knowledge_items
  SET \"feishuNodeCreationStartedAt\" = NULL, \"feishuSyncUnknownAt\" = NULL
  WHERE id = '<knowledge_item id>';
"
#         再人工触发重建——该条目在 UNKNOWN 判定时对应的 BullMQ job
#         （jobId=knowledge_item id）通常仍以 failed 状态留在队列里（未配置
#         removeOnFail），用 BullMQ 官方 Job.retry() 让同一个 job 重新进入
#         waiting、被 Worker 按正常首次创建流程处理一次（这时标记已清空，
#         会真实调用一次 createNode，是人工确认"确实没建"后主动触发，不是
#         自动重建）：
docker compose -f docker-compose.prod.yml exec -T api node -e "
  const { Queue } = require('bullmq');
  (async () => {
    const queue = new Queue('feishu-writes', { connection: { url: process.env.REDIS_URL } });
    const job = await queue.getJob('<knowledge_item id>');
    if (!job) {
      console.error('未找到对应 job（可能已被清理）——需要联系开发手工处理，不在本流程覆盖范围');
      process.exitCode = 1;
    } else {
      await job.retry();
      console.log('已重新入队', job.id);
    }
    await queue.close();
  })();
"
#     已知局限（如实披露，不假装覆盖 100% 场景）：若原 job 已被 BullMQ 清理
#     （找不到），上面的重试脚本会报错退出，这种边界情况需要联系开发手工
#     处理（超出本 Runbook 自动化范围）。本节不建后台管理页面（KISS，人工
#     调和场景低频，SQL + 一次性脚本已足够，见 G47 换设计交付文档
#     DELIVERY-G47.md）。

# --- BullMQ 队列实时状态（Redis 层面）。
# feishu-writes 队列已在 AppModule 常驻装配（apps/api/src/modules/knowledge/
# knowledge.module.ts），生产环境键前缀固定为默认 "bull:"：
docker compose -f docker-compose.prod.yml exec -T redis redis-cli --scan --pattern "bull:feishu-writes:*" | Select-Object -First 20

# ⚠️ TaskSync Outbox 的 BullMQ 层（TaskSyncOutboxWorker/TaskSyncWorkerModule）
# 编号更正（2026-07-17，Task4F-S6 交付）：本节此前两处写"S5"，是 2026-07-16
# 核实时的旧编号；docs/18、docs/22-建成作战地图 已把"生产 composition，
# executor 挂 AppModule"这一步正式定为 **S6**（S5 另指夜间对账批量入口 cron，
# 与本节内容无关），本节改用 S6。
#
# 现状（S6 已交付，见 DELIVERY-4F-S6.md）：`app.module.ts` 已接线
# `buildProductionTaskSyncWorkerModule()`，由环境变量 `TASK_SYNC_WORKER_ENABLED`
# 门控——**缺省/任何非 "true" 值即关闭**（`resolveTaskSyncWorkerEnabled()`
# 拒绝式解析：非 true/false 直接抛错拒绝启动，不是静默当 false）。关闭时
# `TaskSyncWorkerModule` 完全不进入编译后的 DI 图，`TaskSyncOutboxWorker`/
# `TaskSyncOutboxQueue`/`TaskSyncFeishuExecutor` 均不会被构造，零飞书外呼；
# 生产环境默认部署（`.env`/`docker-compose.prod.yml` 均不设置该变量）就是
# 关闭态，需要运维显式设置为 "true" 并重启进程才会真正启用。
#
# bullPrefix 现已固定为 `"mediahub-task-sync"`（`task-sync-worker.constants.ts`
# `TASK_SYNC_WORKER_BULL_PREFIX`，非默认 "bull:" 前缀，理由见该文件头注释：
# 与 feishu-writes 队列的默认前缀区分命名空间，避免未来同一 Redis 被多环境
# 共享时发生 key 冲突）。装配好后确认实际队列状态：
docker compose -f docker-compose.prod.yml exec -T redis redis-cli --scan --pattern "mediahub-task-sync:*" | Select-Object -First 20

# 在开启该变量之前，"sync_outbox 表里 status=retry_wait 但迟迟不见处理"是
# 预期行为（默认关闭态下没有 worker 在跑，这不是故障）；开启步骤（须用户
# 在场联调，这是系统第一次真的向飞书发起写请求）见 DELIVERY-4F-S6.md
# "用户在场联调时的开启步骤"一节。

# --- Resend 邮件 webhook 签名校验失败（安全相关，非零命中需要排查是否遭遇伪造请求）。
docker compose -f docker-compose.prod.yml logs api | Select-String "resend-webhook"
```

---

## 附：宿主机 NTP（波P⑩）

时间同步对本系统的正确性有直接影响，不是可选项：

- `TaskSyncOutboxWorker` 的租约（`leaseUntil`）、重试延迟（`nextAttemptAt`）、幂等窗口全部基于 PostgreSQL `clock_timestamp()` 与宿主机系统时钟的相对关系（见 `apps/api/test/task-sync-outbox-worker.spec.ts` 大量 `clock_timestamp()` 用法）。
- JWT 过期校验（`JWT_EXPIRES_IN`）、`NOTIFICATION_QUIET_HOURS` 免打扰时段判断均依赖宿主机时钟准确。
- docs/15 §7 已记录"机器时钟本会话期间出现过跳变"的真实教训——时钟漂移会造成难以复现的间歇性故障（租约过早/过晚判定、免打扰窗口误判）。

**部署时必做**（Linux 宿主机，最终生产环境非本 Windows 开发机，命令供部署时对照执行）：

```bash
# 大多数现代 Linux 发行版默认已启用 systemd-timesyncd，先确认状态：
timedatectl status
# 期望看到 "System clock synchronized: yes" 与 "NTP service: active"。

# 若未启用：
sudo timedatectl set-ntp true

# 或使用 chrony（部分发行版默认用它而非 timesyncd）：
sudo apt-get install -y chrony   # Debian/Ubuntu；其余发行版用对应包管理器
sudo systemctl enable --now chronyd
chronyc tracking   # 核对 System time 偏移量在毫秒级
```

容器内部时区/时钟继承自宿主机内核时钟（Docker 容器不虚拟化时钟，`docker-compose.prod.yml` 未做任何时钟隔离配置），只要宿主机 NTP 同步正确，容器内应用看到的时间即为准确时间，不需要额外在容器内配置 NTP 客户端。

## 附：容器 restart policy（波P⑩）

`docker-compose.prod.yml` 全部七个服务均已配置 `restart: always`（`docker-compose.yml` 本地开发版为 `restart: unless-stopped`，语义等价，唯一差别是显式 `docker stop` 后 `unless-stopped` 不会自动重启、`always` 会——生产要"进程崩溃后自愈"选 `always`，开发环境要"我手动停了就不要自己起来"选 `unless-stopped`，两个文件当前的选择已经是各自场景的正确值，不需要改动）。

配合健康检查（`healthcheck` 块，postgres/redis/api/三前端均已配置）与 `depends_on: condition: service_healthy`，容器崩溃后 Docker daemon 自动拉起，下游服务的 `depends_on` 保证不会在上游服务未就绪时提前接流量。
