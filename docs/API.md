# M2–M5 API 使用约定

API 前缀为 `/api/v1`，交互式合同见运行服务的 `/docs` 和 `/openapi.json`。CI 使用项目 Bearer Token，浏览器使用 HttpOnly 会话。不要把凭据放入命令参数、URL 或日志；令牌在程序内从凭据环境注入请求头。

## 上传闭环

自动下载使用同一清单和上传接口。Jenkins 上传报告角色后，调用 `POST /builds/{id}/finalize-from-url`，请求体为 `{"download_url":"https://apk.example.com/path/game.apk"}`。同项目 `builds:submit` 权限和完整的 Unity 报告是必要条件，APK 角色仍提供原文件的长度和 SHA-256。返回 202 后，Worker 下载、校验、封存并分析，详情接口可查看状态。相同链接的并发请求复用原任务；任务失败后可提交更新后的链接重试。同一清单已封存时，旧请求返回同一任务。

下载目标由 `APK_DOWNLOAD_HOSTS` 限定。链接通过请求体传输，待下载时加密保存，在封存成功或任务最终失败后清除。响应、日志和既有回执均不包含链接。构建详情中的 `apk_download_pending` 表示当前任务等待后台取得 APK。

1. `POST /projects/{key}/builds`：JSON body 为 submission Schema；`Idempotency-Key` 必须等于该 run_id。新建 201，相同身份与清单重试 200，清单/身份冲突 409。
2. `PUT /builds/{id}/artifacts/{role}`：流式二进制 body；Content-Type 为 application/octet-stream，Content-Length 和 X-Content-SHA256 与清单一致。成功 201，已验证相同角色 200。失败不登记未验证半文件，客户端整文件重传。
3. `POST /builds/{id}/finalize`，body 为 `{}`：全部声明产物已验证后封存，并在同一数据库事务写入初始分析任务。成功/重试 202，不等待 Celery 完成。重复 finalize 不创建新修订或新任务。
4. `GET /builds/{id}`：查询 upload_state、analysis_state、当前/请求中的修订、覆盖与任务。任务列表支持 limit/offset，默认 50、最大 200，并返回 jobs_next_offset。

202 表示已接受，完整 ZIP CRC/解压校验由 Worker 完成。分析失败会保留稳定 error_code；没有旧成功结果时 result 为 null。缺失或部分成功的 Unity/Git 层可能使项目期望覆盖为 PARTIAL，不能把它解释为 ZIP 指标缺失。

分步提交复用上述接口。Jenkins Shell 先初始化包含最终 APK 摘要的完整清单，并上传报告角色。此时 `GET /builds/{id}` 中 APK 为 `pending`，构建仍为 `UPLOADING`。Linux 的 `complete-apk` 校验下载的 APK 后补传 `apk` 角色，再调用 finalize。两个阶段之间传递的 CLI 回执含蒲公英 `buildKey`，无需新增服务端下载接口或改变现有 API 合同。

服务端 report_url 保留 Web 路由约定；M5 页面尚未实现，当前通过上述 API 查询结果。所有 URL 来自 PUBLIC_BASE_URL；CI 来源链接必须在 TRUSTED_LINK_HOSTS 精确允许列表中且不含凭据。

## 查询与比较

| 接口 | 行为 |
|---|---|
| `GET /projects/{key}/builds` | 按构建完成时间列出历史，大小在尚未成功分析时为 null |
| `GET /builds/{id}/entries` | 条目分页；q 为字面路径搜索，sort 仅 path/compressed_bytes；revision_id 可固定翻页修订 |
| `GET /builds/{id}/artifacts/{role}/download` | 鉴权后流式下载，不返回存储路径 |
| `POST /comparisons` | body 含 base_build_id、target_build_id；需 UUID Idempotency-Key，返回 202/冻结 comparison_id |
| `GET /comparisons/{id}` | 双方分析修订、可比性、选择原因和物理指标 |
| `GET /comparisons/{id}/changes` | 服务端分页，默认排除 UNCHANGED。APK 层支持按 `category` 筛选，设置 `include_unchanged=true` 可同时查看未变条目，显式 `status` 优先。支持字面路径搜索和增量排序 |
| `POST /builds/{id}/reanalyze` | 管理员、空对象 body、新 UUID Idempotency-Key；相同键复用修订 |

