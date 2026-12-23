import { memo, useEffect, useState, type ReactNode } from "react";
import { Alert, Button, Card, Input, Space } from "antd";
import { Link } from "react-router-dom";
import { api } from "./api";
import {
  Bytes,
  Chart,
  ErrorBox,
  Json,
  Loading,
  Status,
  useData,
} from "./components";

type Point = { build_id: string; number: string; bytes: number };
type Fact = {
  id: number;
  title: string;
  kind: string;
  status?: string;
  metric?: string;
  old_bytes?: number | null;
  new_bytes?: number | null;
  delta_bytes?: number | null;
  growth_bytes?: number | null;
  shrink_bytes?: number | null;
  finding_id?: string;
  points?: Point[];
  references?: string[];
  count?: number;
  matched?: number;
  detail?: string;
  bundle?: string;
  head?: string;
  base?: string;
  commits?: string[];
  commit_count?: number;
  file_count?: number;
  matched_files?: number;
  git_source?: string;
  resource_path?: string | null;
  resource_match?: boolean;
  link_reason?: string;
  path_candidate?: boolean;
  still_listed?: boolean | null;
  total_compressed_bytes?: number;
  max_saving_bytes?: number;
  shown?: number;
  category_changes?: Record<string, number>;
  before?: unknown;
  after?: unknown;
  old_settings?: unknown;
  new_settings?: unknown;
  repo?: string;
};
type Insight = {
  section: string;
  text: string;
  evidence: number[];
  confidence: string;
};
type Response = {
  id: string;
  created_at: string;
  model: string;
  question: string | null;
  state: string;
  error_code?: string;
  result: {
    items: Insight[];
    evidence: Fact[];
    omitted: number;
    cached: boolean;
    git_supplement?: boolean;
    selection: {
      keyword: string;
      min_bytes: number;
      scope: string;
      builds: number;
      direction: string;
    };
  } | null;
};
type Data = {
  enabled: boolean;
  model: string | null;
  report: Response | null;
  generation: Response | null;
  messages: Response[];
};
type Props = {
  comparisonId: string;
  admin: boolean;
  onFinding: (id: string) => void;
};
const labels: Record<string, string> = {
  summary: "本次变化",
  growth: "增长来源",
  shrink: "缩减来源",
  risk: "异常与缺口",
  optimization: "优化建议与复测",
  gap: "证据缺口",
  trend: "同组趋势",
  git: "Git 关联",
  dependencies: "依赖与冗余",
  answer: "回答",
  apk: "APK 文件",
  unity: "Unity 资源",
  bundle: "AssetBundle",
  scope: "筛选结果",
  config: "配置变化",
  category: "APK 分类",
  coverage: "采集覆盖",
  finding: "规则证据",
  apk_file_bytes: "APK 实测",
  zip_compressed_bytes: "APK 压缩",
  unity_packed_bytes: "Player 序列化",
  bundle_packed_bytes: "Bundle 内序列化",
  apk_overhead_bytes: "容器开销",
  native_library: "原生库",
  other_assets: "其他 assets",
  android_resource: "Android 资源",
  unity_data: "Unity 数据",
  builtin_bundle: "首包 Bundle",
  apk_overhead: "容器开销",
  manifest_and_metadata: "清单和元数据",
  other: "其他条目",
  ADDED: "新增",
  REMOVED: "移除",
  ADDED_TO_BUILD: "新增入包",
  REMOVED_FROM_BUILD: "移出包",
  CHANGED: "变更",
  MODIFIED: "变更",
  SIZE_CHANGED: "大小变化",
  PACKAGING_CHANGED: "压缩变化",
  UNKNOWN: "未知",
  NO_BASELINE: "无基线",
  COMPARED: "已比较",
  complete: "完整",
  partial: "部分匹配",
  missing: "缺失",
  mismatched_range: "范围不匹配",
  overview: "本次对比",
  largest: "目标大文件",
  added: "仅新增",
  removed: "仅移除",
  any: "全部变化",
  A: "新增",
  D: "移除",
  M: "修改",
  R: "重命名",
};
const errors: Record<string, string> = {
  AI_ACCESS: "模型凭据或额度不可用，请联系管理员。",
  AI_RESPONSE: "模型返回的格式、数值或证据引用未通过校验，请重试。",
  AI_SERVICE: "模型服务暂时不可用，请稍后重试。",
  AI_DISABLED: "模型配置已变更，请联系管理员。",
  AI_INPUT_LIMIT: "证据超出模型输入上限，请缩小提问范围。",
};
function pending(task: Response | null) {
  return task?.state === "RUNNING" || task?.state === "QUEUED";
}

