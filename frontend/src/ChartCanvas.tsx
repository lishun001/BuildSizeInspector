import { useEffect, useRef } from "react";
import { formatBytes, type ChartProps } from "./components";
import * as echarts from "echarts/core";
import { BarChart, LineChart, PieChart } from "echarts/charts";
import {
  GridComponent,
  TooltipComponent,
  AriaComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";

echarts.use([
  BarChart,
  LineChart,
  PieChart,
  GridComponent,
  TooltipComponent,
  AriaComponent,
  CanvasRenderer,
]);

function observeChart(node: HTMLDivElement, chart: echarts.ECharts) {
  const resize = new ResizeObserver(() => {
    if (
      node.clientWidth &&
      node.clientHeight &&
      (node.clientWidth !== chart.getWidth() ||
        node.clientHeight !== chart.getHeight())
    )
      chart.resize();
  });
  resize.observe(node);
  return () => {
    resize.disconnect();
    chart.dispose();
  };
}

export default function ChartCanvas({
  labels,
  values,
  kind = "bar",
  label,
}: ChartProps) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const chart = echarts.init(node);
    const line = kind === "line";
    const valid = values.filter(
      (v): v is number => v != null && Number.isFinite(v),
    );
    const mib = 1048576;
    const low = Math.min(...valid) / mib;
    const high = Math.max(...valid) / mib;
    const span = high - low;
    const padding = span > 0 ? span * 0.16 : Math.max(1, Math.abs(high) * 0.03);
    const min = line && valid.length ? Math.max(0, low - padding) : undefined;
    const max = line && valid.length ? high + padding : undefined;
    const digits =
      span === 0
        ? 2
        : Math.min(7, Math.max(2, Math.ceil(-Math.log10(span / 5))));
    let last = values.length - 1;
    while (last >= 0 && values[last] == null) last--;
    const accent = "#23e4ff";
    const muted = "#aabbd3";
    const end = last >= 0 ? formatBytes(values[last] as number) : "";
    chart.setOption({
      animation: false,
      aria: { enabled: true },
      color: [accent],
      textStyle: { color: muted },
      grid: { left: 6, right: 16, top: 37, bottom: 6, containLabel: true },
      tooltip: {
        trigger: "axis",
        confine: true,
        renderMode: "richText",
        backgroundColor: "#10233e",
        borderColor: "#375b84",
        textStyle: { color: "#f2f7ff" },
        axisPointer: {
          type: "line",
          lineStyle: { color: "#5082ac", type: "dashed" },
        },
        formatter: (params: { dataIndex: number }[]) => {
          const i = params[0]?.dataIndex;
          if (i == null) return "";
          const v = values[i];
          return (
            labels[i].replace(/[{}]/g, "") +
            "\n" +
            (v == null
              ? "未分析"
              : formatBytes(v) + "  ·  " + v.toLocaleString("zh-CN") + " bytes")
          );
        },
      },
      xAxis: {
        type: "category",
        data: labels,
        boundaryGap: !line || values.length === 1,
        axisTick: { show: false },
        axisLine: { lineStyle: { color: "#315273" } },
        axisLabel: {
          color: muted,
          margin: 13,
          hideOverlap: true,
          overflow: "truncate",
          width: 96,
        },
      },
      yAxis: {
        type: "value",
        name: "MiB",
        min,
        max,
        scale: line,
        splitNumber: 4,
        nameTextStyle: { color: muted, align: "left" },
        axisLabel: {
          color: muted,
          hideOverlap: true,
          formatter: (v: number) => String(Number(v.toFixed(digits))),
        },
        splitLine: { lineStyle: { color: "#29425e", type: "dashed" } },
      },
      series: [
        {
          name: label,
          type: kind,
          connectNulls: false,
          symbol: "circle",
          symbolSize: values.length > 45 ? 4 : 6,
          barMaxWidth: 42,
          lineStyle: { width: 2.5, color: accent },
          itemStyle: { color: accent },
          areaStyle: line
            ? {
                color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
                  { offset: 0, color: "#15dafc72" },
                  { offset: 0.54, color: "#2467fa46" },
                  { offset: 1, color: "#633ffc06" },
                ]),
              }
            : undefined,
          data: values.map((v, i) => {
            if (v == null) return null;
            if (i !== last || !line) return v / mib;
            return {
              value: v / mib,
              symbolSize: 10,
              itemStyle: {
                color: accent,
                borderColor: "#adfaff",
                borderWidth: 2,
                shadowBlur: 13,
                shadowColor: "#23e4ff",
              },
              label: {
                show: true,
                position: "top",
                align: i === 0 && values.length > 1 ? "left" : "right",
                distance: 9,
                formatter: end,
                color: accent,
                fontWeight: 650,
                fontSize: 13,
                backgroundColor: "#0d1b31ed",
                padding: [3, 5],
                borderRadius: 4,
              },
            };
          }),
        },
      ],
    });
    return observeChart(node, chart);
  }, [labels, values, kind, label]);
  return (
    <div className="chart-canvas" role="img" aria-label={label} ref={ref} />
  );
}

type Slice = { key: string; label: string; bytes: number; color: string };
export function PieCanvas({
  slices,
  active,
  select,
}: {
  slices: Slice[];
  active?: string;
  select: (key?: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts | null>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const pie = echarts.init(node);
    chart.current = pie;
    pie.setOption({
      animation: false,
      tooltip: {
        trigger: "item",
        confine: true,
        renderMode: "richText",
        backgroundColor: "#10233e",
        borderColor: "#375b84",
        textStyle: { color: "#f2f7ff" },
        formatter: ({ dataIndex: i }: { dataIndex: number }) =>
          slices[i].label +
          "\n" +
          formatBytes(slices[i].bytes) +
          " · " +
          slices[i].bytes.toLocaleString("zh-CN") +
          " bytes",
      },
      series: [
        {
          type: "pie",
          radius: ["72%", "92%"],
          label: { show: false },
          labelLine: { show: false },
          itemStyle: { borderWidth: 2, borderColor: "#0d1b31" },
          emphasis: { scaleSize: 5 },
          data: slices.map((s) => ({
            name: s.label,
            value: s.bytes,
            itemStyle: { color: s.color },
          })),
        },
      ],
    });
    pie.on("mouseover", ({ dataIndex }) => select(slices[dataIndex]?.key));
    pie.on("mouseout", () => select());
    return observeChart(node, pie);
  }, [slices, select]);
  useEffect(() => {
    const pie = chart.current;
    if (!pie || pie.isDisposed()) return;
    pie.dispatchAction({ type: "downplay", seriesIndex: 0 });
    const idx = slices.findIndex((item) => item.key === active);
    if (idx >= 0)
      pie.dispatchAction({ type: "highlight", seriesIndex: 0, dataIndex: idx });
  }, [active, slices]);
  return <div className="pie-canvas" ref={ref} aria-hidden="true" />;
}
