# 完整 Compose 栈与离线运维

此目录提供 web/api/worker/scheduler/postgres/redis，外加一次性 migrate。根目录 compose.yaml 继续供本机开发进程使用。没有自动修改现有 Jenkinsfile、游戏工程或真实发布流程。

## Linux 一键部署

需要正在运行的 Docker Engine、支持 `--wait-timeout` 的 Compose 插件和构建镜像所需的网络。首次生成配置还需要 OpenSSL。[Docker Compose 安装说明](https://docs.docker.com/compose/install/linux/)

```bash
bash deploy/deploy.sh
```

首次运行生成权限为 `0600` 的 `.env.deploy`，构建镜像，启动完整栈，等待数据库迁移，再检查 Web 容器能否访问 API 的就绪接口。默认地址为 `http://127.0.0.1:8080`。

在 Linux 上可以再检查宿主机入口，预期返回 `{"status":"ready"}`。

```bash
curl --fail --silent --show-error http://127.0.0.1:8080/api/v1/health/ready
```

给 Mac Jenkins 接入时，首次执行下例，把地址和主机名换成实际值。

```bash
bash deploy/deploy.sh \
  --public-url https://192.168.1.20:8443 \
  --jenkins-host jenkins.example.com \
  --apk-download-hosts apk.example.com,cdn.example.com
```

- `--public-url` 填 Mac 可访问且信任证书的 HTTPS 入口。用现有网关或 Linux 上的 Nginx 转发到 `http://127.0.0.1:8080`，保留 Host/Origin。证书和网关由部署环境提供。
- `--jenkins-host` 只填 Jenkins `BUILD_URL` 的主机名。APK 下载白名单只填运维已核实的文件主机，重定向涉及的主机也要列出。空值关闭自动下载。
- `--port` 设定本机 Web 端口。若首次部署使用 `--port 18080`，HTTPS 网关也要回源到对应端口。

已有部署升级时，先备份，再执行 `bash deploy/deploy.sh`。脚本复用原配置和数据卷。要改地址、端口或白名单，先编辑 `.env.deploy` 再重跑。从本机试用切到 HTTPS 时，将 `APP_ENV` 改为 `production`，将 `PUBLIC_BASE_URL` 改为实际 HTTPS 地址，同时配置 Jenkins 主机和 APK 下载主机。

首次完成后按下文「管理员引导」创建账号和项目。[Jenkins Shell 接入说明](../integrations/jenkins/README.md)

## 手工启动

需要 Docker/Compose、构建网络及足够磁盘空间。复制 deploy/env.example 到仓库根 .env.deploy，在私有文件中填好配置；不能提交该文件、把密钥放在参数/日志中，或打印完整 compose config。APP_ENV=production 要求 PUBLIC_BASE_URL 为实际 HTTPS origin。DATABASE_URL 使用内置 postgres 主机、buildsize 用户/数据库，密码与 POSTGRES_PASSWORD 一致并按 URL 规则编码；SESSION_SECRET/TOKEN_HASH_PEPPER 至少各 32 字符且不同。TRUSTED_LINK_HOSTS 列出真实 Jenkins/安装页的精确主机。

```bash
make stack-build
make stack-up
```

默认唯一主机端口为 127.0.0.1:8080；API、数据库和 Redis 不发布主机端口。正式环境须由部署者配置真实 HTTPS 入口转发到该地址，保留 Host/Origin，允许最大 2 GiB 请求并匹配上传超时。当前没有配置公网 DNS、证书或真实域名。

只在本机试用时可将私有文件中的 APP_ENV 改为 development，PUBLIC_BASE_URL 改为 http://127.0.0.1:8080。该模式不代表生产 TLS 已验证。不要把开发模式开放到公网。

自动下载 APK 时，在 `.env.deploy` 添加 `APK_DOWNLOAD_HOSTS`，只列出运维已核实的外部 HTTPS 文件主机，逗号分隔，重定向涉及的主机也需列出。空值关闭此功能。API 和 Worker 要使用相同的 `SESSION_SECRET`，待下载链接由该密钥派生的独立密钥加密。IP 检查拒绝内网、本机和其他受限地址，运维可同时在 Worker 出口限制目标网络。更新时执行 `make stack-build && make stack-up`，Compose 会运行 `0007_apk_download` 迁移。

启动顺序为 PostgreSQL 健康 → migrate 成功 → API/Worker/scheduler → API ready → web。迁移失败或 secret 缺失会阻止启动，不能以健康检查 live 代替 ready。更新镜像后先备份，重新 stack-build/stack-up；现有卷不会被自动删除。

API/Worker 以 UID/GID 10001 运行，web 为 101；应用根文件系统只读、能力移除、禁止提权，Blob 使用独立共享持久卷。既有卷的所有权需管理员核对，不自动递归 chown 用户目录。P0 Worker 并发 1、CPU 上限 4、内存上限 2 GiB（不是已承诺的占用）；API/DB/Redis 有独立资源上限。

NGINX 禁用请求/响应缓冲，上传直接流到 API；SPA 路由回退、CSP/nosniff/禁止嵌框已启用。NGINX 覆盖客户端转发头，API 仅通过该私有网络信任代理；**不要为 API 另行发布端口**。多级 TLS 代理下，默认限流地址可能聚合到内层代理对端，真实客户端地址策略必须按部署拓扑验证，不得直接信任任意外部 X-Forwarded-For。

## AI 报告与问答

先备份，再执行数据库升级至 `0009_ai_settings`。Compose 的 migrate 会自动执行。升级保留旧设置，首次在页面保存前从部署环境读取以下两项。

- `BUILDSIZE_AI_MODEL` 是 OpenRouter 模型标识，本地联调使用 `deepseek/deepseek-v4-flash`。
- `BUILDSIZE_AI_API_KEY` 通过私有部署环境注入，避免输出完整 Compose 配置。两项同时配置后，默认对本实例所有项目启用并自动分析。

系统 AI 权限需要单独授予已有账号。以下示例使用已有的 admin，撤销时将 `grant-ai-admin` 换为 `revoke-ai-admin`。项目管理员不会自动获得此权限。

```bash
docker compose --env-file .env.deploy -p buildsize -f deploy/compose.yaml exec -T api buildsize-admin grant-ai-admin admin
```

刷新页面后进入「系统设置 → AI 配置」。使用公网 HTTPS 域名和默认 443 端口，填写基础路径（例如 `https://openrouter.ai/api/v1`）。服务自动追加 `/chat/completions`，要求支持 Bearer 认证及 JSON 对象响应。地址不得包含凭据、查询参数和片段。切换地址必须重新输入对应密钥。先点「测试连接」，用当前表单发送固定指令，可能产生少量费用。点击「保存配置」后新任务即时使用数据库配置，环境变量不再覆盖页面设置。

关闭自动分析仍可手动生成和提问。关闭 AI 后保留历史结果和实测证据。已发出的模型请求无法撤回，旧版本的排队任务会在执行时停止，必要时可手动重试。页面保存的密钥密文随数据库备份，恢复时需要原 SESSION_SECRET。更换该值后请在页面重新填写密钥。

Worker 通过 HTTPS 调用配置的 Chat Completions 接口。启用后会外发必要的文件与资源路径、大小、配置差异、匹配情况、提问和本人最近三次问答摘要。构建原件、源代码、下载地址和完整提交列表留在本地。先确认项目数据允许由所选服务处理。外部调用按供应商计费。

新比较异步生成，报告输入一致时可复用。手动重新分析会再次调用模型。问答先生成受限筛选条件再查询授权索引。生成结果格式或引用校验失败时允许再生成一次。单次请求超时 60 秒，响应最多 256 KiB。模型任务与构建分析共用队列，排队时可查看原始比较和本地证据。重投或超时存在重复计费可能。

AI_ACCESS 检查密钥、模型权限和余额，AI_SERVICE 检查出站 HTTPS 与服务状态，AI_RESPONSE 表示响应结构或证据校验失败。内容校验只能拦截部分错误，仍应回查来源。AI 任务失败不会改写构建、比较和质量门禁。个人问答与报告保存在数据库中并随数据库备份。

## 管理员引导

没有默认用户。进入当前完整栈创建账号，密码由终端交互输入：

```bash
docker compose --env-file .env.deploy -p buildsize -f deploy/compose.yaml exec api buildsize-admin create-user admin
docker compose --env-file .env.deploy -p buildsize -f deploy/compose.yaml exec api buildsize-admin create-project demo-game --name 游戏项目
docker compose --env-file .env.deploy -p buildsize -f deploy/compose.yaml exec api buildsize-admin grant admin demo-game --role admin
```

项目 token 按原管理 CLI 创建并立即放入 Jenkins 凭据管理器；不要归档其一次性 stdout。发布关联仍由原蒲公英流程提供安全最终结果。

## 清理：先计划、再复核应用

在项目总览打开「磁盘空间、规则与审计」。项目成员可以刷新磁盘占用，查看已登记文件的实际长度合计、APK、报告及其他产物。相同内容只计一次，已标记但仍在磁盘上的文件计入合计。缺失文件单独提示。数据库、临时目录、未登记文件和其他项目不计入。

管理员可选择两种清理范围。

- **仅清理旧 APK** 默认使用项目 APK 保留天数，可临时修改。只选择入库超过指定天数且已有分析的封存构建。保留各变体最新已分析的构建、固定基线、pin、活跃任务及其他构建仍在使用的文件。报告、分析结果和历史对比保留。
- **按保留策略清理** 使用运行配置，APK、JSON 报告、派生索引默认最早期限分别为 30、180、365 天。保护每次构建当前分析仍有效的原始产物，以及固定基线、pin、活跃任务和上传。当前修订、请求中修订和比较引用保护派生索引。此模式还会处理过期上传、无引用旧索引和已到期的删除标记。

先点「预览清理」，核对范围、受影响构建、待标记大小和本次删除大小。预览最多列出 20 个产物所属构建，数量包含全部匹配项。需要保留的构建可先从详情页设置 pin，再重新预览。**确认后，过期的原始文件立即无法下载或用于重新分析。** 新标记的文件仍占用空间，满 24 小时后需重新预览并确认，才会删除仍符合条件的文件。页面显示最早可复核时间。预览过期、保护状态或清理范围发生变化时，重新预览。详见 [ADR-010](../docs/adr/ADR-010-project-storage.md)。

自动删除默认关闭。管理员可在本机 uv 环境使用同一私有环境文件生成计划：

```bash
uv run --project backend --frozen --env-file .env.deploy python -m buildsize.ops retention --project demo-game --output .buildsize/retention-plan.json
uv run --project backend --frozen --env-file .env.deploy python -m buildsize.ops retention --project demo-game --plan .buildsize/retention-plan.json
```

完整栈的 postgres 主机仅能从容器访问，直接使用 scheduler 容器同一模块即可，先在终端设置私有 umask，不开放数据库端口：

```bash
umask 077
docker compose --env-file .env.deploy -p buildsize -f deploy/compose.yaml exec -T scheduler python -m buildsize.ops retention --project demo-game > .buildsize/retention-plan.json
docker compose --env-file .env.deploy -p buildsize -f deploy/compose.yaml exec -T scheduler python -m buildsize.ops retention --project demo-game --plan /dev/stdin < .buildsize/retention-plan.json
```

临时文件计划也可用同样的容器和 stdin 方式传入。应用计划前先实际审查其过期对象和保护列表。

应用会在项目锁中按原 as_of/配置重新计算全部引用、pin 和保护，并绑定规范存储根/卷身份；变化后拒绝旧计划，不能把旧计划套到另一份数据卷。引用只做过期标记；共享内容仍被其他引用或保护构建使用时保留。无活引用 Blob 先标记，至少 24 小时后生成新计划才可删除。保留墓碑、哈希、清单、已存指标；过期引用下载/重分析返回 410。原始文件不会被改写为新内容。

current/比较引用一直存在时，派生索引也不会按天数强删。无引用旧修订清理后明确 EXPIRED/unavailable，不以空条目比较。单项目清理最多 10,000 构建、100,000 Blob/修订，超限整体拒绝而非截断后误称完整。

临时半文件是独立全局操作：python -m buildsize.ops temps --output 私有计划，再用 temps --plan 同一文件。仅管理 .tmp 中规范普通 .part 文件，文件超过一天且超过上传期限、没有任何活跃上传租约才可清理；inode/mtime/长度和租约必须仍一致。软链接、未知文件名不删除。所有计划/应用都有审计。未登记为数据库 Blob 的正式文件不会被自动删除；应先核对来源，不直接对卷执行 find -delete/rm -rf。

UI 构建详情支持管理员 pin；不能恢复已过期产物。项目设置显示实际保留配置。管理员诊断为 GET /api/v1/projects/{key}/diagnostics，包含任务状态、排队年龄、已登记未删除 Blob 字节和过期引用数；它不是文件系统占用扫描。运维 CLI python -m buildsize.ops diagnostics 提供本机同类摘要。

## 备份与恢复

先暂停外部写入、停止应用，但保留 PostgreSQL/Redis：

```bash
make stack-stop
uv run --project backend --frozen python tools/stack_backup.py backup --project buildsize --env-file .env.deploy --directory .buildsize/backups/release-001
```

目录必须不存在。工具核对 API 连接与内置 PostgreSQL 一致，确认应用已停，再 pg_dump 和流式 Blob 打包；包含数据库、规范 Blob、清单和 SHA。备份目录权限 0700，不包含 .tmp、运行密钥或未登记垃圾。数据库与 Blob 必须一起恢复；SESSION_SECRET/TOKEN_HASH_PEPPER 等原私有配置另外加密保管，否则原 token/会话不可恢复。

恢复只支持**受信任的本工具备份**，校验哈希不等于验证来源。使用独立 Compose 项目和空数据库、空 Blob 卷；不得直接指向已有生产数据：

```bash
uv run --project backend --frozen python tools/stack_backup.py restore --project buildsize-recovery --env-file .env.deploy --directory .buildsize/backups/release-001
docker compose --env-file .env.deploy -p buildsize-recovery -f deploy/compose.yaml up -d --wait
```

现有目标不为空即失败，不提供 force 覆盖。恢复时逐文件校验规范键、数据库登记、长度和 SHA，拒绝目录穿越、链接、重复项，不 extractall。任何失败都保留失败状态，不把半恢复卷当成功；重新使用新的空卷检查。Redis 队列由数据库 outbox/lease 恢复，不把缓存快照当任务事实。

恢复后的检查必须包含 ready、实际登录、历史比较、授权下载、旧 token 和一次重分析。本机构建/恢复演练已覆盖这些步骤；真实业务数据、外部 TLS 和灾备目标仍需部署验收。

## 可复现验证

```bash
make stack-build
make stack-check
make benchmark
```

后二者只操作随机 bsi-stack-test-* 项目、私有随机凭据和临时卷，结束即清理，不启动常驻用户服务。没有浏览器时 stack-check 将生产浏览器项标为 NOT_VERIFIED，其他可验证步骤继续；本机实际 Chrome 已通过生产静态包/CSP/pin/保留说明。若执行失败，.buildsize/stack-failure.log 保留脱敏诊断。

benchmark 产生精确 500 MiB/20,000 ZIP 条目与 50,000 条 Unity JSON，经过真实上传、prefork Worker 和两种分页各 50 次测量。报告 .buildsize/performance.json，明确为合成夹具；不代表真实 Unity APK、独占 SSD 或生产 SLA。CPU、内存配额、VM 规格、执行进程 RSS/cgroup 峰值分别记录；它们不能相加。临时大夹具会清理，报告保留。

验收矩阵见 docs/validation/ACCEPTANCE_MATRIX.md，正式接入前核对所有 NOT_VERIFIED 项。

## Git 配置和补充历史证据

迁移至 `0010_git_settings` 后按[采集说明](../integrations/jenkins/README.md#在系统设置管理-git-采集)配置。新旧上报脚本均可上报构建，Git 开关和范围过滤需使用新版脚本。平台不托管 Git 凭据。

运维可在受信任的本地检出中，按两端完整提交 ID 生成符合 `schemas/git-changes.schema.json` 的报告。仅对已有基线且缺少差异的指定比较，使用标准输入传递，单份最多 4 MiB。

```bash
docker compose --env-file .env.deploy -p buildsize -f deploy/compose.yaml exec -T api \
  buildsize-admin supplement-git "$PROJECT_KEY" "$COMPARISON_ID" < git-changes.json
```

报告必须包含目标 run_id、基线构建 ID 和精确匹配的各仓库提交范围。重复导入同一份报告不新增记录，冲突拒绝覆盖。补充结果只对指定比较生效，随分析索引清理，不修改原始报告、门禁和已有 AI 结果，不自动调用模型。