列表 limit 默认 50、最大 200，offset 非负。changes 的 sort 仅 delta/absolute_delta/old_bytes/new_bytes。构建详情的 metadata 是有计数的有限预览；完整元数据应下载 build_meta 产物。目录和重复内容不会在详情中一次返回全部路径。

上传和重分析需要项目管理员或相应提交权限；CI token 不能执行管理员重分析。viewer 可读取已授权项目并创建派生比较，不能上传或修改原始构建。所有浏览器写操作需要正确 Origin 和 X-CSRF-Token；手动比较必须同时具备两端项目权限，并限制同项目。

重新分析排队时旧 current 继续可读；新修订全部成功后原子切换。失败保留旧结果。原 APK 已过期时重分析 410，已有索引仍可用于版本比较。没有基线返回 NO_BASELINE，delta_apk_bytes 为 null。跨兼容组比较仍可计算物理差异，但增长门禁 SKIPPED。

当前未接通规则 findings 和 Web 页面；未实现路由返回 404，不返回演示业务成功。CI 客户端与蒲公英关联见下文。

## 关键错误

错误均为 error.code/message/request_id/details；不回显凭据或完整非法请求内容。

| 状态 | 典型 code |
|---|---|
| 401 | UNAUTHENTICATED |
| 403 | CSRF_REJECTED |
| 404 | NOT_FOUND；不存在与无权限使用相同响应 |
| 409 | BUILD_IDENTITY_CONFLICT、ARTIFACTS_INCOMPLETE、UPLOAD_STATE_CONFLICT、ANALYSIS_NOT_AVAILABLE、DISTRIBUTION_CONFLICT |
| 410 | BLOB_UNAVAILABLE |
| 411 / 415 | CONTENT_LENGTH_REQUIRED / CONTENT_TYPE_INVALID |
| 413 | UPLOAD_TOO_LARGE、JSON_LIMIT_EXCEEDED |
| 422 | ARTIFACT_HASH_MISMATCH、ARTIFACT_LENGTH_MISMATCH、EXTERNAL_LINK_INVALID、协议/JSON 错误 |
| 429 | UPLOAD_QUOTA_EXCEEDED、LOGIN_RATE_LIMIT |
| 503 | SERVICE_UNAVAILABLE、STORAGE_IO_ERROR |

## M3 Unity 层

- GET /builds/{id}/unity-assets：GUID/类型聚合，scope=container 可看容器内聚合；source_guid 或 q 筛选，分页最多 200。
- GET /builds/{id}/unity-records：原始记录、原始 GUID/路径、容器/记录索引和准确 JSON Pointer；允许按 GUID/容器索引过滤。
- GET /builds/{id}/unity-containers：原始 short_path、overhead、映射状态及 mapper/evidence。
- GET /builds/{id}/asset-importers：成功/失败、已定义设置、各类哈希、unsupported_fields 与原始 Pointer；未知扩展完整保留于产物。
- GET /comparisons/{id}/changes?layer=unity_asset 或 asset_importer：独立差异；默认 APK 层行为保持不变。
- GET /comparisons/{id}/unity-changes?kind=asset 或 importer：相同的 Unity 专用分页入口。
- GET /comparisons/{id}/asset-bundle-changes：指定比较的包内 Bundle 差异，按压缩增量绝对值排序，支持 limit/offset。返回两端 APK 路径、压缩大小和变化状态，仅双方存在可用清单时比较同一 Bundle 的资源成员。资源进出预览每侧最多 50 条并保留总数，清单缺失返回 null。无基线返回 `NO_BASELINE`，无可识别 Bundle 返回 `NO_BUNDLES`。

