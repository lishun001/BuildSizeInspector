import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { Alert, Button, Card, Input, Select } from "antd";
import { api } from "./api";
import {
  Blank,
  Bytes,
  Chart,
  ErrorBox,
  Loading,
  Pager,
  Status,
  useData,
  useFilters,
} from "./components";
import { DataTable } from "./Layout";
import { Cube, Icon } from "./Visuals";
import type { Build, Comparison, History, Page, Project } from "./types";

function Baseline({ latest, rows }: { latest: History; rows: History[] }) {
  const comparison = useData<Comparison>(
    latest.comparison_id ? "/comparisons/" + latest.comparison_id : null,
  );
  const baseId = comparison.data?.base_build_id;
  const known = rows.find((row) => row.build_id === baseId);
  const base = useData<Build>(baseId && !known ? "/builds/" + baseId : null);
  if (!latest.analysis_revision) return <>构建尚无可用分析</>;
  if (comparison.loading || base.loading) return <>读取基线…</>;
  if (comparison.error || base.error)
    return (
      <Button
        type="link"
        size="small"
        onClick={comparison.error ? comparison.retry : base.retry}
      >
        基线读取失败，重试
      </Button>
    );
  if (!baseId)
    return (
      <>
        {comparison.data?.status === "NO_BASELINE"
          ? "无可用基线"
          : "基线未记录"}
      </>
    );
  return (
    <>
      基线{" "}
      <Link to={"/builds/" + baseId}>
        构建 #
        {known?.build_number ??
          base.data?.metadata?.ci.build_number ??
          baseId.slice(0, 8)}
      </Link>
    </>
  );
}

function Highlights({
  latest,
  rows,
  pageOnly,
}: {
  latest?: History;
  rows: History[];
  pageOnly: boolean;
}) {
  return (
    <section className="highlights" aria-label="构建摘要">
      <article className="summary-card latest-card">
        <Cube />
        <h2>
          <Icon name="cube" />
          {pageOnly ? "本页最新 APK 实测" : "最新 APK 实测"}
        </h2>
        <div className="headline-value">
          <Bytes value={latest?.apk_file_bytes} />
        </div>
        <div className="summary-note">
          {latest ? (
            <>
              <Link to={"/builds/" + latest.build_id}>
                构建 #{latest.build_number}
              </Link>
              <Status value={latest.analysis_state} />
            </>
          ) : (
            "尚无构建"
          )}
        </div>
      </article>
      <article className="summary-card">
        <h2>
          <Icon name="delta" />
          相对冻结基线 · APK 净增量
        </h2>
        <div className="headline-value">
          <Bytes value={latest?.delta_apk_bytes} delta />
        </div>
        <div className="summary-note">
          {latest ? <Baseline latest={latest} rows={rows} /> : "尚无基线"}
        </div>
      </article>
      <article className="summary-card finding-card">
        <h2>
          <Icon name="alert" />
          原因与告警
        </h2>
        <div className="headline-value">
          {latest?.finding_count == null ? (
            "—"
          ) : (
            <>
              {latest.finding_count}
              <small>项</small>
            </>
          )}
        </div>
        <div className="summary-note">
          {latest?.finding_count == null ? (
            "尚无规则结果"
          ) : (
            <>
              条目可能重叠，不可相加
              {latest.comparison_id && (
                <Link
                  to={"/comparisons/" + latest.comparison_id + "?tab=findings"}
                >
                  查看详情 <Icon name="right" size={15} />
                </Link>
              )}
            </>
          )}
        </div>
      </article>
    </section>
  );
}

