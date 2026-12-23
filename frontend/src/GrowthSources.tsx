import { lazy, memo, Suspense, useMemo, useState } from "react";
import { Button, Card } from "antd";
import { DataTable } from "./Layout";
import {
  Bytes,
  CopyText,
  formatBytes,
  ErrorBox,
  Loading,
  Pager,
  useData,
} from "./components";
import { Icon } from "./Visuals";
import type { Change, Comparison, Page } from "./types";

const Pie = lazy(() =>
  import("./ChartCanvas").then((module) => ({ default: module.PieCanvas })),
);
const apkRegions = [
  {
    key: "native_library",
    color: "#3d8bff",
    label: "原生库",
    paths: ["lib/<ABI>/"],
    detail: "目录内的 .so 文件，包括子目录",
  },
  {
    key: "dex",
    color: "#27e3f5",
    label: "DEX",
    paths: ["classes.dex", "classes[0-9]+.dex"],
    detail: "APK 根目录",
  },
  {
    key: "unity_data",
    color: "#a089ff",
    label: "Unity Data",
    paths: ["assets/bin/Data/"],
    detail: "首包 Bundle 优先匹配的子目录归入 Bundle",
  },
  {
    key: "builtin_bundle",
    color: "#48deb1",
    label: "首包 Bundle",
    paths: ["assets/"],
    detail: "分类规则指定的精确子目录，路径明细显示实际命中的文件",
  },
  {
    key: "android_resource",
    color: "#ffbc56",
    label: "Android 资源",
    paths: ["res/", "resources.arsc"],
  },
  {
    key: "manifest_and_metadata",
    color: "#96b8de",
    label: "清单与元数据",
    paths: ["AndroidManifest.xml", "META-INF/"],
  },
  {
    key: "other_assets",
    color: "#615dff",
    label: "其他 assets",
    paths: ["assets/"],
    detail: "除 Unity Data 和首包 Bundle 以外的文件",
  },
  {
    key: "other",
    color: "#fa82b3",
    label: "其他条目",
    paths: [],
    detail: "前述规则未匹配的路径，以及 APK 中显式存储的目录条目",
  },
  {
    key: "apk_overhead",
    color: "#ff8c69",
    label: "APK 容器开销",
    paths: [],
    detail:
      "各条目数据前的 ZIP 本地文件头和对齐填充、中央目录前的 APK 签名块（若存在），以及包尾的中央目录和结束记录",
  },
];

type Category = NonNullable<Comparison["result"]>["categories"][number];
type Slice = { key: string; label: string; color: string; bytes: number };