构建查询均支持 revision_id 固定不可变修订。Unity packed 指标为 unity_packed_bytes，additive_to_apk=false；Importer 设置差异 metric=none，大小为 null。原始 JSON SHA 随查询返回，Pointer 以实际数组位置定位，不等于报告自带索引。

READY 表示项目期望的数据层成功，不表示 GUID/映射覆盖率为 100%。来源未知记录保留，覆盖率独立显示；无记录时比例为 null。报告缺失/截断不会推导资源新增或删除。Importer 部分失败时成功交集的观测设置差异可返回 partial，完整性缺口仍保留；没有可用基线则明确 unavailable/NO_BASELINE。

## M4 CI 与 Git/发布结果

`GET /projects/{key}/baseline-candidate` 需要 builds:read 和项目授权。查询参数包括 application_id/channel/variant/ci_instance_id/ci_job_full_name/build_completed_at，及参与兼容组的 branch/development_build/scripting_backend/architectures（数组以重复参数传入）。完成时间必须带时区。硬条件缺失、无历史或不合理时钟返回 NO_BASELINE；匹配时返回 CANDIDATE、base_build_id、analysis_revision、仓库 revision/dirty/kind。候选使用同一固定基线/最接近较早构建策略，尚未冻结最终比较，不得直接作为责任证据。

`GET /builds/{id}/git-changes` 返回上报的原始 Git 范围及文件变化，支持 repo_key/revision_id/limit/offset。每条含 base/head、range_status、状态、旧/新路径、blob ID、source_guid；不返回源码或作者。此接口是构建的原始采集证据，不能假定适用于任意手动基线。比较结果中的 git_evidence_status、git_matched_repositories、git_change_count 才是核对两端后的状态/计数。NO_BASELINE/missing/mismatched_range 的计数为 null，complete 的真实空差异为 0；dirty、非祖先或部分缺失为 partial。仅匹配仓库范围可用于当前比较，findings 不可把提交列表当定量根因。

`PUT /builds/{id}/distribution/pgyer` 需要 distribution:write 或 Web 管理员，浏览器同时验证 CSRF/Origin。仅允许 SEALED 构建。body 五个字段全部显式提供：

```json
{"publish_state":"failed","build_key":null,"build_version":null,"install_page_url":null,"published_at":null}
```

publish_state 支持 publishing/published/failed/not_published。published 必须有 build_key、可信安装页及带时区 published_at；其他状态的安装页/发布时间必须 null。未知字段及带凭据/签名 URL 拒绝。普通状态可更新，同内容返回 200；已 published 的不同结果返回 409，不改写原关联。构建详情的 distribution.pgyer 返回这五个安全字段，原始发布响应不入库。CI 客户端缺少 receipt 会直接失败，不查找最近构建，也不请求蒲公英 API。

## M5 规则、证据与同组趋势

