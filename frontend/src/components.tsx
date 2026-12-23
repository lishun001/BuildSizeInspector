import { useSearchParams } from "react-router-dom";
import { lazy, memo, Suspense, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Alert, Button, Empty, Skeleton, Space, Tag } from "antd";
import { Icon } from "./Visuals";
import { api, ApiError } from "./api";
const ChartCanvas = lazy(() => import("./ChartCanvas"));

export function useData<T>(path: string | null, refresh = 0) {
  const [attempt, setAttempt] = useState(0);
  const [state, set] = useState<{
    path: string;
    refresh: number;
    attempt: number;
    data?: T;
    error?: Error;
  }>();
  useEffect(() => {
    if (!path) {
      set(undefined);
      return;
    }
    const controller = new AbortController();
    api<T>(path, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) set({ path, refresh, attempt, data });
      })
      .catch((error) => {
        if (!controller.signal.aborted) set({ path, refresh, attempt, error });
      });
    return () => controller.abort();
  }, [path, refresh, attempt]);
  const current =
    state?.path === path &&
    state?.refresh === refresh &&
    state?.attempt === attempt
      ? state
      : undefined;
  return {
    retry: () => setAttempt((n) => n + 1),
    data: current?.data,
    error: current?.error,
    loading: !!path && !current,
  };
}
export function ErrorBox({
  error,
  retry,
}: {
  error: Error;
  retry?: () => void;
}) {
  const title =
    error instanceof ApiError
      ? (
          {
            401: "会话已失效，请重新登录",
            404: "资源不存在或无项目权限",
            409: "数据尚不可用或版本已更新",
            410: "原始产物已不可用",
            503: "服务暂不可用",
          } as Record<number, string>
        )[error.status] || "请求未完成"
      : "请求未完成";
  return (
    <Alert
      type="error"
      showIcon
      title={title}
      description={
        <>
          <p>{error.message}</p>
          <a href="/login">重新登录</a>
          {retry && <Button onClick={retry}>重试</Button>}
        </>
      }
    />
  );
}
export function Loading() {
  return (
    <div className="loading" role="status">
      <span className="muted">正在读取分析数据</span>
      <div aria-hidden="true">
        <Skeleton
          active
          title={false}
          paragraph={{ rows: 2, width: ["70%", "44%"] }}
        />
      </div>
    </div>
  );
}
export function Blank({ text }: { text: string }) {
  return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={text} />;
}
export function Metric({
  label,
  children,
  description,
  emphasized = false,
}: {
  label: string;
  children: ReactNode;
  description?: ReactNode;
  emphasized?: boolean;
}) {
  return (
    <div className={emphasized ? "metric metric-emphasis" : "metric"}>
      <dt>{label}</dt>
      <dd className="metric-value">{children}</dd>
      {description && <dd className="metric-note">{description}</dd>}
    </div>
  );
}
export function formatBytes(value: number, delta = false) {
  const sign = delta && value > 0 ? "+" : "";
  if (value !== 0 && Math.abs(value) / 1048576 < 0.005) {
    return (
      sign +
      (Math.abs(value) >= 1024 && value % 1024 === 0
        ? value / 1024 + " KiB"
        : value + " bytes")
    );
  }
  return sign + (value / 1048576).toFixed(2) + " MiB";
}

export const Bytes = memo(function Bytes({
  value,
  delta = false,
  preciseSmallValues = false,
}: {
  value: number | null | undefined;
  delta?: boolean;
  preciseSmallValues?: boolean;
}) {
  if (value === null || value === undefined)
    return <span title="未采集或无基线，不能视为零">—</span>;
  const sign = delta && value > 0 ? "+" : "";
  const label =
    preciseSmallValues && value !== 0 && Math.abs(value) < 1048576 / 100 ? (
      <>
        <small>&lt;0.01 MiB</small>
        <br />
        {sign}
        {value} bytes
      </>
    ) : (
      formatBytes(value, delta)
    );
  return (
    <span
      className={
        delta && value !== 0
          ? value > 0
            ? "number number-increase"
            : "number number-decrease"
          : "number"
      }
      title={value + " bytes"}
    >
      {label}
      <CopyText key={value} text={String(value)} label={value + " bytes"} />
    </span>
  );
});