// 收起时只保留摘要，展开后再挂载复制按钮、明细和证据字段。
function EvidenceGroup({
  className,
  summary,
  children,
}: {
  className: string;
  summary: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className={className}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>{summary}</summary>
      {open && children}
    </details>
  );
}

function Evidence({
  fact,
  onFinding,
}: {
  fact: Fact;
  onFinding: Props["onFinding"];
}) {
  return (
    <details className="ai-evidence">
      <summary>
        <span className="muted">{labels[fact.kind]} · </span>
        {labels[fact.title] || fact.title}
        {fact.status && <span> · {labels[fact.status] || fact.status}</span>}
        {fact.count != null && <span> · {fact.count} 处</span>}
        {fact.matched != null && (
          <span>
            {" "}
            · 展示 {fact.shown} / {fact.matched} 项
          </span>
        )}
        {fact.delta_bytes != null && (
          <>
            {" "}
            · <Bytes value={fact.delta_bytes} delta preciseSmallValues />
          </>
        )}
        {fact.kind === "largest" && (
          <>
            {" "}
            · <Bytes value={fact.new_bytes} preciseSmallValues />
          </>
        )}
      </summary>
      {fact.metric && (
        <p>
          {labels[fact.metric] || fact.metric}{" "}
          {fact.bundle && <code>{fact.bundle}</code>}
        </p>
      )}
      {fact.old_bytes !== undefined && (
        <Space wrap>
          基线 <Bytes value={fact.old_bytes} preciseSmallValues />
          目标 <Bytes value={fact.new_bytes} preciseSmallValues />
        </Space>
      )}
      {fact.detail && <p>{fact.detail}</p>}
      {fact.still_listed && <p>该路径仍在目标包的其他 Bundle 中。</p>}
      {fact.kind === "config" && (
        <p>
          基线 <code>{JSON.stringify(fact.before)}</code> → 目标{" "}
          <code>{JSON.stringify(fact.after)}</code>
        </p>
      )}
      {fact.old_settings && fact.new_settings ? (
        <div className="ai-settings">
          <div>
            基线导入设置
            <Json value={fact.old_settings} />
          </div>
          <div>
            目标导入设置
            <Json value={fact.new_settings} />
          </div>
        </div>
      ) : null}
      {fact.max_saving_bytes != null && (
        <p>
          仅留最小一份的理论上限{" "}
          <Bytes value={fact.max_saving_bytes} preciseSmallValues />
          。需验证引用能否合并。
        </p>
      )}
      {fact.references && (
        <ul>
          {fact.references.map((name) => (
            <li key={name}>
              <code>{name}</code>
            </li>
          ))}
        </ul>
      )}
      {fact.resource_match && (
        <p>
          {fact.link_reason || "与本次变化的资源路径或 GUID 匹配"}
          。匹配关系不能单独证明 APK 体积变化。
        </p>
      )}
      {fact.resource_path && <code>{fact.resource_path}</code>}
      {fact.kind === "git" && fact.file_count != null && (
        <p>
          范围内有 {fact.commit_count} 次提交、{fact.file_count}{" "}
          个变更文件，其中 {fact.matched_files} 个与资源相符。
        </p>
      )}
      {fact.kind === "git" &&
        fact.resource_match === false &&
        !fact.path_candidate && (
          <p>同一提交范围内的改动，尚未匹配到变化资源。</p>
        )}
      {fact.path_candidate && <p>仅路径后缀匹配，请核对 Unity 工程根目录。</p>}
      {fact.commits && fact.commits.length > 0 && (
        <p>
          范围内提交（最多显示 5 条）{" "}
          {fact.commits.map((id) => (
            <code key={id}>{id.slice(0, 10)}</code>
          ))}
        </p>
      )}
      {fact.head && (
        <p>
          提交范围{" "}
          <code>
            {fact.base?.slice(0, 10) || "…"} → {fact.head.slice(0, 10)}
          </code>
        </p>
      )}
      {fact.points && (
        <Space wrap>
          {fact.points.map((p) => (
            <Link key={p.build_id} to={`/builds/${p.build_id}`}>
              构建 #{p.number}
            </Link>
          ))}
        </Space>
      )}
      {fact.finding_id && (
        <Button onClick={() => onFinding(fact.finding_id!)}>
          查看原始证据
        </Button>
      )}
      <details>
        <summary>查看证据字段</summary>
        <Json value={fact} />
      </details>
    </details>
  );
}

