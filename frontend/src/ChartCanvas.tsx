import { useEffect, useRef } from "react";
import { theme } from "antd";
import type { ChartProps } from "./components";
import * as echarts from "echarts/core";
import { BarChart, LineChart } from "echarts/charts";
import {
  GridComponent,
  TooltipComponent,
  AriaComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";

echarts.use([
  BarChart,
  LineChart,
  GridComponent,
  TooltipComponent,
  AriaComponent,
  CanvasRenderer,
]);

export default function ChartCanvas({
  labels,
  values,
  kind = "bar",
  label,
}: ChartProps) {
  const ref = useRef<HTMLDivElement>(null);
  const { token } = theme.useToken();
  const { colorPrimary, colorTextSecondary, colorBorderSecondary } = token;
  useEffect(() => {
    if (!ref.current) return;
    const chart = echarts.init(ref.current);
    chart.setOption({
      animation: false,
      aria: { enabled: true },
      color: [colorPrimary],
      textStyle: { color: colorTextSecondary },
      grid: { left: 52, right: 17, top: 32, bottom: 43 },
      tooltip: { trigger: "axis", renderMode: "richText" },
      xAxis: {
        type: "category",
        data: labels,
        axisLine: { lineStyle: { color: colorBorderSecondary } },
        axisTick: { show: false },
        axisLabel: { color: colorTextSecondary, hideOverlap: true },
      },
      yAxis: {
        type: "value",
        name: "MiB",
        axisLabel: { color: colorTextSecondary },
        splitLine: { lineStyle: { color: colorBorderSecondary } },
      },
      series: [
        {
          name: label,
          type: kind,
          data: values.map((v) => (v === null ? null : v / 1048576)),
          connectNulls: false,
          symbolSize: 7,
          barMaxWidth: 42,
          lineStyle: { width: 2 },
        },
      ],
    });
    const node = ref.current;
    const resize = new ResizeObserver(() => {
      if (
        node.clientWidth &&
        node.clientHeight &&
        (chart.getWidth() !== node.clientWidth ||
          chart.getHeight() !== node.clientHeight)
      )
        chart.resize();
    });
    resize.observe(node);
    return () => {
      resize.disconnect();
      chart.dispose();
    };
  }, [
    labels,
    values,
    kind,
    label,
    colorPrimary,
    colorTextSecondary,
    colorBorderSecondary,
  ]);

  return (
    <div className="chart-canvas" role="img" aria-label={label} ref={ref} />
  );
}
