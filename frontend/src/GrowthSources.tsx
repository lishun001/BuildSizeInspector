import { memo, useState } from "react";
import { Button, Card } from "antd";
import { DataTable } from "./Layout";
import { Bytes, ErrorBox, Loading, Pager, useData } from "./components";
import type { Change, Comparison, Page } from "./types";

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
      <DataTable
        size="small"
        rowKey="path"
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

export const GrowthSources = memo(function GrowthSources({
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
      <DataTable
        rowKey="key"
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