- `GET /projects/{key}/rules` 返回 `{version, settings}` 与 ETag。settings 只包含 absolute_budget_bytes（null 为未配置）、growth_bytes、growth_basis_points（100 基点 = 1%）、fixed_baseline_id（null 为自动）。
- `PUT /projects/{key}/rules` 只允许 Web 项目管理员，带 Origin、CSRF 和准确的 `If-Match: "版本号"`；缺失/过期版本返回 409 VERSION_CONFLICT，不自动覆盖。配置追加新版本，固定基线必须为本项目已有成功分析的构建。增长按 bytes 和基点同时满足，全部只给 advisory，不改变 Jenkins 发包状态。
- `GET /comparisons/{id}/findings` 支持 limit/offset、confidence、review_state、rule_id、字面对象 q。返回 finding（原 v1 合同）、id、review_version，另返回冻结 rules_version/rules_snapshot 与 truncated。最多存储 5000 项；总计数和截断状态保留，不把截断当完整结果。
- `GET /findings/{id}` 返回同一 finding 和 evidence：按 SHA/分析修订解析原始条目、重复内容路径预览（最多 50）、已知 Importer 字段、Unity GUID/类型聚合、覆盖和配置字段。来源包含 build_id/revision_id 与适用的授权 download_url，不返回磁盘路径。unsupported/过期资料可明确 unavailable；不从 URL 拉取数据。
- `PUT /findings/{id}/review` 接受 `{review_state}`，仅 Web 项目管理员，需 CSRF/Origin 和 If-Match 为当前 review_version；成功加一，冲突 409。复核独立存储并记录审计，不改写原始 payload 或 observed/correlated/hypothesis。
- `GET /projects/{key}/audit` 仅 Web 管理员，稳定分页返回 actor/action/object_id/时间，不暴露会话、token 或配置原文。
- `GET /projects/{key}/trend` 可指定 reference_build_id 和 limit（默认 30，最大 100）。只返回其硬兼容组，数据点的未分析大小为 null；没有可比配置返回 NO_COMPATIBLE_DATA/INCOMPLETE_PROFILE，不能绘成零值。候选窗口 200，响应明确 candidate_window。

构建列表新增 build_number、compatibility_key、comparison_id、delta_apk_bytes、finding_count；无基线或旧修订的未知指标为 null。项目详情返回当前授权 role 和配置环境。原三步上传、鉴权下载和客户端幂等语义保持不变。

自动比较在同一项目锁和 fencing 发布事务中冻结基线/规则并写 findings；手动比较在创建时冻结规则。已发布报告不随配置改变；需要新的规则结果应新建比较或重分析。quality_gate 为 PASS/WARN/SKIPPED，absolute_budget_gate 独立，APK 总量类规则 metric=none（因为总量含容器开销）。两类门禁都不使 CI 失败。

## Git 配置与变更

- `GET /settings/git/projects` 列出当前 Web 用户可管理的项目。Git 配置仅授予对应项目的管理员，不赋予 AI 系统管理权限。
- `GET /projects/{key}/git-settings` 返回版本、采集开关、仓库设置和最近有分析结果的构建检出的仓库。使用 `PUT` 提交 `enabled`、`repositories`，带同源 Origin、CSRF 和 `If-Match` 版本。仓库项包含唯一 `repo_key`、Unity 工程相对根目录 `unity_root` 和可选 HTTPS 仓库网页 `web_url`。不接受网页地址中的凭据或参数。
- `GET /projects/{key}/baseline-candidate` 增加 `git_collection.enabled` 和 `git_collection.repo_keys`，标识列表为空表示全部已检出仓库。采集端不会从网页配置读取本机目录或远程执行命令。
- `GET /comparisons/{id}/git` 核对双方项目权限，返回范围状态、来源、各仓库两端版本及工作区状态、提交和文件列表。可按 `repo_key` 筛选列表，`commit_offset` 翻提交页，`offset` 翻文件页，共用 `limit`（1–200）。计数覆盖当前比较的匹配范围。缺失为 null，未提交内容不进入差异。

## 系统 AI 配置

登录和 `GET /auth/me` 返回 `can_manage_ai`。以下接口仅允许单独授权的 Web 用户。项目角色和 CI 令牌均不赋予系统配置权限。未登录返回 401，无权返回 404。

- `GET /settings/ai` 返回 `version`、`base_url`、`model`、`enabled`、`automatic`、`key_configured` 和 ETag。密钥永不回传。
- `PUT /settings/ai` 提交 `base_url`、`model`、`enabled`、`automatic` 和可选的 `api_key`。空密钥沿用当前值，更换地址必须重新输入。返回更新后的脱敏配置并记录操作审计。
- `POST /settings/ai/test` 同一请求体。用草稿向模型发送固定 JSON 测试请求，成功返回 `{"ok":true}`，不修改配置。无效地址、访问失败、响应不匹配等返回 422。