function Narrative({
  task,
  onFinding,
}: {
  task: Response;
  onFinding: Props["onFinding"];
}) {
  const facts = new Map(task.result?.evidence.map((f) => [f.id, f]));
  if (pending(task))
    return (
      <p role="status">
        {task.state === "QUEUED" ? "等待分析" : "正在分析证据…"}
      </p>
    );
  if (!task.result)
    return (
      <Alert
        type="warning"
        showIcon
        title={errors[task.error_code || ""] || "分析失败，请重试。"}
      />
    );
  const query = task.result.selection;
  return (
    <>
      {task.question && (
        <p className="muted">
          查询范围 · {labels[query.scope]} · {labels[query.direction]}{" "}
          {query.keyword}{" "}
          {query.min_bytes > 0 && (
            <>
              {" "}
              · 至少 <Bytes value={query.min_bytes} preciseSmallValues />
            </>
          )}{" "}
          {query.scope === "trend" && <> · 最近 {query.builds} 次</>}
        </p>
      )}
      {task.result.omitted > 0 && (
        <p className="muted">
          {task.result.omitted} 条模型输出未通过数值或引用校验，已隐藏。
        </p>
      )}
      {task.result.items.map((item, i) => (
        <section key={i} className="ai-insight">
          <h3>
            {labels[item.section]} <Status value={item.confidence} />
          </h3>
          <p>{item.text}</p>
          <EvidenceGroup
            className="ai-references"
            summary={<>查看依据（{item.evidence.length}）</>}
          >
            {item.evidence.map((id) => {
              const fact = facts.get(id);
              return (
                fact && <Evidence key={id} fact={fact} onFinding={onFinding} />
              );
            })}
          </EvidenceGroup>
        </section>
      ))}
    </>
  );
}