type ChangeFilters = (values: Record<string, string>) => void;
function CompareForm({
  rows,
  params,
  change,
}: {
  rows: History[];
  params: URLSearchParams;
  change: ChangeFilters;
}) {
  const [error, setError] = useState<Error>();
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const form = useRef<HTMLFormElement>(null);
  const request = useRef<{
    pair: string;
    key: string;
    controller?: AbortController;
  } | null>(null);
  const choices = rows.filter((row) => row.analysis_revision);
  const base = choices.find((r) => r.build_id === params.get("base"));
  const target = choices.find((r) => r.build_id === params.get("target"));
  const options = choices.map((r) => ({
    value: r.build_id,
    label: "#" + r.build_number + " · " + r.variant,
  }));
  const reason =
    choices.length < 2
      ? "本页至少需要两次已分析的构建。"
      : !base || !target
        ? "请选择基线和目标构建。"
        : base === target
          ? "请选择两个不同的构建。"
          : "";
  useEffect(() => () => request.current?.controller?.abort(), []);
  useEffect(() => {
    if (location.hash === "#compare") {
      form.current?.focus({ preventScroll: true });
      form.current?.scrollIntoView({ block: "nearest" });
    }
  }, [location.hash, location.key]);
  async function submit() {
    if (!base || !target || reason || request.current?.controller) return;
    const pair = base.build_id + ":" + target.build_id;
    if (request.current?.pair !== pair)
      request.current = { pair, key: crypto.randomUUID() };
    const controller = new AbortController();
    request.current.controller = controller;
    setBusy(true);
    setError(undefined);
    try {
      const c = await api<{ comparison_id: string }>("/comparisons", {
        method: "POST",
        signal: controller.signal,
        body: {
          base_build_id: base.build_id,
          target_build_id: target.build_id,
        },
        headers: { "Idempotency-Key": request.current.key },
      });
      if (!controller.signal.aborted)
        navigate("/comparisons/" + c.comparison_id);
    } catch (e) {
      if (!controller.signal.aborted) setError(e as Error);
    } finally {
      if (!controller.signal.aborted) {
        request.current.controller = undefined;
        setBusy(false);
      }
    }
  }
  return (
    <Card
      className="compare-panel"
      title={
        <>
          <Icon name="compare" />
          版本对比
        </>
      }
    >
      <form
        className="compare-form"
        ref={form}
        tabIndex={-1}
        id="compare"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label htmlFor="compare-base">基线构建</label>
        <Select
          id="compare-base"
          aria-label="基线构建"
          placeholder="选择基线"
          disabled={busy}
          value={base?.build_id}
          onChange={(v) => {
            setError(undefined);
            change({ base: v });
          }}
          options={options}
        />
        <label htmlFor="compare-target">目标构建</label>
        <Select
          id="compare-target"
          aria-label="目标构建"
          placeholder="选择目标"
          disabled={busy}
          value={target?.build_id}
          onChange={(v) => {
            setError(undefined);
            change({ target: v });
          }}
          options={options}
        />
        <div className="compare-hint" aria-live="polite">
          {error ? (
            <Alert type="error" title={error.message} />
          ) : (
            reason ||
            (!base?.compatibility_key ||
            base.compatibility_key !== target?.compatibility_key
              ? "跨配置组或配置不完整，跳过自动增长门禁。"
              : "两次构建属于同一兼容组。")
          )}
        </div>
        <Button
          type="primary"
          block
          htmlType="submit"
          loading={busy}
          disabled={!!reason || busy}
          icon={<Icon name="compare" />}
        >
          {error ? "重试对比" : "开始对比"}
        </Button>
      </form>
    </Card>
  );
}

function Trend({
  url,
  rows,
  variant,
  group,
  change,
}: {
  url: string;
  rows: History[];
  variant: string;
  group: string;
  change: ChangeFilters;
}) {
  const candidates = rows.filter((r) => r.compatibility_key);
  const chosen =
    candidates.find((r) => r.build_id === group) ??
    (variant ? candidates[0] : undefined);
  const trend = useData<{
    state: string;
    items: { build_number: string; apk_file_bytes: number | null }[];
  }>(
    variant && !chosen
      ? null
      : url +
          "/trend" +
          (chosen
            ? "?reference_build_id=" + encodeURIComponent(chosen.build_id)
            : ""),
  );
  const items = trend.data?.items || [];
  return (
    <Card
      className="trend-panel"
      title={
        <>
          <Icon name="chart" />
          同配置组趋势
        </>
      }
      extra={
        <Select
          aria-label="趋势配置组"
          placeholder="最近可比构建"
          className="trend-select"
          value={chosen?.build_id}
          onChange={(v) => change({ group: v || "" })}
          allowClear
          options={candidates.map((r) => ({
            value: r.build_id,
            label: "构建 #" + r.build_number + " · " + r.variant,
          }))}
        />
      }
    >
      {trend.loading ? (
        <Loading />
      ) : trend.error ? (
        <ErrorBox error={trend.error} retry={trend.retry} />
      ) : items.some((r) => r.apk_file_bytes != null) ? (
        <Chart
          label="同兼容组 APK 实测大小"
          kind="line"
          labels={items.map((r) => "#" + r.build_number)}
          values={items.map((r) => r.apk_file_bytes)}
        />
      ) : (
        <Blank text="尚无硬兼容字段完整的成功分析，无法绘制同组趋势。" />
      )}
      <p className="muted">
        仅连接同一 ABI、开发模式、脚本后端和分支的可比构建。未分析点留空。
      </p>
    </Card>
  );
}

