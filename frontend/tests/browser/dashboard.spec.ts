// 只在浏览器测试内构造确定的边界值，上传及实际服务交互由 flows.spec.ts 覆盖。
import { test, expect, type Page } from "@playwright/test";

const sizes = [
  153.2, 153.8, 154.1, 153.5, 156.4, 156.6, 156.2, 157.9, 157.6, 158.4, 161.5,
  161.7, 160.9, 162.6, 164.0, 163.1, 163.3, 166.1, 165.7, 167.81,
].map((v) => Math.round(v * 1048576));
const latest = sizes[19],
  baseline = sizes[18];
const builds = sizes.map((apk_file_bytes, i) => ({
  build_id: "b" + i,
  build_number: String(92 + i),
  variant: "android-release-arm64",
  upload_state: "SEALED",
  analysis_state: i === 19 ? "PARTIAL" : "READY",
  build_completed_at: new Date(Date.UTC(2026, 10, 1 + i, 3, 16)).toISOString(),
  apk_file_bytes,
  analysis_revision: "r" + i,
  compatibility_key: "arm64",
  comparison_id: i ? "c" + i : null,
  delta_apk_bytes: i ? apk_file_bytes - sizes[i - 1] : null,
  finding_count: i === 19 ? 4 : 0,
}));
const amounts = [70.78, 42.24, 24.4, 13.15, 8.04, 5.15, 0.02, 2.5].map((x) =>
  Math.round(x * 1048576),
);
amounts.push(latest - amounts.reduce((a, b) => a + b, 0));
const changes = [1093200, 0, 400700, 995000, -305400, 10080, 0, 0];
changes.push(latest - baseline - changes.reduce((a, b) => a + b, 0));
const categories = [
  "native_library",
  "dex",
  "other_assets",
  "builtin_bundle",
  "unity_data",
  "android_resource",
  "manifest_and_metadata",
  "other",
  "apk_overhead",
].map((category, i) => ({
  category,
  old_bytes: amounts[i] - changes[i],
  new_bytes: amounts[i],
  delta_bytes: changes[i],
}));
const result = {
  old_apk_bytes: baseline,
  new_apk_bytes: latest,
  delta_apk_bytes: latest - baseline,
  growth_percent: ((latest - baseline) * 100) / baseline,
  quality_gate: "WARN",
  absolute_budget_gate: "NOT_CONFIGURED",
  git_evidence_status: "partial",
  finding_count: 4,
  categories,
  config_changes: [],
  warnings: [
    "包名与配置来自声明，未由 Android 工具链核验。自动基线限定同一 CI 实例和任务。",
  ],
};

async function fixture(page: Page, overrides: Record<string, unknown> = {}) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.slice(7);
    const build = builds.find((b) => path === "/builds/" + b.build_id);
    const values: Record<string, unknown> = {
      "/auth/me": {
        username: "admin",
        can_manage_ai: true,
        csrf_token: "test",
      },
      "/settings/git/projects": { items: [] },
      "/projects/example": {
        name: "Orbit Quest",
        key: "example",
        role: "admin",
        environment: "test",
      },
      "/projects/example/builds": {
        items: [...builds].reverse(),
        next_offset: null,
      },
      "/projects/example/trend": { items: builds, state: "AVAILABLE" },
      "/comparisons/c19": {
        comparison_id: "c19",
        base_build_id: "b18",
        target_build_id: "b19",
        status: "COMPARED",
        selection_reason: "nearest_earlier_build",
        comparable: true,
        result: { ...result, ...overrides },
      },
      "/comparisons/c19/changes": {
        items: [
          {
            path: "age-signals.properties",
            status: "UNCHANGED",
            old_bytes: 89,
            new_bytes: 89,
            delta_bytes: 0,
          },
        ],
        next_offset: null,
      },
    };
    const json = build
      ? {
          ...build,
          metadata: {
            project_key: "example",
            ci: {
              build_number: build.build_number,
              job_full_name: "Android_Release",
              instance_id: "jenkins-main",
            },
            version_name: "1.2.0",
            version_code: 412,
            branch: "release/1.2.0",
            variant: build.variant,
            settings: {
              architectures: ["arm64-v8a"],
              scripting_backend: "IL2CPP",
              development_build: false,
              unity_version: "6000.0.76f1",
            },
          },
        }
      : values[path];
    if (!json) {
      errors.push("意外请求 " + path);
      return route.abort();
    }
    await route.fulfill({ json });
  });
  return errors;
}