const Measurements = memo(function Measurements({
  facts,
  onFinding,
}: {
  facts: Fact[];
  onFinding: Props["onFinding"];
}) {
  const summary = facts.find((f) => f.kind === "summary");
  const trend = facts.find((f) => f.kind === "trend");
  const points = trend?.points || [];
  const removed = facts.filter(
    (f) =>
      !f.still_listed &&
      (f.status === "REMOVED" || f.status === "REMOVED_FROM_BUILD"),
  );
  const categories = facts
    .filter((f) => f.kind === "category")
    .sort(
      (a, b) => Math.abs(b.delta_bytes || 0) - Math.abs(a.delta_bytes || 0),
    );
  return (
    <>
      <h3>优化效果核对</h3>
      {summary?.delta_bytes == null ? (
        <p>没有基线，当前只能查看目标构建的证据。</p>
      ) : (
        <dl className="ai-balance">
          <div>
            <dt>增长合计</dt>
            <dd>
              <Bytes value={summary.growth_bytes} delta preciseSmallValues />
            </dd>
          </div>
          <div>
            <dt>缩减合计</dt>
            <dd>
              <Bytes value={summary.shrink_bytes} delta preciseSmallValues />
            </dd>
          </div>
          <div>
            <dt>APK 净变化</dt>
            <dd>
              <Bytes value={summary.delta_bytes} delta preciseSmallValues />
            </dd>
          </div>
        </dl>
      )}
      <p className="muted">
        按 APK 条目压缩大小与容器开销核算。Unity 序列化大小用于定位资源。
      </p>
      {categories.length > 0 && (
        <details className="ai-group">
          <summary>按类别核对优化前后</summary>
          {categories.map((f) => (
            <Evidence key={f.id} fact={f} onFinding={onFinding} />
          ))}
        </details>
      )}
      {removed.length > 0 && (
        <section className="ai-review">
          <h3>移出复核</h3>
          <p>
            请核对下列移出项是否符合预期，尤其留意重命名、分包迁移和加载依赖。
          </p>
          {removed.map((f) => (
            <Evidence key={f.id} fact={f} onFinding={onFinding} />
          ))}
        </section>
      )}
      <h3>同组趋势</h3>
      {points.length > 1 ? (
        <>
          <Chart
            label="同组 APK 实测"
            kind="line"
            labels={points.map((p) => "#" + p.number)}
            values={points.map((p) => p.bytes)}
          />
          {trend && <Evidence fact={trend} onFinding={onFinding} />}
          {Object.entries(trend?.category_changes || {})
            .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
            .slice(0, 3)
            .map(([kind, value]) => (
              <div className="ai-shift" key={kind}>
                <span>{labels[kind] || kind}</span>
                <Bytes value={value} delta preciseSmallValues />
              </div>
            ))}
        </>
      ) : (
        <p className="muted">同一兼容组还需要更早的构建才能显示趋势。</p>
      )}
      <h3>分析依据</h3>
      <p className="muted">
        展示各方向变化较大的样本。展开可核对原始数值和来源。
      </p>
      {[
        "apk",
        "unity",
        "bundle",
        "largest",
        "config",
        "git",
        "dependencies",
        "finding",
        "coverage",
      ].map((kind) => {
        const rows = facts.filter((f) => f.kind === kind);
        if (!rows.length) return null;
        return (
          <EvidenceGroup
            key={kind}
            className="ai-group"
            summary={
              <>
                {labels[kind]} · {rows.length} 项
              </>
            }
          >
            {rows.map((f) => (
              <Evidence key={f.id} fact={f} onFinding={onFinding} />
            ))}
          </EvidenceGroup>
        );
      })}
    </>
  );
});

function QuestionForm({
  model,
  disabled,
  send,
}: {
  model: string | null;
  disabled: boolean;
  send: (question: string) => Promise<boolean>;
}) {
  const [question, setQuestion] = useState("");
  return (
    <form
      onSubmit={async (event) => {
        event.preventDefault();
        if (question.trim() && !disabled && (await send(question.trim())))
          setQuestion((value) => (value === question ? "" : value));
      }}
    >
      <Input.TextArea
        aria-label="构建问题"
        autoSize={{ minRows: 2, maxRows: 6 }}
        value={question}
        maxLength={1000}
        placeholder="例如，最近十次构建中哪些类别增长最多？"
        onChange={(e) => setQuestion(e.target.value)}
      />
      <div className="ai-submit">
        <span className="muted">
          问题和必要证据将发给 {model}。仅你可见最近十轮问答。
        </span>
        <Button
          type="primary"
          htmlType="submit"
          disabled={!question.trim() || disabled}
        >
          发送问题
        </Button>
      </div>
    </form>
  );
}

