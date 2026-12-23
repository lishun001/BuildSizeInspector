// 只测生产前端，固定分页和数据量，独立于网络时延。真实 API 交互另由 browser-test 覆盖。
import { chromium } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";

const dir = process.env.DIST || "dist";
if (!existsSync(dir + "/index.html")) throw Error("请先构建生产前端");
const server = createServer((req, res) => {
  const path = req.url.split("?")[0];
  if (path.startsWith("/api/v1/")) {
    const data = pages[path.slice(7)];
    if (!data) {
      console.error("unhandled", path);
      res.writeHead(404);
      res.end();
      return;
    }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(data));
    return;
  }
  const asset = /^\/assets\/[\w.-]+\.(css|js)$/.test(path);
  res.setHeader(
    "Content-Type",
    asset
      ? path.endsWith(".css")
        ? "text/css"
        : "application/javascript"
      : "text/html; charset=utf-8",
  );
  res.end(readFileSync(asset ? dir + path : dir + "/index.html"));
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const base = "http://127.0.0.1:" + server.address().port;
const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const browser = await chromium.launch({
  args: ["--disable-extensions", "--no-proxy-server", "--disable-gpu"],
  executablePath:
    process.env.BUILDSIZE_BROWSER_EXECUTABLE ||
    (existsSync(chrome) ? chrome : undefined),
});
const list = (create, n = 25) => Array.from({ length: n }, (_, i) => create(i));
const bytes = { old_bytes: 1230000, new_bytes: 1450000, delta_bytes: 220000 };
const packed = {
  old_packed_bytes: 1230000,
  new_packed_bytes: 1450000,
  delta_packed_bytes: 220000,
};
const asset = (i) =>
  "Assets/Scenes/Level" + i + "/Prefabs/Components/Detail_" + i + ".prefab";
const pages = {
  "/auth/me": {
    username: "fixture",
    csrf_token: "fixture",
    can_manage_ai: false,
  },
  "/settings/git/projects": { items: [] },
  "/projects/game": {
    name: "Demo",
    key: "game",
    role: "admin",
    environment: "test",
  },
  "/projects/game/builds": {
    items: list((i) => ({
      build_id: String(i),
      build_number: String(i),
      variant: "android",
      analysis_state: "READY",
      build_completed_at: "2026-01-01T00:00:00Z",
      analysis_revision: "a" + i,
      comparison_id: "pair",
      apk_file_bytes: 123000000,
      compatibility_key: "g",
    })),
  },
  "/projects/game/trend": {
    items: list((i) => ({
      build_number: String(i),
      apk_file_bytes: 123000000 + i,
    })),
  },
  "/comparisons/pair": {
    status: "COMPARED",
    comparable: true,
    comparison_id: "pair",
    base_build_id: "a",
    target_build_id: "b",
    result: {
      quality_gate: "PASS",
      old_apk_bytes: 120000000,
      new_apk_bytes: 121000000,
      delta_apk_bytes: 1000000,
      unity: { status: "COMPARED", delta_packed_bytes: 12345 },
      git_evidence_status: "complete",
      finding_count: 0,
      config_changes: [],
    },
  },
  "/comparisons/pair/changes": {
    items: list((i) => ({
      group_key: String(i),
      asset_type: "Texture2D",
      source_guid: String(i).padStart(32, "0"),
      old_paths: [asset(i)],
      new_paths: [asset(i)],
      status: "MODIFIED",
      ...packed,
    })),
  },
  "/comparisons/pair/asset-bundle-changes": {
    items: list((i) => ({
      key: "key" + i,
      name: "level_" + i + ".bundle",
      source: "yooasset",
      old_path:
        "assets/yoo/GamePackage/level_" + i + "_" + "a".repeat(32) + ".bundle",
      new_path:
        "assets/yoo/GamePackage/level_" + i + "_" + "b".repeat(32) + ".bundle",
      status: "MODIFIED",
      assets: { added_count: 0, removed_count: 0 },
      ...bytes,
    })),
  },
  "/comparisons/pair/asset-bundle-resources": {
    side: "compare",
    missing_manifests: [],
    items: list((i) => ({ path: asset(i), status: "SIZE_CHANGED", ...packed })),
    total_count: 25,
  },
  "/comparisons/pair/ai": {
    enabled: true,
    model: "test",
    report: null,
    generation: null,
    messages: [],
  },
  "/comparisons/pair/ai/evidence": {
    items: [
      {
        id: 1,
        kind: "summary",
        growth_bytes: 12000,
        shrink_bytes: -5000,
        delta_bytes: 7000,
      },
      {
        id: 2,
        kind: "trend",
        points: list(
          (i) => ({ build_id: String(i), number: i, bytes: 1230000 + i }),
          10,
        ),
      },
      ...list(
        (i) => ({ id: i + 3, kind: "unity", title: asset(i), ...bytes }),
        45,
      ),
    ],
  },
};
for (const id of ["a", "b"])
  pages["/builds/" + id] = {
    build_id: id,
    metadata: {
      project_key: "game",
      ci: { build_number: id },
      variant: "android",
    },
  };
async function run() {
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  p.setDefaultTimeout(90000);
  const errors = [];
  p.on("pageerror", (e) => {
    console.error("browser error", e.message);
    errors.push(e.message);
  });
  const out = {};
  const start = performance.now();
  await p.goto(base + "/projects/game", { waitUntil: "domcontentloaded" });
  await p.waitForFunction(
    () =>
      document.querySelectorAll('a[href="/comparisons/pair"]').length === 25,
  );
  out.projectMs = Math.round(performance.now() - start);
  await p.locator('a[href="/comparisons/pair"]').first().click();
  const tab = (name) => p.getByRole("tab", { name, exact: true });
  await tab("Unity 资源").waitFor();
  const measure = async (name, fn) => {
    const a = performance.now();
    await fn();
    await p.evaluate(
      () =>
        new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done(true))),
        ),
    );
    out[name + "Ms"] = Math.round(performance.now() - a);
  };
  await measure("unity", async () => {
    await tab("Unity 资源").click();
    await p.locator(".bundle-resource-trigger").nth(24).waitFor();
    await p.getByText(asset(24), { exact: true }).first().waitFor();
  });
  const expand = p.locator(".ant-table-row-expand-icon").first();
  await measure("expand", async () => {
    await expand.click();
    await p
      .locator(".bundle-details")
      .getByText(asset(24), { exact: true })
      .waitFor();
  });
  out.nodes = await p.locator("*").count();
  await p.mouse.move(1020, 520);
  await measure("scroll", async () => {
    const intervals = await p.evaluate(async () => {
      const start = scrollY;
      const t = [];
      for (let i = 0; i < 65; i++) {
        t.push(await new Promise(requestAnimationFrame));
        scrollBy(0, 48);
      }
      if (scrollY - start < 1500) throw new Error("没有滚动足够距离");
      return t
        .slice(1)
        .map((v, i) => v - t[i])
        .sort((a, b) => a - b);
    });
    out.p95FrameMs = Math.round(intervals[60]);
    out.framesOver32 = intervals.filter((v) => v > 32).length;
  });
  const type = async (field, tag) => {
    await field.focus();
    await measure(tag, () => field.pressSequentially("Prefab1234"));
  };
  await type(p.getByLabel("搜索 Bundle 资源路径", { exact: true }), "search");
  await measure("ai", async () => {
    await tab("AI 分析").click();
    await p.locator(".ai-evidence").first().waitFor({ state: "attached" });
    await p.getByLabel("构建问题").waitFor();
  });
  await p.locator("canvas").first().waitFor();
  out.aiNodes = await p.locator("*").count();
  await type(p.getByLabel("构建问题"), "question");
  if (errors.length) throw new Error(errors.join(","));
  await p.close();
  return out;
}
try {
  const data = [];
  for (let i = 0; i < 3; i++) {
    data.push(await run());
    console.log("第", i + 1, "轮", JSON.stringify(data[i]));
  }
  const median = Object.fromEntries(
    Object.keys(data[0]).map((k) => [
      k,
      data.map((d) => d[k]).sort((a, b) => a - b)[1],
    ]),
  );
  console.log(JSON.stringify({ median, data }));
} finally {
  await browser.close();
  server.close();
}