function monitorLoads(page: Page) {
  const seen = new Set<string>();
  const problems: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") problems.push(msg.text());
  });
  page.on("response", (res) => {
    const url = new URL(res.url());
    if (!url.pathname.startsWith("/api/v1/") || !res.ok()) return;
    if (seen.has(res.url())) problems.push("重复读取 " + url.pathname);
    seen.add(res.url());
  });
  return problems;
}
async function captures(page: Page, name: string) {
  for (const [width, height] of [
    [1440, 900],
    [1920, 1080],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.evaluate(() => document.fonts.ready);
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      )
      .toBe(true);
    await page.screenshot({
      path: "../.buildsize/dark-ui/" + name + "-" + width + ".png",
      animations: "disabled",
    });
    if (width === 390)
      await page.screenshot({
        path: "../.buildsize/dark-ui/" + name + "-mobile-full.png",
        fullPage: true,
        animations: "disabled",
      });
  }
}

test("项目概览在三种视口显示真实字段，切换表单不自动提交", async ({ page }) => {
  const problems = monitorLoads(page);
  const errors = await fixture(page);
  await page.goto("/projects/example");
  await expect(page.locator(".trend-panel canvas")).toBeVisible();
  await expect(page.locator(".highlights")).toContainText("构建 #110");
  await captures(page, "overview");
  expect(problems).toEqual([]);
  await page.getByRole("button", { name: "打开导航" }).click();
  await page.getByRole("link", { name: "版本对比", exact: true }).click();
  await expect(page).toHaveURL(/#compare$/);
  await expect(page.getByRole("button", { name: "开始对比" })).toBeDisabled();
  expect(errors).toEqual([]);
});

test("版本对比图例与明细联动且保留真实阈值", async ({ page }) => {
  const problems = monitorLoads(page);
  const errors = await fixture(page);
  await page.goto("/comparisons/c19");
  await expect(page.locator(".pie-canvas canvas")).toBeVisible();
  await expect(page.getByText("超阈值", { exact: true })).toBeVisible();
  await expect(page.locator(".pie-center strong")).toHaveText("167.81");
  const legend = page
    .locator(".slice-legend")
    .getByRole("button", { name: /原生库/ });
  await legend.focus();
  await expect(page.locator("#apk-region-native_library")).toHaveClass(
    /selected-region/,
  );
  await legend.hover();
  await expect(page.locator("#apk-region-native_library")).toHaveClass(
    /selected-region/,
  );
  await legend.blur();
  await page.mouse.move(0, 0);
  await captures(page, "comparison");
  expect(problems).toEqual([]);
  await page
    .locator(".growth-panel")
    .evaluate((element) => element.scrollIntoView({ block: "start" }));
  await page.screenshot({
    path: "../.buildsize/dark-ui/regions-390.png",
    animations: "disabled",
  });
  expect(errors).toEqual([]);
});

test("相同大小和微量变化不混淆，空构成不绘制", async ({ page }) => {
  await fixture(page, {
    old_apk_bytes: latest - 1024,
    delta_apk_bytes: 1024,
    growth_percent: 0.0006,
    categories: [],
  });
  await page.goto("/comparisons/c19");
  await expect(page.getByText("+1 KiB", { exact: true })).toBeVisible();
  await expect(page.getByText("没有可核对的分类数据。")).toBeVisible();
  await expect(page.locator(".pie-canvas")).toHaveCount(0);
});

test("分类重叠仍保留明细和实际零变化", async ({ page }) => {
  await fixture(page, {
    old_apk_bytes: latest,
    delta_apk_bytes: 0,
    growth_percent: 0,
    categories: [...categories, categories[0]],
  });
  await page.goto("/comparisons/c19");
  await expect(
    page.locator(".compare-summary").getByText("0.00 MiB", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/分类重复、未知/)).toBeVisible();
  await expect(page.locator(".growth-panel")).toBeVisible();
  await expect(page.locator(".pie-canvas")).toHaveCount(0);
});

test("切换变体后清除旧选择，支持本页搜索，常量与断点按原值展示", async ({
  page,
}) => {
  const errors = await fixture(page);
  const alternate = {
    ...builds[0],
    variant: "android-debug",
    compatibility_key: "debug",
    comparison_id: null,
    delta_apk_bytes: null,
    finding_count: null,
  };
  await page.route("**/api/v1/projects/example/builds?*", (r) =>
    r.fulfill({
      json: { items: [builds[19], builds[18], alternate], next_offset: null },
    }),
  );
  await page.route(
    "**/api/v1/projects/example/trend?reference_build_id=b0",
    (r) =>
      r.fulfill({
        json: {
          items: [
            alternate,
            { ...alternate, build_number: "91", apk_file_bytes: null },
            { ...alternate, build_number: "90" },
          ],
        },
      }),
  );
  await page.goto("/projects/example?base=b18&target=b19&group=b18");
  await expect(page.getByRole("button", { name: "开始对比" })).toBeEnabled();
  await page.getByLabel("筛选本页构建号或变体").fill("#111");
  await expect(page.locator(".recent .ant-table-row")).toHaveCount(1);
  await page.getByRole("combobox", { name: "构建变体（本页）" }).click();
  await page
    .locator(".ant-select-item-option-content")
    .filter({ hasText: "android-debug" })
    .click();
  await expect(page).toHaveURL(/variant=android-debug/);
  await expect(page).not.toHaveURL(/(base|target|group)=/);
  await expect(page.getByRole("button", { name: "开始对比" })).toBeDisabled();
  await expect(page.locator(".latest-card")).toContainText("构建 #92");
  await expect(page.getByLabel("筛选本页构建号或变体")).toHaveValue("");
  await page.locator(".trend-chart summary").click();
  await expect(page.locator(".trend-chart pre")).toContainText('"bytes": null');
  await expect(page.locator(".trend-panel canvas")).toBeVisible();
  expect(errors).toEqual([]);
});

test("对比请求失败后保留选择和幂等键，成功后可刷新和返回", async ({ page }) => {
  const errors = await fixture(page);
  const submits: string[] = [];
  await page.route("**/api/v1/comparisons", async (r) => {
    submits.push(r.request().headers()["idempotency-key"]);
    expect(r.request().postDataJSON()).toEqual({
      base_build_id: "b18",
      target_build_id: "b19",
    });
    if (submits.length === 1)
      return r.fulfill({
        status: 503,
        json: { error: { message: "暂时不可用" } },
      });
    return r.fulfill({ json: { comparison_id: "c19" } });
  });
  await page.goto("/projects/example?base=b18&target=b19");
  await page.getByRole("button", { name: "开始对比" }).click();
  await expect(page.getByText("暂时不可用")).toBeVisible();
  await page.getByRole("button", { name: "重试对比" }).click();
  await expect(page).toHaveURL(/comparisons\/c19$/);
  expect(submits).toHaveLength(2);
  expect(submits[1]).toBe(submits[0]);
  await page.getByRole("button", { name: /刷\s*新/ }).click();
  await expect(page.locator(".pie-canvas canvas")).toBeVisible();
  await page.goBack();
  await expect(page.getByRole("button", { name: "开始对比" })).toBeEnabled();
  expect(errors).toEqual([]);
});

test("总量为零或分类无法对账时不归一化，也不推断阈值", async ({ page }) => {
  await fixture(page, { new_apk_bytes: 0, quality_gate: null });
  await page.goto("/comparisons/c19");
  await expect(page.getByText(/总量为零或未知/)).toBeVisible();
  await expect(page.locator(".compare-summary")).toContainText("未评估");
  await expect(page.locator(".pie-canvas")).toHaveCount(0);
});

test("不同总量不强行补齐，仍可展开和复制长路径", async ({ page }) => {
  await fixture(page, { new_apk_bytes: latest + 1 });
  const path = "assets/bin/Data/" + "long_folder/".repeat(12) + "asset.bundle";
  await page.route(
    "**/api/v1/comparisons/c19/changes?*category=native_library*",
    (r) =>
      r.fulfill({
        json: {
          items: [
            {
              path,
              old_bytes: 0,
              new_bytes: 1024,
              delta_bytes: 1024,
              status: "ADDED",
            },
          ],
          next_offset: null,
        },
      }),
  );
  await page.goto("/comparisons/c19");
  await expect(page.getByText(/分类合计与目标/)).toBeVisible();
  await page
    .locator("#apk-region-native_library")
    .getByRole("button", { name: "查看路径" })
    .click();
  const paths = page.getByRole("region", { name: "原生库路径明细" });
  await paths.locator(".full-path summary").click();
  await expect(paths.getByText(path, { exact: true })).toBeVisible();
  await expect(
    paths.getByRole("button", { name: "复制 完整路径" }),
  ).toBeVisible();
});

test("项目数据区失败后可原位重试，未分析的 APK 不记为零", async ({ page }) => {
  const errors = await fixture(page);
  let attempts = 0;
  await page.route("**/api/v1/projects/example/trend", (r) => {
    attempts++;
    return attempts === 1
      ? r.fulfill({ status: 503, json: { error: { message: "趋势读取失败" } } })
      : r.fulfill({ json: { items: builds.slice(0, 1) } });
  });
  await page.goto("/projects/example");
  await expect(page.getByText("趋势读取失败")).toBeVisible();
  await page.getByRole("button", { name: /重\s*试/ }).click();
  await expect(page.locator(".trend-panel canvas")).toBeVisible();
  expect(attempts).toBe(2);
  await page.route("**/api/v1/projects/example/builds?*", (r) =>
    r.fulfill({
      json: {
        items: [
          {
            ...builds[0],
            analysis_revision: null,
            analysis_state: "PENDING",
            apk_file_bytes: null,
          },
        ],
        next_offset: null,
      },
    }),
  );
  await page.reload();
  await expect(page.locator(".latest-card")).toContainText("未排队");
  await expect(page.locator(".latest-card")).not.toContainText("0.00 MiB");
  expect(errors).toEqual([]);
});

test("分类包含负数时只看明细，缺失阈值不作正常处理", async ({ page }) => {
  await fixture(page, {
    categories: [{ ...categories[0], new_bytes: -1 }],
    quality_gate: null,
  });
  await page.goto("/comparisons/c19");
  await expect(page.getByText(/无法确认互斥构成/)).toBeVisible();
  await expect(page.locator(".compare-summary")).toContainText("阈值未评估");
  await expect(page.locator(".pie-canvas")).toHaveCount(0);
});

test("同一统计项在长路径、小平板和手机下不撑开页面", async ({ page }) => {
  const errors = await fixture(page);
  for (const [width, height] of [
    [1100, 920],
    [1099, 900],
    [768, 960],
    [320, 844],
  ]) {
    await page.setViewportSize({ width, height });
    for (const path of ["/projects/example", "/comparisons/c19"]) {
      await page.goto(path);
      const panel = page.locator(
        path.startsWith("/projects") ? ".project-workspace" : ".growth-grid",
      );
      await expect(panel.locator("canvas")).toBeVisible();
      await expect
        .poll(() =>
          panel.evaluate((el) => {
            const [a, b] = Array.from(el.children).map((child) =>
              child.getBoundingClientRect(),
            );
            return {
              within: document.documentElement.scrollWidth <= innerWidth + 1,
              stacked: b.top >= a.bottom - 1,
            };
          }),
        )
        .toEqual({ within: true, stacked: width < 1100 });
    }
  }
  expect(errors).toEqual([]);
});