export function AIAnalysis({ comparisonId, admin, onFinding }: Props) {
  const url = `/comparisons/${comparisonId}/ai`;
  const facts = useData<{ items: Fact[] }>(url + "/evidence");
  const [data, setData] = useState<Data>();
  const [error, setError] = useState<Error>();
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    async function update() {
      try {
        const result = await api<Data>(url, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setData(result);
        if (pending(result.generation) || result.messages.some(pending))
          timer = window.setTimeout(update, 2000);
      } catch (e) {
        if (!controller.signal.aborted) setError(e as Error);
      }
    }
    void update();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [url, refresh]);
  function reload() {
    setError(undefined);
    setRefresh((v) => v + 1);
  }
  async function send(prompt?: string) {
    setBusy(true);
    setError(undefined);
    try {
      await api(url, {
        method: "POST",
        body: prompt ? { question: prompt } : {},
        headers: { "Idempotency-Key": crypto.randomUUID() },
      });
      reload();
      return true;
    } catch (e) {
      setError(e as Error);
      return false;
    } finally {
      setBusy(false);
    }
  }
  const asking = data?.messages.some(pending);
  return (
    <div className="ai-workspace">
      <div>
        <Card
          title="分析报告"
          extra={
            admin &&
            data?.enabled && (
              <Button
                onClick={() => send()}
                disabled={busy || pending(data.generation)}
              >
                {data.report ? "重新分析" : "生成报告"}
              </Button>
            )
          }
        >
          {error && <ErrorBox error={error} retry={reload} />}
          {!data && !error && <Loading />}
          {data && !data.enabled && (
            <Alert
              showIcon
              type="info"
              title="尚未启用大模型"
              description="管理员配置模型后可自动生成报告和提问。仍可查看本次变化的实测证据。"
            />
          )}
          {data?.generation && (
            <Narrative task={data.generation} onFinding={onFinding} />
          )}
          {data?.report && (
            <>
              {!data.report.result?.git_supplement &&
                facts.data?.items.some(
                  (row) => row.git_source === "supplement",
                ) && (
                  <Alert
                    type="info"
                    showIcon
                    title="此报告生成后补充了 Git 证据"
                    description={
                      <>
                        <Link to="?tab=git">查看提交和文件变更</Link>
                        。已有报告保持原样，重新分析或提问时会使用补充证据。
                      </>
                    }
                  />
                )}
              <div className="muted">
                {data.report.model} ·{" "}
                {data.report.result?.cached && "复用同一对比报告 · "}
                {new Date(data.report.created_at).toLocaleString("zh-CN")} · AI
                推断需结合证据复核
              </div>
              <Narrative task={data.report} onFinding={onFinding} />
            </>
          )}
          {data?.enabled && !data.report && !data.generation && (
            <p>
              {admin
                ? "点击生成报告，分析这次构建的变化。"
                : "此比较尚未生成报告，请联系管理员。"}
            </p>
          )}
        </Card>
        {(data?.enabled || !!data?.messages.length) && (
          <Card title="追问这次构建">
            {data.messages.map((message) => (
              <div key={message.id} className="ai-turn">
                <strong>{message.question}</strong>
                <Narrative task={message} onFinding={onFinding} />
                {message.state === "FAILED" && data.enabled && (
                  <Button
                    disabled={busy || asking}
                    onClick={() => send(message.question!)}
                  >
                    重新提问
                  </Button>
                )}
              </div>
            ))}
            {data.enabled && (
              <QuestionForm
                model={data.model}
                disabled={busy || !!asking}
                send={send}
              />
            )}
          </Card>
        )}
      </div>
      <aside className="ai-facts">
        {facts.loading ? (
          <Loading />
        ) : facts.error ? (
          <ErrorBox error={facts.error} />
        ) : (
          <Measurements facts={facts.data?.items || []} onFinding={onFinding} />
        )}
      </aside>
    </div>
  );
}
