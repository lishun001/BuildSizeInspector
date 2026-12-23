import { memo, useEffect, useState } from "react";
import {
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Drawer,
  Form,
  Grid,
  Input,
  InputNumber,
  Select,
  Space,
  Table,
  Tabs,
  Typography,
} from "antd";
import { api, setCsrf } from "./api";
import { ProjectStorage } from "./ProjectStorage";
import { AIAnalysis } from "./AIAnalysis";
import { AISettings } from "./AISettings";
import { GitSettings, GitChanges } from "./Git";
import {
  Blank,
  Bytes,
  Chart,
  ErrorBox,
  Json,
  Loading,
  Metric,
  Pager,
  Status,
  useData,
} from "./components";
import type {
  AssetBundleChange,
  AssetBundleResources,
  Build,
  BundleResourceChange,
  Change,
  Comparison,
  DuplicateEvidence,
  Entry,
  EvidenceDetail,
  FindingItem,
  History,
  Page,
  Project,
  Rules,
  UnityAsset,
  UnityChange,
} from "./types";

type ConfigChange = NonNullable<Comparison["result"]>["config_changes"][number];
function Brand() {
  return (
    <>
      <span className="brand-mark" aria-hidden="true" />
      <span>
        BuildSize <small>Inspector</small>
      </span>
    </>
  );
}

type Session = { username: string; csrf_token: string; can_manage_ai: boolean };