// 数字密集的表格无需给每个单元格实例化浮层和定位观察器。
export function CopyText({ text, label }: { text: string; label: string }) {
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(""), 2000);
    return () => clearTimeout(timer);
  }, [message]);
  const title = message || "复制 " + label;
  return (
    <button
      type="button"
      className="copy-bytes"
      aria-label={title}
      title={title}
      onClick={async (e) => {
        e.stopPropagation();
        try {
          await navigator.clipboard.writeText(text);
          setMessage("已复制");
        } catch {
          setMessage("复制失败，请手动复制 " + label);
        }
      }}
    >
      <svg
        viewBox="0 0 16 16"
        width="14"
        height="14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.45"
        aria-hidden="true"
      >
        <path
          d={
            message === "已复制"
              ? "M2 8l4 4 8-9"
              : message
                ? "M3 3l10 10M3 13L13 3"
                : "M6 5h8v9H6zM3 11H2V2h8v1"
          }
        />
      </svg>
    </button>
  );
}
export const stateText: Record<string, string> = {
  UPLOADING: "上传中",
  SEALED: "已封存",
  EXPIRED: "上传过期",
  PENDING: "未排队",
  QUEUED: "排队中",
  RUNNING: "分析中",
  READY: "分析完成",
  PARTIAL: "部分分析",
  FAILED: "分析失败",
  COMPARED: "已比较",
  NO_BASELINE: "首版无基线",
  complete: "完整",
  missing: "缺失",
  failed: "失败",
  unsupported: "不支持",
  not_requested: "未采集",
  partial: "部分",
  unrelated_history: "非祖先提交",
  missing_base: "缺少基线提交",
  unavailable: "不可用",
  observed: "已观测事实",
  correlated: "有证据关联",
  hypothesis: "待验证假设",
  unreviewed: "未复核",
  confirmed: "已确认",
  rejected: "已拒绝",
  PASS: "未超阈值",
  WARN: "超阈值",
  FAIL: "超阈值",
  NOT_EVALUATED: "阈值未评估",
  NOT_CONFIGURED: "未配置",
  production: "生产环境",
  development: "开发环境",
  test: "测试环境",
  SKIPPED: "门禁跳过",
  mismatched_range: "Git 范围不匹配",
};
const statusTone: Record<string, string> = {
  FAILED: "error",
  failed: "error",
  WARN: "error",
  FAIL: "error",
  production: "success",
  PARTIAL: "warning",
  partial: "warning",
  QUEUED: "active",
  RUNNING: "active",
  UPLOADING: "active",
  READY: "success",
  complete: "success",
  PASS: "success",
  COMPARED: "success",
};

export function Status({ value }: { value: string }) {
  return (
    <Tag className={`status-tag status-${statusTone[value] || "neutral"}`}>
      {value === "PARTIAL" && <Icon name="alert" size={13} />}
      {stateText[value] || value || "状态未知"}
    </Tag>
  );
}
export function Pager({
  offset,
  next,
  onChange,
}: {
  offset: number;
  next: number | null | undefined;
  onChange: (n: number) => void;
}) {
  return (
    <Space className="pager">
      <Button
        disabled={!offset}
        onClick={() => onChange(Math.max(0, offset - 25))}
      >
        上页
      </Button>
      <span>第 {Math.floor(offset / 25) + 1} 页</span>
      <Button
        disabled={next == null}
        onClick={() => next != null && onChange(next)}
      >
        下页
      </Button>
    </Space>
  );
}
export function Json({ value }: { value: unknown }) {
  return <pre>{JSON.stringify(value, null, 2)}</pre>;
}

export type ChartProps = {
  labels: string[];
  values: (number | null)[];
  kind?: "bar" | "line";
  label: string;
};
export const Chart = memo(
  function Chart(props: ChartProps) {
    return (
      <div className="trend-chart">
        <Suspense fallback={<div className="chart-canvas" aria-busy="true" />}>
          <ChartCanvas {...props} />
        </Suspense>
        <details>
          <summary>查看图表原始 bytes</summary>
          <Json
            value={props.labels.map((label, i) => ({
              label,
              bytes: props.values[i],
            }))}
          />
        </details>
      </div>
    );
  },
  (a, b) =>
    a.label === b.label &&
    a.kind === b.kind &&
    a.labels.length === b.labels.length &&
    a.values.length === b.values.length &&
    a.labels.every((label, i) => label === b.labels[i]) &&
    a.values.every((v, i) => v === b.values[i]),
);

export function useFilters() {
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