export function ProjectPage() {
  const { key } = useParams();
  const navigate = useNavigate();
  const { params, change, offset } = useFilters();
  const url = "/projects/" + encodeURIComponent(key || "");
  const project = useData<Project>(url);
  const history = useData<Page<History>>(
    url + "/builds?limit=25&offset=" + offset,
  );
  const [search, setSearch] = useState("");
  if (project.error)
    return <ErrorBox error={project.error} retry={project.retry} />;
  if (project.loading || history.loading) return <Loading />;
  const all = history.data?.items || [];
  const variants = [...new Set(all.map((r) => r.variant))];
  const variant = variants.find((v) => v === params.get("variant")) || "";
  const rows = variant ? all.filter((r) => r.variant === variant) : all;
  const q = search.trim().toLowerCase();
  const filtered = rows.filter((r) =>
    ("#" + r.build_number + " " + r.variant).toLowerCase().includes(q),
  );
  function reset(values: Record<string, string>) {
    setSearch("");
    change({ base: "", target: "", group: "", variant: "", ...values });
  }
  return (
    <div className="overview">
      <header className="project-head">
        <h1>{project.data?.name}</h1>
        <Status value={project.data?.environment || "unknown"} />
        <Select
          aria-label="构建变体（本页）"
          className="variant-select"
          popupMatchSelectWidth={false}
          value={variant}
          onChange={(v) => reset({ variant: v })}
          options={[
            { value: "", label: "全部变体（本页）" },
            ...variants.map((v) => ({ value: v, label: v })),
          ]}
        />
        <Button
          className="manage-project"
          icon={<Icon name="settings" />}
          onClick={() => navigate(url + "/settings")}
        >
          磁盘空间、规则与审计
        </Button>
      </header>
      {history.error ? (
        <ErrorBox error={history.error} retry={history.retry} />
      ) : (
        <>
          <Highlights
            latest={rows[0]}
            rows={all}
            pageOnly={!!offset || !!variant}
          />
          <div className="project-workspace">
            <Trend
              url={url}
              rows={rows}
              variant={variant}
              group={params.get("group") || ""}
              change={change}
            />
            <CompareForm
              key={variant + ":" + offset}
              rows={rows}
              params={params}
              change={change}
            />
          </div>
          <Card
            className="recent"
            title={
              <>
                <Icon name="history" />
                最近构建
              </>
            }
            extra={
              <Input
                allowClear
                prefix={<Icon name="search" size={16} />}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="筛选本页构建号或变体"
                aria-label="筛选本页构建号或变体"
              />
            }
          >
            <DataTable
              rowKey="build_id"
              scroll={{ x: 920 }}
              dataSource={filtered}
              locale={{
                emptyText: q
                  ? "本页没有匹配的构建"
                  : "暂时没有构建，等待 Jenkins 上报",
              }}
              columns={[
                {
                  title: "构建号",
                  width: 114,
                  fixed: "start",
                  dataIndex: "build_number",
                  render: (n: string, r: History) => (
                    <Link to={"/builds/" + r.build_id}>#{n}</Link>
                  ),
                },
                {
                  title: "变体",
                  dataIndex: "variant",
                  className: "variant-cell",
                },
                {
                  title: "完成时间",
                  dataIndex: "build_completed_at",
                  render: (v: string | null) =>
                    v
                      ? new Date(v).toLocaleString("zh-CN", { hour12: false })
                      : "未记录",
                },
                {
                  title: "分析状态",
                  dataIndex: "analysis_state",
                  render: (v: string) => <Status value={v} />,
                },
                {
                  title: "APK 实测",
                  align: "right",
                  dataIndex: "apk_file_bytes",
                  render: (v: number | null) => <Bytes value={v} />,
                },
                {
                  title: "版本对比",
                  align: "right",
                  render: (_, r) =>
                    r.comparison_id ? (
                      <Link to={"/comparisons/" + r.comparison_id}>
                        查看差异 <Icon name="right" size={15} />
                      </Link>
                    ) : (
                      "尚未生成"
                    ),
                },
              ]}
            />
            <Pager
              offset={offset}
              next={history.data?.next_offset}
              onChange={(n) => reset({ offset: String(n) })}
            />
          </Card>
        </>
      )}
    </div>
  );
}