function composition(
  categories: Category[],
  total: number,
  overhead?: number,
): Slice[] | string {
  if (!Number.isSafeInteger(total) || total <= 0)
    return "目标 APK 总量为零或未知，无法计算占比。";
  if (!categories.length) return "没有可核对的分类数据。";
  const seen = new Set<string>();
  const slices: Slice[] = [];
  let sum = 0;
  for (const row of categories) {
    const region = apkRegions.find((item) => item.key === row.category);
    if (
      !region ||
      seen.has(row.category) ||
      !Number.isSafeInteger(row.new_bytes) ||
      row.new_bytes < 0
    )
      return "分类重复、未知或字节数无效，无法确认互斥构成。";
    seen.add(row.category);
    sum += row.new_bytes;
    if (row.new_bytes)
      slices.push({
        key: region.key,
        color: region.color,
        label: region.label,
        bytes: row.new_bytes,
      });
  }
  if (sum !== total) {
    const extra = apkRegions.find((r) => r.key === "apk_overhead")!;
    if (seen.has(extra.key) || sum > total || overhead !== total - sum)
      return "分类合计与目标 APK 实测值不一致，暂不展示占比。";
    slices.push({
      key: extra.key,
      label: "其他 / 开销",
      bytes: overhead,
      color: extra.color,
    });
  }
  return slices.sort((a, b) => b.bytes - a.bytes);
}
function share(bytes: number, total: number) {
  const percent = (bytes / total) * 100;
  return percent < 0.01 ? "<0.01%" : percent.toFixed(2) + "%";
}
function FilePath({ path }: { path: string }) {
  const code = <code>{path}</code>;
  return (
    <div className="full-path">
      {path.length > 65 ? (
        <details>
          <summary title={path}>
            {path.slice(0, 22)}…{path.slice(-26)}
          </summary>
          {code}
        </details>
      ) : (
        code
      )}
      <CopyText text={path} label="完整路径" />
    </div>
  );
}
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
  if (data.error) return <ErrorBox error={data.error} retry={data.retry} />;
  return (
    <section aria-label={`${label}路径明细`}>
      <DataTable
        size="small"
        rowKey="path"
        dataSource={data.data?.items}
        locale={{ emptyText: "该区域暂无路径记录" }}
        columns={[
          {
            title: "APK 内完整路径",
            dataIndex: "path",
            onCell: (row) => ({ "aria-label": row.path }),
            render: (path: string) => <FilePath path={path} />,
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

export const GrowthSources = memo(function GrowthSources({
  comparisonId,
  categories,
  total,
  baseline,
  overhead,
}: {
  comparisonId: string;
  categories: Category[];
  total: number;
  baseline: boolean;
  overhead?: number;
}) {
  const [expanded, setExpanded] = useState<string>();
  const [active, select] = useState<string>();
  const slices = useMemo(
    () => composition(categories, total, overhead),
    [categories, total, overhead],
  );
  const totals = new Map(categories.map((row) => [row.category, row]));
  const ambiguous =
    totals.size !== categories.length ||
    categories.some(
      (row) => !apkRegions.some((region) => region.key === row.category),
    );
  const other = useData<Page<Change>>(
    totals.has("other")
      ? `/comparisons/${comparisonId}/changes?category=other&include_unchanged=true&sort=absolute_delta&limit=3`
      : null,
  );
  const rows = apkRegions
    .map((region) => ({ ...region, totals: totals.get(region.key) }))
    .sort(
      (a, b) =>
        (b.totals ? Math.abs(b.totals.delta_bytes) : -1) -
        (a.totals ? Math.abs(a.totals.delta_bytes) : -1),
    );
  const maxDelta = Math.max(
    0,
    ...categories.map((r) => Math.abs(r.delta_bytes)),
  );
  return (
    <div className="growth-grid">
      <Card
        className="composition"
        title={
          <>
            <Icon name="ring" />
            目标包体构成
          </>
        }
      >
        {typeof slices === "string" ? (
          <p className="muted">{slices}</p>
        ) : (
          <>
            <div
              className="pie-frame"
              role="img"
              aria-label={"目标 APK 构成，共 " + formatBytes(total)}
            >
              <Suspense fallback={null}>
                <Pie slices={slices} active={active} select={select} />
              </Suspense>
              <div className="pie-center">
                <strong>{formatBytes(total).split(" ")[0]}</strong>
                <span>{formatBytes(total).split(" ")[1]}</span>
              </div>
            </div>
            <ul className="slice-legend">
              {slices.map((s) => (
                <li key={s.key}>
                  <button
                    type="button"
                    className={active === s.key ? "is-active" : ""}
                    onMouseEnter={() => select(s.key)}
                    onMouseLeave={() => select(undefined)}
                    onFocus={() => select(s.key)}
                    onBlur={() => select(undefined)}
                    onClick={() =>
                      document.getElementById("apk-region-" + s.key)?.focus()
                    }
                    title={s.bytes.toLocaleString("zh-CN") + " bytes"}
                  >
                    <i style={{ background: s.color }} />
                    {s.label}
                    <span>{share(s.bytes, total)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </Card>
      <Card
        className="growth-panel"
        title={
          <>
            <Icon name="list" />
            APK 区域与增长明细
          </>
        }
      >
        <p className="muted">
          按净变化绝对值排序。左减右增，共用刻度。各区域净变化加上容器开销等于
          APK 净增量。
        </p>
        {ambiguous && (
          <details className="raw-categories">
            <summary>查看原始分类记录（含重复或未知项）</summary>
            <pre>{JSON.stringify(categories, null, 2)}</pre>
          </details>
        )}
        {!baseline || !categories.length ? (
          <p className="muted">
            {!baseline
              ? "无基线，无法比较 APK 文件增量。"
              : "暂无可比较的分类明细。"}
          </p>
        ) : (
          <DataTable
            rowKey="key"
            scroll={{ x: 830 }}
            dataSource={rows}
            rowClassName={(row) =>
              row.key === active ? "selected-region" : ""
            }
            onRow={(row) => ({
              id: "apk-region-" + row.key,
              tabIndex: -1,
              onFocus: () => select(row.key),
              onBlur: () => select(undefined),
              onMouseEnter: () => select(row.key),
              onMouseLeave: () => select(undefined),
            })}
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
                width: 134,
                fixed: "start",
                rowScope: "row",
                render: (_, row) => (
                  <span className="region-name">
                    <i style={{ background: row.color }} />
                    {row.label}
                  </span>
                ),
              },
              {
                title: "基线大小",
                align: "right",
                render: (_, row) => <Bytes value={row.totals?.old_bytes} />,
              },
              {
                title: "目标大小",
                align: "right",
                render: (_, row) => <Bytes value={row.totals?.new_bytes} />,
              },
              {
                title: "净变化",
                align: "right",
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
                                width: (Math.abs(delta) / maxDelta) * 50 + "%",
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
                title: "路径范围",
                render: (_, row) => (
                  <div className="scope">
                    {row.detail ? (
                      <details>
                        <summary>
                          {row.paths.length
                            ? row.paths.map((path) => (
                                <code key={path}>{path}</code>
                              ))
                            : row.key === "other"
                              ? "未分类路径"
                              : "开销说明"}
                        </summary>
                        <div className="muted">{row.detail}</div>
                      </details>
                    ) : (
                      row.paths.map((path) => <code key={path}>{path}</code>)
                    )}
                    {row.key === "other" &&
                      row.totals &&
                      (other.loading ? (
                        <span>读取中…</span>
                      ) : other.error ? (
                        <Button onClick={other.retry}>重试路径预览</Button>
                      ) : (
                        other.data?.items.map((item) => (
                          <FilePath key={item.path} path={item.path} />
                        ))
                      ))}
                  </div>
                ),
              },
              {
                title: "实际路径",
                align: "right",
                render: (_, row) =>
                  row.key === "apk_overhead" ? (
                    <span className="muted">无独立 ZIP 路径</span>
                  ) : !row.totals ? (
                    <span className="muted">两包均无条目</span>
                  ) : (
                    <Button
                      size="small"
                      type="link"
                      aria-expanded={expanded === row.key}
                      onClick={() =>
                        setExpanded(expanded === row.key ? undefined : row.key)
                      }
                    >
                      {expanded === row.key ? "收起路径" : "查看路径"}
                    </Button>
                  ),
              },
            ]}
          />
        )}
      </Card>
    </div>
  );
});
