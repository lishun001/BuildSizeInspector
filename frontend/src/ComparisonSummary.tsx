import { memo } from "react";
import { Link } from "react-router-dom";
import { Button } from "antd";
import { Bytes, Status } from "./components";
import { Cube, Icon } from "./Visuals";
import type { Build, Comparison, Project } from "./types";

type Meta = Build["metadata"];
function fields(meta?: Meta) {
  const profile = meta?.settings;
  return [
    ["版本", meta ? `${meta.version_name}（${meta.version_code}）` : null],
    ["分支", meta?.branch],
    [
      "CI 任务",
      meta ? `${meta.ci.instance_id} / ${meta.ci.job_full_name}` : null,
    ],
    ["构建变体", meta?.variant],
    ["Unity", profile?.unity_version],
    ["架构", profile?.architectures?.join("、")],
    ["脚本后端", profile?.scripting_backend],
    [
      "开发模式",
      profile?.development_build == null
        ? null
        : profile.development_build
          ? "开发构建"
          : "非开发构建",
    ],
  ] as const;
}
function BuildDetails({
  comparison: c,
  base,
  target,
}: {
  comparison: Comparison;
  base?: Build;
  target?: Build;
}) {
  const left = fields(base?.metadata);
  const right = fields(target?.metadata);
  const reason: Record<string, string> = {
    nearest_earlier_build: "最近的同配置构建",
    fixed_baseline: "固定基线",
    manual: "手动选择",
  };
  return (
    <details className="build-details">
      <summary>构建详情</summary>
      <div className="detail-grid">
        <strong>配置项</strong>
        <strong>基线构建</strong>
        <strong>目标构建</strong>
        {left.map(([name, old], i) => {
          const current = right[i][1];
          return (
            <div className="config-line" key={name}>
              <span>{name}</span>
              {old != null && old === current ? (
                <span className="shared-field">{old}</span>
              ) : (
                <>
                  <span>{c.base_build_id ? (old ?? "未采集") : "无基线"}</span>
                  <span>{current ?? "未采集"}</span>
                </>
              )}
            </div>
          );
        })}
        <span>基线选择理由</span>
        <span className="shared-field">
          {reason[c.selection_reason] || c.selection_reason || "未知"}
        </span>
      </div>
    </details>
  );
}

function BuildValue({
  label,
  id,
  build,
  bytes,
}: {
  label: string;
  id: string | null;
  build?: Build;
  bytes: number | null;
}) {
  return (
    <section className="build-value">
      <p className="compare-kicker">
        {label}
        {id ? (
          <Link to={"/builds/" + id}>
            {build?.metadata
              ? "构建 #" + build.metadata.ci.build_number
              : "构建 " + id.slice(0, 8)}
          </Link>
        ) : (
          "无基线"
        )}
      </p>
      <div className="headline-value">
        <Bytes value={bytes} />
      </div>
      <div className="summary-note">
        APK 实测
        {build?.analysis_state === "PARTIAL" && <Status value="PARTIAL" />}
      </div>
    </section>
  );
}

function rateText(percent: number | null, delta: number | null) {
  if (percent == null || delta == null || !Number.isFinite(percent))
    return "变化率未知";
  if (delta && Math.abs(percent) < 0.01)
    return (delta > 0 ? "增长" : "减少") + " <0.01%";
  return (percent > 0 ? "+" : "") + percent.toFixed(2) + "%";
}

export function ComparisonHeading({
  project,
  comparison,
  refresh,
}: {
  project?: Project;
  comparison: Comparison;
  refresh: () => void;
}) {
  return (
    <header className="compare-head">
      <h1>版本对比</h1>
      {project && (
        <Link className="project-back" to={"/projects/" + project.key}>
          {project.name}
        </Link>
      )}
      <Status value={comparison.status} />
      <Button
        className="refresh"
        onClick={refresh}
        icon={<Icon name="refresh" size={16} />}
      >
        刷新
      </Button>
    </header>
  );
}

export const ComparisonSummary = memo(function ComparisonSummary({
  comparison: c,
  base,
  target,
}: {
  comparison: Comparison;
  base?: Build;
  target?: Build;
}) {
  const result = c.result!;
  const current = fields(target?.metadata);
  const shared = fields(base?.metadata)
    .slice(4)
    .filter(([, v], i) => v != null && v === current[4 + i][1])
    .map(([name, v]) => (name === "Unity" ? "Unity " + v : v));
  return (
    <>
      <div className="compare-summary">
        <div className="compare-metrics">
          <BuildValue
            label="基线构建"
            id={c.base_build_id}
            build={base}
            bytes={result.old_apk_bytes}
          />
          <Icon name="right" size={24} />
          <BuildValue
            label="目标构建"
            id={c.target_build_id}
            build={target}
            bytes={result.new_apk_bytes}
          />
          <Icon name="right" size={24} />
          <section className="build-value">
            <p className="compare-kicker">APK 净变化</p>
            <div className="headline-value">
              {result.delta_apk_bytes == null ? (
                "未知"
              ) : (
                <Bytes value={result.delta_apk_bytes} delta />
              )}
            </div>
            <div className="summary-note">
              <span>
                {rateText(result.growth_percent, result.delta_apk_bytes)}
              </span>
              <Status value={result.quality_gate || "NOT_EVALUATED"} />
              {result.absolute_budget_gate &&
                result.absolute_budget_gate !== "NOT_CONFIGURED" && (
                  <span>
                    绝对预算 <Status value={result.absolute_budget_gate} />
                  </span>
                )}
            </div>
          </section>
        </div>
        <Cube />
        <div className="build-meta-line">
          {shared.length > 0 && (
            <span className="muted">共同配置　{shared.join("　·　")}</span>
          )}
          <BuildDetails comparison={c} base={base} target={target} />
        </div>
      </div>
      <div className="comparison-context">
        <div className="evidence-links">
          <Icon name="git" />
          <span>Git 证据</span>
          <Status value={result.git_evidence_status || "missing"} />
          <Link to="?tab=git">查看变更</Link>
          <Link className="alert-link" to="?tab=findings">
            <Icon name="alert" size={16} />
            原因与告警{" "}
            <b>
              {result.finding_count == null
                ? "未执行规则"
                : result.finding_count + " 项"}
            </b>
          </Link>
          <span className="muted">可能重叠，不可相加</span>
        </div>
        {result.warnings?.map((warning, i) => (
          <p className="muted" key={i}>
            {warning}
          </p>
        ))}
      </div>
    </>
  );
});
