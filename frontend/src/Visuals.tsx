import { useId } from "react";

const strokes = {
  overview: "M3 3h7v8H3zM14 3h7v5h-7zM3 15h7v6H3zM14 12h7v9h-7z",
  compare: "M3 7h17m-4-4 4 4-4 4m5 6H4m4-4-4 4 4 4",
  settings:
    "M10 2h4l.6 2.6 2 .9 2.4-1.2 2.2 3.4-1.8 2 .2 2.3 2.1 1.7-1.6 3.7-2.7-.4-1.7 1.5-.1 2.8-4 .7-1.2-2.5-2.2-.7-2.2 1.6-2.8-2.9 1.5-2.2-.6-2.1-2.4-1.3.8-3.9 2.7-.2L7 6l-.3-2.1zM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0",
  logout: "M11 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h6m-1-8h11m-4-4 4 4-4 4",
  menu: "M3 5h18M3 12h18M3 19h18",
  close: "m5 5 14 14M5 19 19 5",
  cube: "m12 2 9 5v10l-9 5-9-5V7l9-5ZM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5",
  chart: "M3 3v17h18M6 14l5-6 4 4 6-7m-5 0h5v5",
  delta: "M2 12h5l3-9 4 18 3-9h5",
  alert:
    "M10.2 4.2 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.8 4.2a2 2 0 0 0-3.6 0ZM12 9v4m0 4h.01",
  history: "M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v6l4 2",
  right: "M4 12h16m-6-6 6 6-6 6",
  git: "M6 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm0 0v8m0 6a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm12-12a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM6 16c0-4 12 0 12-6",
  refresh: "M20 10a8 8 0 1 0 0 5M20 4v6h-6",
  search: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5",
  list: "M8 5h13M8 12h13M8 19h13M3 5h.2M3 12h.2M3 19h.2",
  ring: "M10 3a9 9 0 1 0 11 11H10V3ZM14 2v8h8a9.5 9.5 0 0 0-8-8Z",
  layers: "m12 2 10 5-10 5L2 7l10-5ZM2 12l10 5 10-5M2 17l10 5 10-5",
};
export function Icon({
  name,
  size = 18,
}: {
  name: keyof typeof strokes;
  size?: number;
}) {
  return (
    <svg
      aria-hidden="true"
      className="ui-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={strokes[name]} />
    </svg>
  );
}

// 同一组等距投影面用于品牌标识与摘要装饰。每个实例的渐变 ID 独立。
export function Cube({ logo = false }: { logo?: boolean }) {
  const prefix = useId();
  const fill = (name: string) => "url(#" + prefix + name + ")";
  return (
    <svg
      className={logo ? "brand-cube" : "glass-cube"}
      aria-hidden="true"
      focusable="false"
      viewBox={logo ? "24 0 132 148" : "0 0 180 164"}
      fill="none"
    >
      <defs>
        <linearGradient id={prefix + "cap"} x2="1" y2="1">
          <stop stopColor="#24f5ff" />
          <stop offset=".48" stopColor="#128dff" />
          <stop offset="1" stopColor="#3e36ff" />
        </linearGradient>
        <linearGradient id={prefix + "left"} x2=".8" y2=".7">
          <stop stopColor="#1aa9ff" />
          <stop offset="1" stopColor="#1045ec" />
        </linearGradient>
        <linearGradient id={prefix + "right"} x2=".9" y2=".55">
          <stop stopColor="#372bff" />
          <stop offset="1" stopColor="#077df5" />
        </linearGradient>
        <linearGradient id={prefix + "edge"} x2=".75" y2="1">
          <stop stopColor="#64faff" />
          <stop offset=".55" stopColor="#4aabff" />
          <stop offset="1" stopColor="#5960ff" />
        </linearGradient>
        <radialGradient id={prefix + "light"}>
          <stop stopColor="#1662ff" stopOpacity=".54" />
          <stop offset="1" stopColor="#1746ff" stopOpacity="0" />
        </radialGradient>
      </defs>
      {!logo && (
        <>
          <ellipse cx="90" cy="109" rx="90" ry="54" fill={fill("light")} />
          <g stroke="#2476fa" strokeOpacity=".46">
            <path d="m90 65 83 44-83 45L7 109z" />
            <path
              strokeDasharray="3 5"
              d="m90 56 90 48-90 48L0 104zM90 20v142M5 57l168 89M175 57 7 146"
            />
          </g>
        </>
      )}
      {[2, 1, 0].map((level) => (
        <g
          key={level}
          transform={"translate(0 " + level * 26 + ")"}
          stroke={fill("edge")}
          strokeWidth={logo ? 3 : 1.35}
          strokeLinejoin="round"
        >
          <path
            d="m30 37 60-32 60 32-60 32z"
            fill={fill("cap")}
            fillOpacity={logo ? 1 : level ? 0.57 : 0.8}
          />
          <path
            d="m30 37 60 32v20L30 57z"
            fill={fill("left")}
            fillOpacity={logo ? 1 : 0.66}
          />
          <path
            d="m150 37-60 32v20l60-32z"
            fill={fill("right")}
            fillOpacity={logo ? 1 : 0.59}
          />
          {!logo && (
            <>
              <path
                d="m30 37 60 32 60-32m-60 32v20"
                stroke="#7dfaff"
                strokeOpacity=".87"
              />
              <path
                d="m30 57 60-32 60 32"
                stroke="#a0faff"
                strokeOpacity=".34"
              />
              <path
                d="m37 37 53-28 53 28-53 28z"
                stroke="#a7f8ff"
                strokeOpacity=".46"
              />
              <path
                d="m43 52 32 17m34-3 26-14"
                stroke="#39dcff"
                strokeWidth="2"
                strokeLinecap="round"
              />
              <circle cx="90" cy="69" r="2.25" fill="#c3ffff" stroke="none" />
            </>
          )}
        </g>
      ))}
    </svg>
  );
}