function Login({ done }: { done: (user: Session) => void }) {
  const [error, setError] = useState<Error>();
  const [busy, setBusy] = useState(false);
  return (
    <main className="login">
      <section className="login-intro">
        <div className="brand">
          <Brand />
        </div>
        <h1>Unity APK 包体分析</h1>
        <p>从 APK 物理字节到 Unity 资源，看清版本之间真正发生的变化。</p>
        <div className="formula">APK = ZIP 压缩条目 + 容器开销</div>
      </section>
      <Card className="login-card">
        <h2>登录工作台</h2>
        <p className="muted">使用管理员分配的账号访问已授权项目。</p>
        {error && <ErrorBox error={error} />}
        <Form
          layout="vertical"
          onFinish={async (values: { username: string; password: string }) => {
            setBusy(true);
            setError(undefined);
            try {
              const user = await api<Session>("/auth/login", {
                method: "POST",
                body: values,
              });
              setCsrf(user.csrf_token);
              done(user);
            } catch (e) {
              setError(e as Error);
            } finally {
              setBusy(false);
            }
          }}
        >
          <Form.Item
            name="username"
            label="用户名"
            rules={[{ required: true, message: "请输入用户名" }]}
          >
            <Input autoComplete="username" />
          </Form.Item>
          <Form.Item
            name="password"
            label="密码"
            rules={[{ required: true, message: "请输入密码" }]}
          >
            <Input.Password autoComplete="current-password" />
          </Form.Item>
          <Button
            htmlType="submit"
            aria-label="登录"
            type="primary"
            block
            size="large"
            loading={busy}
          >
            登录
          </Button>
        </Form>
      </Card>
    </main>
  );
}
function Projects() {
  const data = useData<Page<Project>>("/projects");
  if (data.loading) return <Loading />;
  if (data.error) return <ErrorBox error={data.error} />;
  return (
    <>
      <div className="page-head">
        <h1>选择项目</h1>
      </div>
      {!data.data?.items.length ? (
        <Blank text="尚未获授任何项目，请联系管理员分配权限。" />
      ) : (
        <ul className="project-list">
          {data.data.items.map((p) => (
            <li key={p.key}>
              <Link className="project-link" to={`/projects/${p.key}`}>
                <div>
                  <h2>{p.name}</h2>
                  <p className="muted">{p.key}</p>
                </div>
                <span className="project-open">
                  打开构建工作台 <span aria-hidden="true">→</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
function useFilters() {
  const [params, set] = useSearchParams();
  const offset = Number(params.get("offset") || 0);
  const change = (values: Record<string, string>) => {
    const next = new URLSearchParams(params);
    Object.entries(values).forEach(([k, v]) =>
      v ? next.set(k, v) : next.delete(k),
    );
    set(next);
  };
  return {
    params,
    change,
    offset: Number.isInteger(offset) && offset >= 0 ? offset : 0,
  };
}
function ProjectPage() {
  const { key } = useParams();
  const navigate = useNavigate();
  const { params, change, offset } = useFilters();
  const [error, setError] = useState<Error>();
  const [busy, setBusy] = useState(false);
  const project = useData<Project>(
    `/projects/${encodeURIComponent(key || "")}`,
  );
  const history = useData<Page<History>>(
    `/projects/${encodeURIComponent(key || "")}/builds?limit=25&offset=${offset}`,
  );
  const trend = useData<{
    state: string;
    items: { build_number: string; apk_file_bytes: number | null }[];
  }>(
    `/projects/${encodeURIComponent(key || "")}/trend${params.get("group") ? "?reference_build_id=" + encodeURIComponent(params.get("group")!) : ""}`,
  );
  if (project.loading || history.loading) return <Loading />;
  if (project.error || history.error)
    return <ErrorBox error={(project.error || history.error)!} />;
  const rows = history.data?.items || [];
  const latest = rows[0];
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{project.data?.name}</h1>
          <p>
            <Status value={project.data?.environment || "unknown"} /> APK
            包体变化工作台
          </p>
        </div>
        <Link to={`/projects/${key}/settings`}>
          <Button>磁盘空间、规则与审计</Button>
        </Link>
      </div>
      <dl className="stats">
        <Metric
          label="当前页最近构建 · APK 实测"
          description={
            latest ? (
              <>
                <span>构建 #{latest.build_number}</span>
                <Status value={latest.analysis_state} />
              </>
            ) : (
              "没有构建"
            )
          }
        >
          <Bytes value={latest?.apk_file_bytes} />
        </Metric>
        <Metric
          label="相对冻结基线 · APK 净增量"
          description="无基线显示未知，已分析空差异为 0"
          emphasized
        >
          <Bytes value={latest?.delta_apk_bytes} delta />
        </Metric>
        <Metric label="原因与告警" description="findings 可能重叠，不参与求和">
          {latest?.finding_count == null ? "—" : `${latest.finding_count} 项`}
        </Metric>
      </dl>
      <div className="project-workspace">
        <Card
          className="trend-panel"
          title="同配置组趋势"
          extra={
            <Select
              aria-label="趋势配置组"
              placeholder="最近可比构建"
              className="trend-select"
              value={params.get("group") || undefined}
              onChange={(v) => change({ group: v || "" })}
              allowClear
              options={rows
                .filter((r) => r.compatibility_key)
                .map((r) => ({
                  value: r.build_id,
                  label: `构建 #${r.build_number} · ${r.variant}`,
                }))}
            />
          }
        >
          {trend.loading ? (
            <Loading />
          ) : trend.error ? (
            <ErrorBox error={trend.error} />
          ) : trend.data?.items.length ? (
            <Chart
              label="同兼容组 APK 实测大小"
              kind="line"
              labels={trend.data.items.map((r) => `#${r.build_number}`)}
              values={trend.data.items.map((r) => r.apk_file_bytes)}
            />
          ) : (
            <Blank text="尚无硬兼容字段完整的成功分析，无法绘制同组趋势。" />
          )}
          <p className="muted">
            不同 ABI、Development、backend 与分支不连线；未分析点保留空值。
          </p>
        </Card>
        <Card title="版本比较">
          <div className="compare-form">
            <label htmlFor="compare-base">基线构建</label>
            <Select
              id="compare-base"
              aria-label="基线构建"
              placeholder="选择基线"
              value={params.get("base") || undefined}
              onChange={(v) => change({ base: v })}
              options={rows
                .filter((r) => r.analysis_revision)
                .map((r) => ({
                  value: r.build_id,
                  label: `#${r.build_number} · ${r.variant}`,
                }))}
            />
            <label htmlFor="compare-target">目标构建</label>
            <Select
              id="compare-target"
              aria-label="目标构建"
              placeholder="选择目标"
              value={params.get("target") || undefined}
              onChange={(v) => change({ target: v })}
              options={rows
                .filter((r) => r.analysis_revision)
                .map((r) => ({
                  value: r.build_id,
                  label: `#${r.build_number} · ${r.variant}`,
                }))}
            />
            <Button
              type="primary"
              loading={busy}
              disabled={
                !params.get("base") ||
                !params.get("target") ||
                params.get("base") === params.get("target")
              }
              onClick={async () => {
                setBusy(true);
                setError(undefined);
                try {
                  const c = await api<{ comparison_id: string }>(
                    "/comparisons",
                    {
                      method: "POST",
                      body: {
                        base_build_id: params.get("base"),
                        target_build_id: params.get("target"),
                      },
                      headers: { "Idempotency-Key": crypto.randomUUID() },
                    },
                  );
                  navigate(`/comparisons/${c.comparison_id}`);
                } catch (e) {
                  setError(e as Error);
                } finally {
                  setBusy(false);
                }
              }}
            >
              创建比较
            </Button>
          </div>
          {error && <ErrorBox error={error} />}
        </Card>
      </div>
      <Card title="最近构建">
        <Table
          rowHoverable={false}
          rowKey="build_id"
          pagination={false}
          scroll={{ x: 800 }}
          dataSource={rows}
          columns={[
            {
              title: "构建",
              dataIndex: "build_number",
              render: (n: string, r: History) => (
                <Link to={`/builds/${r.build_id}`}>#{n}</Link>
              ),
            },
            { title: "变体", dataIndex: "variant" },
            {
              title: "构建完成时间",
              dataIndex: "build_completed_at",
              render: (v: string | null) =>
                v ? new Date(v).toLocaleString("zh-CN") : "未记录",
            },
            {
              title: "分析状态",
              dataIndex: "analysis_state",
              render: (v: string) => <Status value={v} />,
            },
            {
              title: "APK 实测",
              dataIndex: "apk_file_bytes",
              render: (v: number | null) => <Bytes value={v} />,
            },
            {
              title: "自动比较",
              render: (_: unknown, r: History) =>
                r.comparison_id ? (
                  <Link to={`/comparisons/${r.comparison_id}`}>查看差异 →</Link>
                ) : (
                  "尚未生成"
                ),
            },
          ]}
        />
        {!rows.length && (
          <p>等待 Jenkins CLI 上传第一份构建；不会从蒲公英自动抓取 APK。</p>
        )}
        <Pager
          offset={offset}
          next={history.data?.next_offset}
          onChange={(n) => change({ offset: String(n) })}
        />
      </Card>
    </>
  );
}
function BuildPage() {
  const { id } = useParams();
  const { params, change, offset } = useFilters();
  const [refresh, setRefresh] = useState(0);
  const build = useData<Build>(`/builds/${id}`, refresh);
  const project = useData<Project>(
    build.data?.metadata
      ? `/projects/${build.data.metadata.project_key}`
      : null,
  );
  const [actionError, setActionError] = useState<Error>();
  const tab = params.get("tab") || "overview";
  const q = params.get("q") || "";
  const source =
    tab === "files"
      ? `/builds/${id}/entries?limit=25&offset=${offset}&q=${encodeURIComponent(q)}&sort=${params.get("sort") || "compressed_bytes"}${build.data?.analysis_revision ? "&revision_id=" + build.data.analysis_revision : ""}`
      : tab === "unity"
        ? `/builds/${id}/unity-assets?limit=25&offset=${offset}&q=${encodeURIComponent(q)}${build.data?.analysis_revision ? "&revision_id=" + build.data.analysis_revision : ""}`
        : null;
  const files = useData<Page<Entry>>(
    tab === "files" && build.data?.analysis_revision ? source : null,
  );
  const assets = useData<Page<UnityAsset>>(
    tab === "unity" && build.data?.analysis_revision ? source : null,
  );
  if (build.loading) return <Loading />;
  if (build.error)
    return (
      <ErrorBox error={build.error} retry={() => setRefresh((r) => r + 1)} />
    );
  const b = build.data!;
  const expired = b.artifacts.some((a) => a.expired_at);
  const apkDownload = b.jobs.find((job) => job.apk_download_pending);
  const apkDownloadFailed =
    b.analysis_state === "FAILED" && b.upload_state !== "SEALED";
  return (
    <>
      <div className="page-head">
        <div>
          <h1>构建 #{b.metadata?.ci.build_number || b.build_id.slice(0, 8)}</h1>
          <p>
            {b.metadata && (
              <Link to={`/projects/${b.metadata.project_key}`}>
                {b.metadata.project_key}
              </Link>
            )}{" "}
            · {b.variant} <Status value={b.upload_state} />{" "}
            <Status value={b.analysis_state} />
          </p>
        </div>
        <Space wrap className="page-actions">
          <Button onClick={() => setRefresh((r) => r + 1)}>刷新状态</Button>
          <Button
            disabled={project.data?.role !== "admin"}
            onClick={async () => {
              setActionError(undefined);
              try {
                await api(`/builds/${id}/pin`, {
                  method: "PUT",
                  body: { pinned: !b.pinned },
                });
                setRefresh((r) => r + 1);
              } catch (e) {
                setActionError(e as Error);
              }
            }}
          >
            {b.pinned ? "取消保留保护" : "保留保护（pin）"}
          </Button>
          <Button
            disabled={
              project.data?.role !== "admin" ||
              expired ||
              b.upload_state !== "SEALED" ||
              ["RUNNING", "QUEUED"].includes(b.analysis_state)
            }
            onClick={async () => {
              setActionError(undefined);
              try {
                await api(`/builds/${id}/reanalyze`, {
                  method: "POST",
                  body: {},
                  headers: { "Idempotency-Key": crypto.randomUUID() },
                });
                setRefresh((r) => r + 1);
              } catch (e) {
                setActionError(e as Error);
              }
            }}
          >
            重新分析
          </Button>
          {b.result?.comparison_id && (
            <Link to={`/comparisons/${b.result.comparison_id}`}>
              <Button type="primary">查看版本差异</Button>
            </Link>
          )}
        </Space>
      </div>
      {actionError && <ErrorBox error={actionError} />}
      {expired && (
        <Alert
          type="info"
          title="部分原始产物已过期，无法重新分析。已保存的分析结果和版本对比仍可查看。"
        />
      )}
      {b.result &&
        ["FAILED", "RUNNING", "QUEUED"].includes(b.analysis_state) && (
          <Alert
            type="warning"
            title="本次重分析尚未成功；页面保留上一份成功修订，不代表新分析已通过。"
            description={b.jobs.map((j) => j.error_code || j.state).join(" · ")}
          />
        )}
      {!b.result && (
        <Alert
          type={b.analysis_state === "FAILED" ? "error" : "info"}
          showIcon
          title={
            apkDownloadFailed
              ? "APK 下载或校验失败"
              : b.analysis_state === "FAILED"
                ? "分析失败，未发布结果"
                : apkDownload
                  ? apkDownload.state === "RUNNING"
                    ? "正在下载并校验 APK"
                    : "APK 等待后台下载"
                  : "构建尚无成功分析结果"
          }
          description={
            b.jobs.map((j) => j.error_code || j.state).join(" · ") ||
            "请完成上传并等待 Worker；未分析大小保持未知。"
          }
        />
      )}
      {b.analysis_state === "PARTIAL" && (
        <Alert
          type="warning"
          showIcon
          title="部分分析：APK 字节账可用，其他数据层存在缺口"
        />
      )}
      <Tabs
        destroyOnHidden
        activeKey={tab}
        onChange={(v) => change({ tab: v, offset: "0", q: "" })}
        items={[
          {
            key: "overview",
            label: "概览",
            children: (
              <>
                <dl className="stats">
                  <Metric label="APK 实测" emphasized>
                    <Bytes value={b.result?.apk.apk_file_bytes} />
                  </Metric>
                  <Metric label="ZIP 条目压缩合计">
                    <Bytes value={b.result?.apk.zip_payload_bytes} />
                  </Metric>
                  <Metric label="容器额外开销">
                    <Bytes value={b.result?.apk.apk_overhead_bytes} />
                  </Metric>
                </dl>
                <Card title="构建来源">
                  <Descriptions
                    column={{ xs: 1, md: 2 }}
                    items={[
                      { key: "id", label: "Build ID", children: b.build_id },
                      {
                        key: "app",
                        label: "应用版本",
                        children: b.metadata
                          ? `${b.metadata.application_id} · ${b.metadata.version_name} (${b.metadata.version_code})`
                          : "尚未封存",
                      },
                      {
                        key: "unity",
                        label: "Unity",
                        children:
                          b.metadata?.settings.unity_version || "未采集",
                      },
                      {
                        key: "ci",
                        label: "CI",
                        children: b.metadata && (
                          <a
                            href={b.metadata.ci.build_url}
                            target="_blank"
                            rel="noreferrer"
                          >
                            原始构建记录 ↗
                          </a>
                        ),
                      },
                      {
                        key: "pgy",
                        label: "蒲公英",
                        children:
                          b.distribution.pgyer?.publish_state === "published" &&
                          b.distribution.pgyer.install_page_url ? (
                            <a
                              href={b.distribution.pgyer.install_page_url}
                              target="_blank"
                              rel="noreferrer"
                            >
                              已发布 · 安装页面 ↗
                            </a>
                          ) : (
                            b.distribution.pgyer?.publish_state ||
                            "尚未关联发布结果"
                          ),
                      },
                    ]}
                  />
                </Card>
                <Card title="原始产物（授权下载）">
                  <Table
                    rowHoverable={false}
                    rowKey="role"
                    pagination={false}
                    dataSource={b.artifacts}
                    columns={[
                      { title: "角色", dataIndex: "role" },
                      {
                        title: "大小",
                        dataIndex: "bytes",
                        render: (v: number) => <Bytes value={v} />,
                      },
                      {
                        title: "SHA-256",
                        dataIndex: "sha256",
                        render: (v: string) => (
                          <Typography.Text copyable={{ text: v }}>
                            {v.slice(0, 16)}…
                          </Typography.Text>
                        ),
                      },
                      { title: "校验", dataIndex: "state" },
                      {
                        title: "下载",
                        render: (_: unknown, r: Build["artifacts"][number]) =>
                          r.expired_at ? (
                            "原始产物已过期，索引保留"
                          ) : r.state === "verified" ? (
                            <a
                              href={`/api/v1/builds/${b.build_id}/artifacts/${r.role}/download`}
                            >
                              下载 {r.role}
                            </a>
                          ) : r.role === "apk" && apkDownload ? (
                            "等待服务器下载"
                          ) : (
                            "等待上传"
                          ),
                      },
                    ]}
                  />
                </Card>
              </>
            ),
          },
          {
            key: "files",
            label: "APK 文件",
            children: (
              <Card>
                <Space wrap className="table-tools">
                  <Input.Search
                    key={q}
                    aria-label="APK 路径搜索"
                    placeholder="按完整或部分路径搜索"
                    defaultValue={q}
                    onSearch={(v) => change({ q: v, offset: "0" })}
                  />
                  <Select
                    aria-label="文件排序"
                    value={params.get("sort") || "compressed_bytes"}
                    onChange={(v) => change({ sort: v, offset: "0" })}
                    options={[
                      { value: "compressed_bytes", label: "压缩大小降序" },
                      { value: "path", label: "路径升序" },
                    ]}
                  />
                </Space>
                {files.loading ? (
                  <Loading />
                ) : files.error ? (
                  <ErrorBox error={files.error} />
                ) : (
                  <Table
                    rowHoverable={false}
                    rowKey="entry_index"
                    pagination={false}
                    dataSource={files.data?.items}
                    columns={[
                      { title: "APK 路径", dataIndex: "normalized_path" },
                      {
                        title: "ZIP 压缩贡献",
                        dataIndex: "compressed_bytes",
                        render: (v: number) => <Bytes value={v} />,
                      },
                      {
                        title: "解压字节",
                        dataIndex: "uncompressed_bytes",
                        render: (v: number) => <Bytes value={v} />,
                      },
                    ]}
                  />
                )}
                <Pager
                  offset={offset}
                  next={files.data?.next_offset}
                  onChange={(n) => change({ offset: String(n) })}
                />
              </Card>
            ),
          },
          {
            key: "unity",
            label: "Unity 资源",
            children: (
              <Card>
                <Alert
                  type="info"
                  title="Unity packed bytes：独立序列化指标，不能与 APK 压缩增量相加。"
                />
                <Space wrap className="table-tools">
                  <Input.Search
                    key={q}
                    aria-label="Unity 资源搜索"
                    placeholder="资源路径"
                    defaultValue={q}
                    onSearch={(v) => change({ q: v, offset: "0" })}
                  />
                  {assets.data?.state && <Status value={assets.data.state} />}
                </Space>
                {assets.loading ? (
                  <Loading />
                ) : assets.error ? (
                  <ErrorBox error={assets.error} />
                ) : (
                  <Table
                    rowHoverable={false}
                    rowKey="group_key"
                    pagination={false}
                    dataSource={assets.data?.items}
                    columns={[
                      {
                        title: "资源路径",
                        dataIndex: "source_paths",
                        render: (v: string[]) =>
                          v.join(", ") || "未归属/生成资源",
                      },
                      {
                        title: "GUID",
                        dataIndex: "source_guid",
                        render: (v: string | null) => v || "无源 GUID",
                      },
                      { title: "类型", dataIndex: "asset_type" },
                      {
                        title: "Unity packed",
                        dataIndex: "packed_bytes",
                        render: (v: number) => <Bytes value={v} />,
                      },
                    ]}
                  />
                )}
                <Pager
                  offset={offset}
                  next={assets.data?.next_offset}
                  onChange={(n) => change({ offset: String(n) })}
                />
              </Card>
            ),
          },
          {
            key: "config",
            label: "构建配置",
            children: (
              <Card title="原始元数据预览（长列表有界，完整内容请下载 build_meta）">
                <Json value={b.metadata} />
              </Card>
            ),
          },
          {
            key: "coverage",
            label: "数据完整性",
            children: (
              <Card>
                <Alert
                  type="warning"
                  title="元数据为声明值，未经 Android 增强工具核验。"
                />
                <Descriptions
                  items={Object.entries(b.result?.coverage || {}).map(
                    ([k, v]) => ({
                      key: k,
                      label: k,
                      children: <Status value={v} />,
                    }),
                  )}
                />
                <h3>Unity 来源与映射覆盖</h3>
                <Json value={b.result?.unity || { state: "missing" }} />
                {b.result?.warnings?.map((w, i) => (
                  <p key={i}>{w}</p>
                ))}
              </Card>
            ),
          },
        ]}
      />
    </>
  );
}
function ComparisonBuildLink({
  id,
  build,
}: {
  id: string;
  build: Build | undefined;
}) {
  const metadata = build?.build_id === id ? build.metadata : null;
  return (
    <>
      <Link to={`/builds/${id}`}>
        {metadata
          ? `构建 #${metadata.ci.build_number}`
          : `构建 ${id.slice(0, 8)}`}
      </Link>
      {metadata && (
        <span className="muted">
          {" · "}版本 {metadata.version_name}（{metadata.version_code}）{" · "}
          {metadata.branch || "分支未知"}
          {" · "}
          {metadata.ci.instance_id}/{metadata.ci.job_full_name}
          {" · "}
          {metadata.variant}
        </span>
      )}
    </>
  );
}
const apkRegions = [
  {
    key: "native_library",
    label: "原生库",
    paths: ["lib/<ABI>/"],
    detail: "目录内的 .so 文件，包括子目录",
  },
  {
    key: "dex",
    label: "DEX",
    paths: ["classes.dex", "classes[0-9]+.dex"],
    detail: "APK 根目录",
  },
  {
    key: "unity_data",
    label: "Unity Data",
    paths: ["assets/bin/Data/"],
    detail: "首包 Bundle 优先匹配的子目录归入 Bundle",
  },
  {
    key: "builtin_bundle",
    label: "首包 Bundle",
    paths: ["assets/"],
    detail: "分类规则指定的精确子目录，路径明细显示实际命中的文件",
  },
  {
    key: "android_resource",
    label: "Android 资源",
    paths: ["res/", "resources.arsc"],
  },
  {
    key: "manifest_and_metadata",
    label: "清单与元数据",
    paths: ["AndroidManifest.xml", "META-INF/"],
  },
  {
    key: "other_assets",
    label: "其他 assets",
    paths: ["assets/"],
    detail: "除 Unity Data 和首包 Bundle 以外的文件",
  },
  {
    key: "other",
    label: "其他条目",
    paths: [],
    detail: "前述规则未匹配的路径，以及 APK 中显式存储的目录条目",
  },
  {
    key: "apk_overhead",
    label: "APK 容器开销",
    paths: [],
    detail:
      "各条目数据前的 ZIP 本地文件头和对齐填充、中央目录前的 APK 签名块（若存在），以及包尾的中央目录和结束记录",
  },
];

function RegionPaths({
  comparisonId,
  category,
  label,
}: {
  comparisonId: string;
  category: string;
  label: string;
}) {
  const [offset, setOffset] = useState(0);
  const data = useData<Page<Change>>(
    `/comparisons/${comparisonId}/changes?category=${encodeURIComponent(category)}&include_unchanged=true&sort=absolute_delta&limit=25&offset=${offset}`,
  );
  if (data.loading) return <Loading />;
  if (data.error) return <ErrorBox error={data.error} />;
  return (
    <section aria-label={`${label}路径明细`}>
      <Table
        size="small"
        rowHoverable={false}
        rowKey="path"
        pagination={false}
        dataSource={data.data?.items}
        locale={{ emptyText: "该区域暂无路径记录" }}
        columns={[
          {
            title: "APK 内完整路径",
            dataIndex: "path",
            render: (path: string) => <code>{path}</code>,
          },
          {
            title: "状态",
            dataIndex: "status",
            render: (status: string) =>
              ({
                ADDED: "新增",
                REMOVED: "删除",
                MODIFIED: "内容变更",
                PACKAGING_CHANGED: "打包变化",
                UNCHANGED: "未变",
              })[status] || status,
          },
          ...(
            [
              ["old_bytes", "基线压缩"],
              ["new_bytes", "目标压缩"],
              ["delta_bytes", "压缩增量"],
            ] as const
          ).map(([dataIndex, title]) => ({
            title,
            dataIndex,
            align: "right" as const,
            render: (value: number | null) => (
              <Bytes value={value} delta={dataIndex === "delta_bytes"} />
            ),
          })),
        ]}
      />
      {(offset > 0 || data.data?.next_offset != null) && (
        <Pager
          offset={offset}
          next={data.data?.next_offset}
          onChange={setOffset}
        />
      )}
    </section>
  );
}

const GrowthSources = memo(function GrowthSources({
  comparisonId,
  categories,
}: {
  comparisonId: string;
  categories: NonNullable<Comparison["result"]>["categories"];
}) {
  const [expanded, setExpanded] = useState<string>();
  const totals = new Map(categories.map((row) => [row.category, row]));
  const otherPaths = useData<Page<Change>>(
    totals.has("other")
      ? `/comparisons/${comparisonId}/changes?category=other&include_unchanged=true&sort=absolute_delta&limit=3`
      : null,
  );
  const rows = apkRegions.map((region) => ({
    ...region,
    totals: totals.get(region.key),
  }));
  const maxDelta = Math.max(
    0,
    ...categories.map((r) => Math.abs(r.delta_bytes)),
  );
  return (
    <Card className="growth-panel" title="APK 区域与增长明细">
      <p className="muted">
        每个 ZIP 条目只计入一个区域。各区域净变化加上容器开销等于 APK
        净增量。增减条共用刻度，左减右增。展开可查看完整路径，按变化绝对值从大到小排列。
      </p>
      <Table
        rowHoverable={false}
        rowKey="key"
        pagination={false}
        scroll={{ x: 800 }}
        dataSource={rows}
        expandable={{
          showExpandColumn: false,
          expandedRowKeys: expanded ? [expanded] : [],
          rowExpandable: ({ key, totals }) =>
            key !== "apk_overhead" && !!totals,
          expandedRowRender: ({ key, label }) =>
            key === expanded && (
              <RegionPaths
                key={key}
                comparisonId={comparisonId}
                category={key}
                label={label}
              />
            ),
        }}
        columns={[
          {
            title: "APK 区域",
            dataIndex: "label",
            rowScope: "row",
            width: 114,
          },
          {
            title: "净变化",
            align: "right",
            width: 118,
            className: "region-delta",
            render: (_, row) => {
              const delta = row.totals?.delta_bytes;
              return (
                <>
                  <Bytes value={delta} delta />
                  {delta != null && (
                    <div className="region-delta-track" aria-hidden="true">
                      {delta !== 0 && (
                        <span
                          className={delta < 0 ? "shrink" : "grow"}
                          style={{
                            width: `${(Math.abs(delta) / maxDelta) * 50}%`,
                          }}
                        />
                      )}
                    </div>
                  )}
                </>
              );
            },
          },
          {
            title: "实际路径",
            width: 102,
            render: (_, { key, totals }) =>
              key === "apk_overhead" ? (
                <span className="muted">无独立 ZIP 路径</span>
              ) : totals ? (
                <Button
                  size="small"
                  aria-expanded={key === expanded}
                  onClick={() =>
                    setExpanded(key === expanded ? undefined : key)
                  }
                >
                  {key === expanded ? "收起路径" : "查看路径"}
                </Button>
              ) : (
                <span className="muted">两包均无条目</span>
              ),
          },
          {
            title: "基线大小",
            align: "right",
            width: 112,
            render: (_, row) => <Bytes value={row.totals?.old_bytes} />,
          },
          {
            title: "目标大小",
            align: "right",
            width: 112,
            render: (_, row) => <Bytes value={row.totals?.new_bytes} />,
          },
          {
            title: "路径范围",
            render: (_, { key, paths, detail, totals }) => (
              <>
                {paths.length > 0 && (
                  <div className="region-path-patterns">
                    {paths.map((path) => (
                      <code key={path}>{path}</code>
                    ))}
                  </div>
                )}
                {detail && <div className="muted">{detail}</div>}
                {key === "other" &&
                  totals &&
                  (otherPaths.loading ? (
                    <div className="muted">正在读取实际路径</div>
                  ) : otherPaths.error ? (
                    <div className="muted">
                      路径预览读取失败，可点击「查看路径」重试
                    </div>
                  ) : otherPaths.data?.items.length ? (
                    <ul
                      className="region-path-preview"
                      aria-label="其他条目路径预览"
                    >
                      {otherPaths.data.items.map(({ path }) => (
                        <li key={path}>
                          <code>{path}</code>
                        </li>
                      ))}
                    </ul>
                  ) : null)}
              </>
            ),
          },
        ]}
      />
    </Card>
  );
});

const findingTypeLabels: Record<string, string> = {
  ABI_SET_CHANGED: "ABI 架构变化",
  APK_ABSOLUTE_BUDGET: "APK 超过体积预算",
  APK_GROWTH_THRESHOLD: "APK 增长超过阈值",
  DUPLICATE_ENTRY_CONTENT: "重复内容",
  NATIVE_GROWTH_UNEXPLAINED: "原生库增长",
  NATIVE_LIBRARY_ADDED: "新增原生库",
  PACKAGING_CHANGED: "压缩方式或大小变化",
  REPORT_DATA_INCOMPLETE: "证据不完整",
  UNITY_AUDIO_IMPORT_CHANGED: "音频导入设置变化",
  UNITY_SOURCE_ENTERED_BUILD: "Unity 资源新增入包",
  UNITY_TEXTURE_IMPORT_CHANGED: "纹理导入设置变化",
  UNITY_VERSION_CHANGED: "Unity 版本变化",
};

const bundleSizeLabels = {
  ADDED: "新增",
  REMOVED: "移出",
  SIZE_CHANGED: "大小变化",
  SAME_SIZE: "大小相同",
  UNKNOWN: "数据不足",
};

function BundleSizeTable({ rows }: { rows: BundleResourceChange[] }) {
  const { md } = Grid.useBreakpoint();
  const sizes = (
    [
      ["old_packed_bytes", "基线大小"],
      ["new_packed_bytes", "目标大小"],
      ["delta_packed_bytes", "增减量"],
    ] as const
  ).map(([key, title]) => ({
    title,
    dataIndex: key,
    width: 124,
    align: "right" as const,
    render: (value: number | null, row: BundleResourceChange) => {
      const delta = key === "delta_packed_bytes";
      if (value !== null)
        return <Bytes value={value} delta={delta} preciseSmallValues />;
      if (delta) return "—";
      const absent =
        key === "old_packed_bytes"
          ? row.status === "ADDED"
          : row.status === "REMOVED";
      return <span className="muted">{absent ? "未入包" : "未采集"}</span>;
    },
  }));
  return (
    <Table<BundleResourceChange>
      rowHoverable={false}
      rowKey="path"
      size="small"
      pagination={false}
      dataSource={rows}
      columns={
        md
          ? [
              {
                title: "资源路径",
                dataIndex: "path",
                render: (path: string) => <code>{path}</code>,
              },
              {
                title: "状态",
                width: 88,
                render: (_, row) => bundleSizeLabels[row.status],
              },
              ...sizes,
            ]
          : [
              {
                title: "资源路径与大小",
                render: (_, row) => (
                  <>
                    <code>{row.path}</code> {bundleSizeLabels[row.status]}
                    <dl className="bundle-size-values">
                      {sizes.map(({ title, dataIndex, render }) => (
                        <div key={title}>
                          <dt>{title}</dt>
                          <dd>{render(row[dataIndex], row)}</dd>
                        </div>
                      ))}
                    </dl>
                  </>
                ),
              },
            ]
      }
    />
  );
}

const BundleResources = memo(function BundleResources({
  data,
  search,
}: {
  data: AssetBundleResources;
  search: string;
}) {
  const missing = data.side === "compare" ? data.missing_manifests : [];
  if (data.state === "MISSING_MANIFEST") {
    return (
      <Alert type="info" showIcon title="此构建没有提供该 Bundle 的资源清单" />
    );
  }
  return (
    <>
      {missing.length > 0 && (
        <Alert
          type="info"
          showIcon
          title={`${missing.map((side) => (side === "base" ? "基线" : "目标")).join("和")}构建缺少该 Bundle 的资源清单`}
        />
      )}
      {data.items.length > 0 ? (
        <>
          <p className="muted">共 {data.total_count} 项资源</p>
          {data.side === "compare" &&
            !missing.length &&
            data.items.every(
              (row) =>
                row.old_packed_bytes === null && row.new_packed_bytes === null,
            ) && (
              <Alert
                type="info"
                showIcon
                title="构建报告未记录本页资源的大小，可查看资源路径和进出包情况。"
              />
            )}
          {data.side === "compare" ? (
            <BundleSizeTable rows={data.items} />
          ) : (
            <ul className="bundle-resource-list">
              {data.items.map((path, index) => (
                <li key={index}>
                  <code>{path}</code>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : search || !missing.length ? (
        <Blank
          text={
            search
              ? "没有符合搜索条件的资源路径。"
              : "该 Bundle 的资源清单为空。"
          }
        />
      ) : null}
    </>
  );
});

const BundleDetails = memo(function BundleDetails({
  comparisonId,
  bundle,
}: {
  comparisonId: string;
  bundle: AssetBundleChange;
}) {
  const [bundleSide, setBundleSide] =
    useState<AssetBundleResources["side"]>("compare");
  const [bundleSearch, setBundleSearch] = useState("");
  const [bundleOffset, setBundleOffset] = useState(0);
  const resourcePath = {
    compare: bundle.key,
    base: bundle.old_path,
    target: bundle.new_path,
  }[bundleSide];
  const resources = useData<AssetBundleResources>(
    resourcePath
      ? `/comparisons/${comparisonId}/asset-bundle-resources?bundle_path=${encodeURIComponent(resourcePath)}&side=${bundleSide}&limit=25&offset=${bundleOffset}&q=${encodeURIComponent(bundleSearch)}`
      : null,
  );

  return (
    <section className="bundle-details" aria-label={`${bundle.name} 资源明细`}>
      <Tabs
        activeKey={bundleSide}
        onChange={(key) => {
          if (key === "compare" || key === "base" || key === "target") {
            setBundleSide(key);
            setBundleOffset(0);
          }
        }}
        items={[
          { key: "compare", label: "大小对比" },
          {
            key: "base",
            label: "基线构建",
            disabled: !bundle.old_path,
          },
          {
            key: "target",
            label: "目标构建",
            disabled: !bundle.new_path,
          },
        ]}
      />
      {bundleSide === "compare" ? (
        <p className="muted">
          对比 Unity 报告中每个资源的序列化大小，按变化幅度排序。APK
          压缩大小按整包统计。
        </p>
      ) : (
        <p className="muted">
          Bundle 文件路径 <code>{resourcePath}</code>
        </p>
      )}
      <Input.Search
        aria-label="搜索 Bundle 资源路径"
        className="table-tools"
        placeholder="输入资源路径"
        allowClear
        maxLength={200}
        onChange={(event) => {
          if (!event.target.value) {
            setBundleSearch("");
            setBundleOffset(0);
          }
        }}
        onSearch={(value) => {
          setBundleSearch(value.trim());
          setBundleOffset(0);
        }}
      />
      {resources.error ? (
        <ErrorBox error={resources.error} />
      ) : resources.loading || resources.data?.side !== bundleSide ? (
        <Loading />
      ) : (
        <>
          <BundleResources data={resources.data} search={bundleSearch} />
          {(bundleOffset > 0 || resources.data.next_offset != null) && (
            <Pager
              offset={bundleOffset}
              next={resources.data.next_offset}
              onChange={setBundleOffset}
            />
          )}
        </>
      )}
    </section>
  );
});

const AssetBundleChanges = memo(function AssetBundleChanges({
  comparisonId,
}: {
  comparisonId: string;
}) {
  const [offset, setOffset] = useState(0);
  const [selectedBundle, setSelectedBundle] =
    useState<AssetBundleChange | null>(null);
  const page = useData<Page<AssetBundleChange> & { state: string }>(
    `/comparisons/${comparisonId}/asset-bundle-changes?limit=25&offset=${offset}`,
  );
  return (
    <Card title="AssetBundle 差异">
      <p className="muted">
        按 APK 压缩大小比较 YooAsset 和其他 AssetBundle。展开行或点击 Bundle
        名称可查看资源明细。
      </p>
      {page.loading ? (
        <Loading />
      ) : page.error ? (
        <ErrorBox error={page.error} />
      ) : page.data?.items.length ? (
        <>
          <Table<AssetBundleChange>
            rowHoverable={false}
            rowKey="key"
            pagination={false}
            dataSource={page.data.items}
            scroll={{ x: 960 }}
            tableLayout="fixed"
            expandable={{
              expandedRowRender: (bundle, _index, _indent, expanded) =>
                expanded && (
                  <BundleDetails comparisonId={comparisonId} bundle={bundle} />
                ),
            }}
            columns={[
              {
                title: "Bundle",
                render: (_, row) => (
                  <>
                    <Button
                      type="link"
                      className="bundle-resource-trigger"
                      aria-label={`查看 ${row.name} 中的资源`}
                      onClick={() => setSelectedBundle(row)}
                    >
                      {row.name}
                    </Button>
                    {row.old_path &&
                      row.new_path &&
                      row.old_path !== row.new_path && (
                        <div className="muted">
                          基线 <code>{row.old_path}</code>
                        </div>
                      )}
                    <div>
                      <code>{row.new_path || row.old_path}</code>
                    </div>
                  </>
                ),
              },
              {
                title: "来源",
                width: 112,
                render: (_, row) =>
                  row.source === "yooasset" ? "YooAsset" : "AssetBundle",
              },
              {
                title: "状态",
                width: 88,
                render: (_, row) =>
                  ({
                    ADDED: "新增",
                    REMOVED: "移除",
                    MODIFIED: "变更",
                    PACKAGING_CHANGED: "压缩变化",
                  })[row.status] ?? row.status,
              },
              ...(
                [
                  ["old_bytes", "基线压缩"],
                  ["new_bytes", "目标压缩"],
                  ["delta_bytes", "压缩增量"],
                ] as const
              ).map(([dataIndex, title]) => ({
                title,
                dataIndex,
                width: 126,
                align: "right" as const,
                render: (value: number) => (
                  <Bytes value={value} delta={dataIndex === "delta_bytes"} />
                ),
              })),
              {
                title: "包内资源清单",
                width: 158,
                render: (_, { assets }) =>
                  assets
                    ? `新增 ${assets.added_count} / 移出 ${assets.removed_count}`
                    : "清单缺失",
              },
            ]}
          />
          <Pager
            offset={offset}
            next={page.data.next_offset}
            onChange={setOffset}
          />
        </>
      ) : (
        <Blank
          text={
            page.data?.state === "NO_BASELINE"
              ? "无基线，无法比较 AssetBundle"
              : page.data?.state === "NO_BUNDLES"
                ? "两次构建的 APK 中未识别到 AssetBundle"
                : "AssetBundle 没有差异"
          }
        />
      )}
      <Drawer
        title={
          selectedBundle ? `${selectedBundle.name} · 资源清单` : "资源清单"
        }
        open={selectedBundle !== null}
        onClose={() => setSelectedBundle(null)}
        size="min(940px, 100vw)"
      >
        {selectedBundle && (
          <BundleDetails
            key={selectedBundle.key}
            comparisonId={comparisonId}
            bundle={selectedBundle}
          />
        )}
      </Drawer>
    </Card>
  );
});

function findingTitle(item: FindingItem) {
  return item.duplicate_names?.length
    ? `重复内容 · ${item.duplicate_names.join("、")}`
    : item.finding.title;
}

function EvidenceLocator({
  proof,
}: {
  proof: EvidenceDetail["evidence"][number];
}) {
  const hashes = (
    <>
      <code>{proof.locator}</code>
      {proof.artifact_sha256 && (
        <Typography.Paragraph copyable>
          {proof.artifact_sha256}
        </Typography.Paragraph>
      )}
    </>
  );
  return proof.locator.startsWith("content_sha256:") ? (
    <details>
      <summary>查看内容和 APK 的 SHA-256</summary>
      {hashes}
    </details>
  ) : (
    hashes
  );
}

function isDuplicateEvidence(value: unknown): value is DuplicateEvidence {
  return (
    !!value &&
    typeof value === "object" &&
    "entries" in value &&
    Array.isArray(value.entries) &&
    "total_compressed_bytes" in value
  );
}

function DuplicateSize({ value }: { value: number }) {
  return (
    <span className="duplicate-size">
      <Bytes value={value} />
      <span className="muted">{value.toLocaleString("zh-CN")} bytes</span>
    </span>
  );
}

function DuplicateSources({ data }: { data: DuplicateEvidence }) {
  return (
    <div className="duplicate-sources">
      <div className="duplicate-line">
        <strong>{data.entry_count} 个条目的压缩占用</strong>
        <DuplicateSize value={data.total_compressed_bytes} />
      </div>
      <div className="duplicate-line">
        <span>理论最多可减少</span>
        <DuplicateSize value={data.max_saving_bytes} />
      </div>
      <p className="muted">
        假设只保留压缩占用最小的一份。合并前需核对各路径的加载和引用关系。
      </p>
      {data.entries.map((entry) => (
        <div key={entry.path} className="duplicate-entry">
          <div className="duplicate-line">
            <strong>
              {entry.bundle_name ||
                (entry.resources.length === 1 && !entry.resources_truncated
                  ? entry.resources[0].path.split("/").pop()
                  : entry.resources.length
                    ? "多资源容器"
                    : "APK 条目")}
            </strong>
            <DuplicateSize value={entry.compressed_bytes} />
          </div>
          {entry.resources.map((resource) => {
            const [root, packageName] = resource.path.split("/", 2);
            return (
              <div key={resource.path} className="duplicate-source">
                <Space wrap>
                  {root === "Packages" && packageName && (
                    <strong>{packageName}</strong>
                  )}
                  {root === "Assets" && <strong>项目资源</strong>}
                  <span className="muted">
                    {resource.types
                      .map((t) => t.replace(/^UnityEngine\./, ""))
                      .join("、")}
                  </span>
                </Space>
                <code>{resource.path}</code>
              </div>
            );
          })}
          {!entry.resources.length && (
            <p className="muted">本次构建缺少可确认的 Unity 源路径。</p>
          )}
          {entry.resources_truncated && (
            <p className="muted">
              仅显示前 {entry.resources.length} 条源路径。
            </p>
          )}
          <div className="muted">
            APK 路径 <code>{entry.path}</code>
          </div>
        </div>
      ))}
      {data.paths_truncated && (
        <p className="muted">
          仅显示前 {data.entries.length} 个条目，合计包含全部匹配条目。
        </p>
      )}
    </div>
  );
}

function ComparisonPage() {
  const { id } = useParams();
  const { params, change, offset } = useFilters();
  const [tick, setTick] = useState(0);
  const data = useData<Comparison>(`/comparisons/${id}`, tick);
  const requestedTab = params.get("tab");
  const tab =
    requestedTab === "git" ||
    requestedTab === "ai" ||
    requestedTab === "unity" ||
    requestedTab === "config" ||
    requestedTab === "findings"
      ? requestedTab
      : "growth";
  const q = params.get("q") || "";
  const ruleId = params.get("rule_id") || "";
  const confidence = params.get("confidence") || "";
  const baseline = useData<Build>(
    data.data?.base_build_id ? `/builds/${data.data.base_build_id}` : null,
  );
  const target = useData<Build>(
    data.data ? `/builds/${data.data.target_build_id}` : null,
  );
  const project = useData<Project>(
    target.data?.metadata
      ? `/projects/${target.data.metadata.project_key}`
      : null,
  );
  const query = `limit=25&offset=${offset}&q=${encodeURIComponent(q)}&sort=${params.get("sort") || "delta"}`;
  const unity = useData<Page<UnityChange>>(
    tab === "unity"
      ? `/comparisons/${id}/changes?layer=unity_asset&${query}`
      : null,
  );
  const findingsQuery = new URLSearchParams({
    limit: "25",
    offset: String(offset),
    q,
  });
  if (ruleId) findingsQuery.set("rule_id", ruleId);
  if (confidence) findingsQuery.set("confidence", confidence);
  const findings = useData<Page<FindingItem>>(
    tab === "findings" ? `/comparisons/${id}/findings?${findingsQuery}` : null,
    tick,
  );
  const [selected, setSelected] = useState<string>();
  const detail = useData<EvidenceDetail>(
    selected ? `/findings/${selected}` : null,
    tick,
  );
  const [error, setError] = useState<Error>();
  useEffect(() => {
    if (!data.data || !["QUEUED", "RUNNING"].includes(data.data.status)) return;
    const timer = setTimeout(() => setTick((v) => v + 1), 2000);
    return () => clearTimeout(timer);
  }, [data.data]);
  if (data.loading && !data.data) return <Loading />;
  if (data.error) return <ErrorBox error={data.error} />;
  const c = data.data;
  if (!c) return <Loading />;
  const header = (
    <div className="page-head">
      <div className="comparison-heading">
        <h1>看清这次变化</h1>
        <div className="comparison-builds">
          <p>
            <strong>基线构建</strong>
            <span>
              {c.base_build_id ? (
                <ComparisonBuildLink
                  id={c.base_build_id}
                  build={baseline.data}
                />
              ) : (
                "无基线"
              )}
            </span>
          </p>
          <p>
            <strong>目标构建</strong>
            <span>
              <ComparisonBuildLink id={c.target_build_id} build={target.data} />
            </span>
          </p>
        </div>
      </div>
      <Space>
        <Status value={c.status} />
        <Button onClick={() => setTick((v) => v + 1)}>刷新</Button>
      </Space>
    </div>
  );
  if (!c.result)
    return (
      <>
        {header}
        <Card title="比较尚未完成">
          <p>{c.error_code || "Worker 正在计算，页面会刷新状态。"}</p>
        </Card>
      </>
    );
  const result = c.result;
  return (
    <>
      {header}
      {c.status === "NO_BASELINE" && (
        <Alert
          type="info"
          showIcon
          title="首版无基线：可以查看当前包，增量保持未知。"
        />
      )}
      {!c.comparable && c.base_build_id && (
        <Alert
          type="warning"
          showIcon
          title="跨兼容组比较：差异可查看，自动增长门禁跳过。"
        />
      )}
      <dl className="stats">
        <Metric label="基线 APK 实测">
          <Bytes value={result.old_apk_bytes} />
        </Metric>
        <Metric label="目标 APK 实测">
          <Bytes value={result.new_apk_bytes} />
        </Metric>
        <Metric
          label="APK 净增量"
          emphasized
          description={
            <>
              <span>
                {result.growth_percent == null
                  ? "增幅未知"
                  : `${result.growth_percent.toFixed(2)}%`}
              </span>
              <Status value={result.quality_gate} />
            </>
          }
        >
          <Bytes value={result.delta_apk_bytes} delta />
        </Metric>
      </dl>
      <Card className="comparison-context">
        <Descriptions
          size="small"
          column={{ xs: 1, sm: 2, lg: 3 }}
          items={[
            {
              key: "reason",
              label: "基线选择理由",
              children: c.selection_reason,
            },
            {
              key: "git",
              label: "Git 证据",
              children: (
                <>
                  <Status value={result.git_evidence_status} />
                  <Link to="?tab=git">查看变更</Link>
                </>
              ),
            },
            {
              key: "finding",
              label: "原因/告警",
              children:
                result.finding_count == null
                  ? "旧修订未执行规则"
                  : `${result.finding_count} 项（不可相加）`,
            },
          ]}
        />
        {result.warnings?.map((w, i) => (
          <p className="muted" key={i}>
            {w}
          </p>
        ))}
      </Card>
      <Tabs
        destroyOnHidden
        activeKey={tab}
        onChange={(v) =>
          change({ tab: v, offset: "0", q: "", status: "", sort: "" })
        }
        items={[
          {
            key: "growth",
            label: "增长来源",
            children: result.categories?.length ? (
              <GrowthSources
                key={c.comparison_id}
                comparisonId={c.comparison_id}
                categories={result.categories}
              />
            ) : (
              <Blank text="无可比较的物理增量；无基线不能视为零增长。" />
            ),
          },
          {
            key: "unity",
            label: "Unity 资源",
            children: (
              <>
                {tab === "unity" && (
                  <AssetBundleChanges
                    key={c.comparison_id}
                    comparisonId={c.comparison_id}
                  />
                )}
                <Card title="Unity Player 资源差异">
                  <Alert
                    type="info"
                    title="独立 Unity packed 指标，不代表 APK 压缩贡献。"
                  />
                  <p>
                    资源层状态：
                    <Status value={result.unity?.status || "unavailable"} />
                    ；Importer：
                    <Status
                      value={
                        result.unity?.importer_comparison_status ||
                        "unavailable"
                      }
                    />
                  </p>
                  <h3>
                    Unity packed 总变化{" "}
                    <Bytes value={result.unity?.delta_packed_bytes} delta />
                  </h3>
                  {unity.loading ? (
                    <Loading />
                  ) : unity.error ? (
                    <ErrorBox error={unity.error} />
                  ) : unity.data && !unity.data.items.length ? (
                    <Blank
                      text={
                        result.unity?.status === "NO_BASELINE"
                          ? "无基线，无法比较 Unity Player 资源"
                          : "Unity Player 资源没有差异"
                      }
                    />
                  ) : (
                    <Table
                      rowHoverable={false}
                      rowKey="group_key"
                      pagination={false}
                      dataSource={unity.data?.items}
                      columns={[
                        {
                          title: "资源路径",
                          render: (_: unknown, row: UnityChange) => {
                            const paths = row.new_paths.length
                              ? row.new_paths
                              : row.old_paths;
                            return (
                              <div>
                                {paths.length
                                  ? paths.map((path) => (
                                      <div key={path}>{path}</div>
                                    ))
                                  : "未记录源路径"}
                                {row.renamed && row.old_paths.length > 0 && (
                                  <div className="muted">
                                    原路径 {row.old_paths.join("、")}
                                  </div>
                                )}
                                {row.asset_type && (
                                  <div className="muted">{row.asset_type}</div>
                                )}
                              </div>
                            );
                          },
                        },
                        {
                          title: "源 GUID",
                          dataIndex: "source_guid",
                          render: (v: string | null) => v || "无源 GUID",
                        },
                        { title: "状态", dataIndex: "status" },
                        ...(
                          [
                            "old_packed_bytes",
                            "new_packed_bytes",
                            "delta_packed_bytes",
                          ] as const
                        ).map((k) => ({
                          title: {
                            old_packed_bytes: "旧 packed",
                            new_packed_bytes: "新 packed",
                            delta_packed_bytes: "packed 增量",
                          }[k],
                          dataIndex: k,
                          render: (v: number | null) => (
                            <Bytes
                              value={v}
                              delta={k === "delta_packed_bytes"}
                            />
                          ),
                        })),
                      ]}
                    />
                  )}
                  <Pager
                    offset={offset}
                    next={unity.data?.next_offset}
                    onChange={(n) => change({ offset: String(n) })}
                  />
                </Card>
              </>
            ),
          },
          {
            key: "config",
            label: "配置差异",
            children: (
              <Card>
                <Alert
                  type="info"
                  title="核对两次构建的打包设置"
                  description={
                    <>
                      <div>
                        旧值和新值分别来自基线与目标构建。可查看 Unity 版本、CPU
                        架构、脚本后端、代码裁剪和压缩设置的变化。
                      </div>
                      <div>
                        例如目标构建新增 <code>armeabi-v7a</code>
                        ，可到「增长来源 → 原生库」核对新增的 <code>
                          .so
                        </code>{" "}
                        和实际占用大小。
                      </div>
                      <div>「缺失/未知」表示那次构建没有记录该设置。</div>
                    </>
                  }
                />
                <Table
                  rowHoverable={false}
                  rowKey="field"
                  pagination={false}
                  dataSource={result.config_changes}
                  columns={[
                    { title: "字段", dataIndex: "field" },
                    {
                      title: "旧值",
                      render: (_: unknown, r: ConfigChange) =>
                        r.old_missing ? "缺失/未知" : <Json value={r.old} />,
                    },
                    {
                      title: "新值",
                      render: (_: unknown, r: ConfigChange) =>
                        r.new_missing ? "缺失/未知" : <Json value={r.new} />,
                    },
                  ]}
                />
                <p className="muted">
                  列表仅预览字段值，完整元数据可从两端构建下载。
                </p>
              </Card>
            ),
          },
          {
            key: "git",
            label: "Git 变更",
            children: tab === "git" && (
              <GitChanges key={c.comparison_id} id={c.comparison_id} />
            ),
          },
          {
            key: "ai",
            label: "AI 分析",
            children: tab === "ai" && (
              <AIAnalysis
                key={c.comparison_id}
                comparisonId={c.comparison_id}
                admin={project.data?.role === "admin"}
                onFinding={setSelected}
              />
            ),
          },
          {
            key: "findings",
            label: "原因与证据",
            children: (
              <Card>
                <Alert
                  type="info"
                  title="这些发现可能重叠，不可求和。人工确认不会把相关性升级为确定因果。"
                />
                <Space wrap className="table-tools">
                  <Input.Search
                    aria-label="证据对象搜索"
                    defaultValue={q}
                    placeholder="搜索证据对象"
                    onSearch={(v) => change({ q: v, offset: "0" })}
                  />
                  <Select
                    aria-label="发现类型"
                    allowClear
                    value={ruleId || undefined}
                    placeholder="全部发现类型"
                    style={{ width: 200 }}
                    onChange={(v) => change({ rule_id: v || "", offset: "0" })}
                    options={Object.keys(result.finding_counts ?? {})
                      .sort()
                      .map((value) => ({
                        value,
                        label: findingTypeLabels[value] ?? value,
                      }))}
                  />
                  <Select
                    aria-label="置信等级"
                    allowClear
                    value={confidence || undefined}
                    placeholder="全部置信等级"
                    style={{ width: 190 }}
                    onChange={(v) =>
                      change({ confidence: v || "", offset: "0" })
                    }
                    options={[
                      { value: "observed", label: "已观测事实" },
                      { value: "correlated", label: "有证据关联" },
                      { value: "hypothesis", label: "待验证假设" },
                    ]}
                  />
                </Space>
                {findings.data?.truncated && (
                  <Alert
                    type="warning"
                    title="发现超过存储上限，仅展示前 5000 项；不能作为完整原因清单。"
                  />
                )}
                {findings.data?.rules_version !== undefined && (
                  <p className="muted">
                    冻结规则配置 v{findings.data.rules_version}
                  </p>
                )}
                {findings.loading ? (
                  <Loading />
                ) : findings.error ? (
                  <ErrorBox error={findings.error} />
                ) : (
                  findings.data?.items.map((item) => (
                    <article key={item.id} className="finding">
                      <Space wrap>
                        <Status value={item.finding.confidence} />
                        <Status value={item.finding.review_state} />
                        <span className="muted">
                          {item.finding.rule_id} · v{item.finding.rule_version}
                        </span>
                      </Space>
                      <h3>{findingTitle(item)}</h3>
                      <p>{item.finding.explanation}</p>
                      {item.finding.rule_id === "DUPLICATE_ENTRY_CONTENT" ? (
                        <p>
                          <code>{item.finding.subject.key}</code>
                        </p>
                      ) : (
                        <>
                          <code>{item.finding.subject.key}</code>
                          <p>
                            {item.finding.metric}{" "}
                            {item.finding.delta_bytes !== null && (
                              <Bytes value={item.finding.delta_bytes} delta />
                            )}
                          </p>
                        </>
                      )}
                      <Button onClick={() => setSelected(item.id)}>
                        查看证据
                      </Button>
                    </article>
                  ))
                )}
                {findings.data && !findings.data.items.length && (
                  <Blank
                    text={
                      ruleId || confidence || q
                        ? "没有符合筛选条件的发现"
                        : result.finding_count == null
                          ? "此比较尚未生成发现，可由管理员重新分析。"
                          : "没有发现记录"
                    }
                  />
                )}
                <Pager
                  offset={offset}
                  next={findings.data?.next_offset}
                  onChange={(n) => change({ offset: String(n) })}
                />
              </Card>
            ),
          },
        ]}
      />
      <Drawer
        title="原因与证据"
        open={!!selected}
        onClose={() => {
          setSelected(undefined);
          setError(undefined);
        }}
        width={650}
      >
        {detail.loading ? (
          <Loading />
        ) : detail.error ? (
          <ErrorBox error={detail.error} />
        ) : (
          detail.data && (
            <>
              <h2 className="finding-title">{findingTitle(detail.data)}</h2>
              <Status value={detail.data.finding.confidence} />
              <Status value={detail.data.finding.review_state} />
              <p>{detail.data.finding.explanation}</p>
              {detail.data.evidence.map((e, i) => (
                <Card key={i} title={`证据 ${i + 1} · ${e.artifact_role}`}>
                  <p>{e.summary}</p>
                  <EvidenceLocator proof={e} />
                  {e.sources.map((s, n) => (
                    <section key={n}>
                      <Link to={`/builds/${s.build_id}`}>
                        来源构建 {s.build_id.slice(0, 8)}
                      </Link>{" "}
                      · {s.state}
                      {s.download_url && (
                        <>
                          {" "}
                          · <a href={s.download_url}>下载原始证据</a>
                        </>
                      )}
                      {isDuplicateEvidence(s.value) ? (
                        <DuplicateSources data={s.value} />
                      ) : (
                        <Json value={s.value} />
                      )}
                    </section>
                  ))}
                </Card>
              ))}
              <h3>待验证事项</h3>
              {detail.data.finding.suggested_checks.map((s, i) => (
                <p key={i}>{s}</p>
              ))}
              {error && <ErrorBox error={error} />}
              <Space>
                {["confirmed", "rejected", "unreviewed"].map((state) => (
                  <Button
                    key={state}
                    disabled={project.data?.role !== "admin"}
                    onClick={async () => {
                      try {
                        await api(`/findings/${selected}/review`, {
                          method: "PUT",
                          body: { review_state: state },
                          headers: {
                            "If-Match": `"${detail.data!.review_version}"`,
                          },
                        });
                        setTick((v) => v + 1);
                      } catch (e) {
                        setError(e as Error);
                      }
                    }}
                  >
                    {
                      (
                        {
                          confirmed: "确认发现",
                          rejected: "拒绝发现",
                          unreviewed: "恢复未复核",
                        } as Record<string, string>
                      )[state]
                    }
                  </Button>
                ))}
              </Space>
              <p className="muted">仅项目管理员可以复核，操作保留审计记录。</p>
            </>
          )
        )}
      </Drawer>
    </>
  );
}
function SettingsPage() {
  const { key } = useParams();
  const { offset, change } = useFilters();
  const [tick, setTick] = useState(0);
  const data = useData<Rules>(`/projects/${key}/rules`, tick);
  const project = useData<Project>(`/projects/${key}`);
  const [error, setError] = useState<Error>();
  const [saved, setSaved] = useState(false);
  const [auditTick, setAuditTick] = useState(0);
  const audit = useData<
    Page<{ id: string; action: string; actor: string; created_at: string }>
  >(
    project.data?.role === "admin"
      ? `/projects/${key}/audit?limit=25&offset=${offset}`
      : null,
    tick + auditTick,
  );
  if (data.loading || project.loading) return <Loading />;
  if (data.error || project.error)
    return <ErrorBox error={(data.error || project.error)!} />;
  const r = data.data!;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>项目设置</h1>
          <p>
            <Link to={`/projects/${key}`}>{project.data?.name}</Link> · 配置版本{" "}
            {r.version}
          </p>
        </div>
      </div>
      {project.data?.role !== "admin" && (
        <Alert
          type="warning"
          title="只读：只有项目管理员可修改规则及查看审计。"
        />
      )}
      {error && (
        <ErrorBox
          error={error}
          retry={() => {
            setError(undefined);
            setTick((v) => v + 1);
          }}
        />
      )}
      {saved && (
        <Alert type="success" title="配置已保存；旧比较保留其冻结版本。" />
      )}
      <ProjectStorage
        key={project.data!.key}
        project={project.data!}
        onAudit={() => setAuditTick((n) => n + 1)}
      />
      <Card title="保留策略（运行配置）">
        <p>
          APK：{project.data?.retention_days?.apk} 天；JSON：
          {project.data?.retention_days?.reports} 天；派生指标：
          {project.data?.retention_days?.metrics} 天。
        </p>
        <p>
          按保留策略清理时，<span>{project.data?.raw_protection}</span>
        </p>
        <p className="muted">
          自动清理已关闭。手动清理旧 APK 可单独设置天数。事后添加 pin
          无法恢复已过期文件。
        </p>
      </Card>
      <Card title="advisory 阈值与基线">
        <Form
          key={r.version}
          className="rules-form"
          layout="vertical"
          disabled={project.data?.role !== "admin"}
          initialValues={{
            ...r.settings,
            growth_percent: r.settings.growth_basis_points / 100,
          }}
          onFinish={async (
            values: Rules["settings"] & { growth_percent: number },
          ) => {
            setError(undefined);
            setSaved(false);
            try {
              await api(`/projects/${key}/rules`, {
                method: "PUT",
                headers: { "If-Match": `"${r.version}"` },
                body: {
                  growth_bytes: values.growth_bytes,
                  growth_basis_points: Math.round(values.growth_percent * 100),
                  absolute_budget_bytes: values.absolute_budget_bytes ?? null,
                  fixed_baseline_id: values.fixed_baseline_id || null,
                },
              });
              setSaved(true);
              setTick((v) => v + 1);
            } catch (e) {
              setError(e as Error);
            }
          }}
        >
          <Form.Item
            name="absolute_budget_bytes"
            label="APK 绝对预算（整数 bytes，留空表示未配置）"
          >
            <InputNumber
              aria-label="APK 绝对预算"
              min={0}
              max={Number.MAX_SAFE_INTEGER}
              precision={0}
              style={{ width: "100%" }}
            />
          </Form.Item>
          <div className="rules-thresholds">
            <Form.Item
              name="growth_bytes"
              label="净增长阈值（整数 bytes，5 MiB = 5242880）"
              rules={[{ required: true }]}
            >
              <InputNumber
                aria-label="净增长阈值"
                min={0}
                max={Number.MAX_SAFE_INTEGER}
                precision={0}
                style={{ width: "100%" }}
              />
            </Form.Item>
            <Form.Item
              name="growth_percent"
              label="增幅阈值（%，与字节阈值同时满足）"
              rules={[{ required: true }]}
            >
              <InputNumber
                aria-label="增幅阈值"
                min={0}
                max={10000}
                precision={2}
                style={{ width: "100%" }}
              />
            </Form.Item>
          </div>
          <Form.Item
            name="fixed_baseline_id"
            label="固定基线 Build ID（留空自动选择）"
          >
            <Input aria-label="固定基线" />
          </Form.Item>
          <Button htmlType="submit" type="primary">
            保存规则
          </Button>
        </Form>
        <p className="muted">
          配置影响新比较，不改变已发布报告。跨组和缺少基线时跳过增长门禁；绝对预算独立评估。
        </p>
      </Card>
      {project.data?.role === "admin" && (
        <Card title="最近审计">
          {audit.error ? (
            <ErrorBox error={audit.error} />
          ) : (
            <Table
              rowHoverable={false}
              rowKey="id"
              pagination={false}
              dataSource={audit.data?.items}
              columns={[
                { title: "操作", dataIndex: "action" },
                { title: "操作人标识", dataIndex: "actor" },
                { title: "UTC 时间", dataIndex: "created_at" },
              ]}
            />
          )}
          <Pager
            offset={offset}
            next={audit.data?.next_offset}
            onChange={(n) => change({ offset: String(n) })}
          />
        </Card>
      )}
    </>
  );
}
export default function App() {
  const [user, setUser] = useState<Session | null>();
  const locationPath = useLocation().pathname;
  const inSettings = locationPath.startsWith("/settings/");
  const gitProjects = useData<{ items: Pick<Project, "name" | "key">[] }>(
    user ? "/settings/git/projects" : null,
  );
  const canGit = !!gitProjects.data?.items.length;
  const [error, setError] = useState<Error>();
  const navigate = useNavigate();
  useEffect(() => {
    let active = true;
    api<Session>("/auth/me")
      .then((u) => {
        if (active) {
          setCsrf(u.csrf_token);
          setUser(u);
        }
      })
      .catch((e) => {
        if (active) {
          if (e.status === 401) setUser(null);
          else setError(e);
        }
      });
    return () => {
      active = false;
    };
  }, []);
  if (error)
    return (
      <main className="content">
        <ErrorBox error={error} retry={() => location.reload()} />
      </main>
    );
  if (user === undefined) return <Loading />;
  if (user === null)
    return (
      <Login
        done={(account) => {
          setUser(account);
          if (!inSettings) navigate("/projects");
        }}
      />
    );
  return (
    <div className="shell">
      <aside className="sidebar">
        <Link className="brand" to="/projects">
          <Brand />
        </Link>
        <nav aria-label="主导航">
          <Link
            className="nav-link"
            to="/projects"
            aria-current={!inSettings ? "page" : undefined}
          >
            项目与构建
          </Link>
          {(user.can_manage_ai || canGit) && (
            <Link
              className="nav-link"
              to={user.can_manage_ai ? "/settings/ai" : "/settings/git"}
              aria-current={inSettings ? "page" : undefined}
            >
              系统设置
            </Link>
          )}
        </nav>
      </aside>
      <section className="body">
        <header className="app-topbar">
          <span className="app-title">构建体积分析平台</span>
          <Space className="account">
            <span className="account-name" title={user.username}>
              {user.username}
            </span>
            <Button
              onClick={async () => {
                try {
                  await api("/auth/logout", { method: "POST" });
                  setCsrf("");
                  setUser(null);
                  navigate("/login");
                } catch (e) {
                  setError(e as Error);
                }
              }}
            >
              退出登录
            </Button>
          </Space>
        </header>
        <main className="content">
          <Routes>
            <Route path="/projects" element={<Projects />} />
            <Route
              path="/settings/:section"
              element={
                <section className="ai-config-page">
                  <div className="page-head">
                    <h1>系统设置</h1>
                  </div>
                  <Tabs
                    activeKey={locationPath}
                    onChange={(next) => navigate(next)}
                    items={[
                      ...(user.can_manage_ai
                        ? [{ key: "/settings/ai", label: "AI 服务" }]
                        : []),
                      ...(canGit
                        ? [{ key: "/settings/git", label: "Git 仓库" }]
                        : []),
                    ]}
                  />
                  {locationPath === "/settings/ai" && user.can_manage_ai ? (
                    <AISettings />
                  ) : gitProjects.error ? (
                    <ErrorBox error={gitProjects.error} />
                  ) : !gitProjects.data ? (
                    <Loading />
                  ) : locationPath === "/settings/git" && canGit ? (
                    <GitSettings projects={gitProjects.data.items} />
                  ) : (
                    <Navigate to="/projects" replace />
                  )}
                </section>
              }
            />
            <Route path="/projects/:key" element={<ProjectPage />} />
            <Route path="/projects/:key/settings" element={<SettingsPage />} />
            <Route path="/builds/:id" element={<BuildPage />} />
            <Route path="/comparisons/:id" element={<ComparisonPage />} />
            <Route path="*" element={<Navigate to="/projects" replace />} />
          </Routes>
        </main>
      </section>
    </div>
  );
}