保存和测试均要求同源 Origin、CSRF 以及最新的 `If-Match: "版本号"`。版本冲突返回 409，需刷新后再编辑。

## AI 报告和问答

仅限 Web 会话，先校验比较两端的项目权限。写操作带同源 Origin、CSRF 和 UUID 格式的 Idempotency-Key。

- `GET /comparisons/{id}/ai/evidence` 返回本地实测、同组历史及各方向重点样本。按比较 ID 读取冻结的 APK 和 Unity 记录。趋势取目标构建及其之前同兼容组的可用构建，结果中记录实际分析修订。
- `GET /comparisons/{id}/ai` 返回启用状态、最新成功报告、正在生成或失败的任务和本人最近 10 条问题。轮询 QUEUED 或 RUNNING 直到 SUCCEEDED 或 FAILED。每个结论的引用编号只对应同一条结果中的 evidence 数组。历史结果使用生成时保存的证据。
- `POST /comparisons/{id}/ai` 提交空对象由管理员生成项目共享报告，提交 `{"question":"这次移除了哪些资源？"}` 由成员提问。返回 202 和任务 ID。重复请求复用任务，同键改问题返回 409。未启用时返回 503 AI_DISABLED。每条问题最长 1,000 字符。

## M6 保留保护与诊断

BuildState 增加 pinned；产物状态增加 expired_at。过期状态不修改封存清单、长度、SHA 或原始内容身份；已过期引用的下载/重分析返回 410 BLOB_UNAVAILABLE，即便同一 Blob 仍因别的构建被保留。已存可用索引继续用于比较；无引用旧索引清理后为 EXPIRED，指定该修订查询明确 unavailable，不返回伪造空结果。

PUT /builds/{id}/pin 接受 `{pinned: true|false}`，仅 Web 项目管理员、Origin/CSRF，保留审计；相同状态幂等。pin 保护仍存在的内容，不恢复已过期产物。项目详情额外返回实际 retention_days 和 raw_protection，前端项目设置只读展示全局运行配置。

GET /projects/{key}/diagnostics 仅管理员，返回项目任务状态计数、最早排队时间、已登记未删除 Blob 字节与过期引用数，不能据此推断未知磁盘文件占用；不输出连接地址、令牌或 secret。

### 项目磁盘占用与清理

- `GET /projects/{key}/storage` 允许 Web 项目成员查看。返回 `total_bytes`、`apk_bytes`、`file_count`、`missing_count`、`marked_bytes` 和最早可复核时间 `next_cleanup_at`（无标记时为 null）。按已登记且存在的原始文件实际长度去重统计，待删除大小包含在总量内。
- `POST /projects/{key}/storage/preview` 接收 `{"scope":"old_apks","days":30}` 或 `{"scope":"retention"}`。前者只处理入库超过指定天数的旧 APK，天数为 1 至 36500 的整数，后者执行项目保留策略。返回 `plan_id`、本次删除和新标记的文件数及字节数、单列的缺失文件数 `missing_count`、各类过期操作数量、涉及产物的构建数及前 20 个构建。预览只写审计。
- `POST /projects/{key}/storage/apply/{plan_id}` 使用与预览相同的请求体，成功返回复核后的摘要。复用其他管理员或项目的预览返回 404，计划超过 24 小时或复核不一致返回 409。首次确认过期后不能下载和重分析。标记满 24 小时后仍需新计划确认删除。

两个 POST 仅接受 Web 项目管理员会话，校验 Origin 和 CSRF。客户端不能传入存储路径、文件清单或 URL。保留期限/两阶段 GC/计划复核/审计及离线恢复见 deploy/README.md。生产 NGINX 限制和同源策略不替代 API 的项目权限与文件预算；API 不可另行公开端口来绕过受信任代理边界。
