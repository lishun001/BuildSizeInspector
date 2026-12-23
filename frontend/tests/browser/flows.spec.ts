import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
const fixture = JSON.parse(
  readFileSync(process.env.BUILDSIZE_BROWSER_FIXTURE!, "utf8"),
);
async function login(
  page: import("@playwright/test").Page,
  username = "admin",
) {
  await page.goto("/login");
  await page.getByLabel("用户名", { exact: true }).fill(username);
  await page
    .getByLabel("密码", { exact: true })
    .fill(
      username === "viewer"
        ? process.env.BUILDSIZE_BROWSER_VIEWER_PASSWORD!
        : process.env.BUILDSIZE_BROWSER_PASSWORD!,
    );
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "选择项目", exact: true }),
  ).toBeVisible();
}
test("登录、浏览器授权上传、异步分析、比较、证据、复核与设置", async ({
  page,
}) => {
  await login(page);
  const csrf = await page.request
    .get("/api/v1/auth/me")
    .then((r) => r.json())
    .then((v) => v.csrf_token);
  const headers = {
    "X-CSRF-Token": csrf,
    Origin: process.env.BUILDSIZE_BROWSER_ORIGIN!,
  };
  const initialized = await page.request.post(
    "/api/v1/projects/demo-game/builds",
    {
      headers: { ...headers, "Idempotency-Key": fixture.manifest.run_id },
      data: fixture.manifest,
    },
  );
  expect(initialized.status()).toBe(201);
  const id = (await initialized.json()).build_id;
  for (const artifact of fixture.manifest.artifacts) {
    const response = await page.request.put(
      `/api/v1/builds/${id}/artifacts/${artifact.role}`,
      {
        headers: {
          ...headers,
          "Content-Type": "application/octet-stream",
          "X-Content-SHA256": artifact.sha256,
        },
        data: readFileSync(fixture.paths[artifact.role]),
      },
    );
    expect(response.status()).toBe(201);
  }
  const sealed = await page.request.post(`/api/v1/builds/${id}/finalize`, {
    headers,
    data: {},
  });
  expect(sealed.status()).toBe(202);
  await expect
    .poll(
      async () =>
        (await page.request.get(`/api/v1/builds/${id}`).then((r) => r.json()))
          .analysis_state,
      { timeout: 30000 },
    )
    .toBe("PARTIAL");
  const built = await page.request
    .get(`/api/v1/builds/${id}`)
    .then((r) => r.json());
  await page.goto(`/builds/${id}`);
  await expect(
    page.getByRole("heading", { name: "构建 #browser-target" }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "APK 文件", exact: true }).click();
  await expect(page.getByText(fixture.path, { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() => Reflect.get(globalThis, "__xss")),
  ).toBeUndefined();
  expect(await page.locator("img").count()).toBe(0);
  await page.getByRole("button", { name: /下\s*页/ }).click();
  await expect(page.getByText("第 2 页", { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/offset=25/);
  await page.getByRole("tab", { name: "Unity 资源", exact: true }).click();
  await expect(
    page.getByText(
      "Unity packed bytes：独立序列化指标，不能与 APK 压缩增量相加。",
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: "查看版本差异", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "版本对比", exact: true }),
  ).toBeVisible();
  const baselineHeader = page
    .locator(".compare-kicker")
    .filter({ hasText: "基线构建" });
  await expect(
    baselineHeader.getByRole("link", {
      name: "构建 #browser-base",
      exact: true,
    }),
  ).toBeVisible();
  const targetHeader = page
    .locator(".compare-kicker")
    .filter({ hasText: "目标构建" });
  await expect(
    targetHeader.getByRole("link", {
      name: "构建 #browser-target",
      exact: true,
    }),
  ).toHaveAttribute("href", `/builds/${id}`);
  const details = page.locator(".build-details");
  await details.locator("summary").click();
  await expect(details).toContainText(built.metadata.version_name);
  await expect(details).toContainText(built.metadata.branch);
  await details.locator("summary").click();
  await expect(
    page.getByRole("tab", { name: "文件差异", exact: true }),
  ).toHaveCount(0);
  await page.goto(
    `/comparisons/${built.result.comparison_id}?tab=files&q=native.so&offset=25`,
  );
  await expect(
    page.getByRole("tab", { name: "增长来源", selected: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("columnheader", { name: "APK 区域", exact: true }),
  ).toBeVisible();
  // 宽屏按参考图居中，表格、摘要和标签共享同一内容边界。
  await page.setViewportSize({ width: 2557, height: 1187 });
  const layout = await page.evaluate(() => {
    const box = (selector: string) =>
      document.querySelector(selector)!.getBoundingClientRect();
    const stats = box(".compare-summary");
    return {
      width: stats.width,
      centered:
        Math.abs(
          stats.left +
            stats.width / 2 -
            (box(".app-topbar").width / 2 + box(".app-topbar").left),
        ) < 1,
      aligned: [
        ".compare-head",
        ".comparison-context",
        ".ant-tabs-nav",
        ".growth-grid",
      ].every(
        (s) =>
          Math.abs(box(s).left - stats.left) < 1 &&
          Math.abs(box(s).width - stats.width) < 1,
      ),
      columns: document.querySelectorAll(".compare-metrics .build-value")
        .length,
    };
  });
  expect(layout).toEqual({
    width: 1760,
    centered: true,
    aligned: true,
    columns: 3,
  });
  await page.screenshot({
    path: "../.buildsize/comparison-wide.png",
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  const apkRegion = (label: string) =>
    page.getByRole("row").filter({
      has: page.getByRole("rowheader", { name: label, exact: true }),
    });
  const bundleRegion = apkRegion("首包 Bundle");
  await expect(bundleRegion).toContainText("两包均无条目");
  const otherRegion = apkRegion("其他条目");
  await expect(
    otherRegion.getByText("kotlin/kotlin.kotlin_builtins", { exact: true }),
  ).toBeVisible();
  await otherRegion.getByRole("button", { name: "查看路径" }).click();
  await expect(
    page.getByRole("region", { name: "其他条目路径明细" }).getByRole("cell", {
      name: "kotlin/kotlin.kotlin_builtins",
      exact: true,
    }),
  ).toBeVisible();
  const overheadRegion = apkRegion("APK 容器开销");
  await expect(overheadRegion).toContainText("中央目录前的 APK 签名块");
  await expect(overheadRegion).toContainText("包尾的中央目录和结束记录");
  await expect(overheadRegion).toContainText("无独立 ZIP 路径");
  const assetsRegion = apkRegion("其他 assets");
  await assetsRegion.getByRole("button", { name: "查看路径" }).click();
  await expect(page.getByText(fixture.path, { exact: true })).toBeVisible();
  await expect(
    page.getByText("lib/arm64-v8a/native.so", { exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: /^下\s*页$/ }).click();
  await expect(
    page.getByText("assets/page-29.bin", { exact: true }),
  ).toBeVisible();
  await apkRegion("原生库").getByRole("button", { name: "查看路径" }).click();
  await expect(
    page.getByText("lib/arm64-v8a/native.so", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("assets/page-29.bin", { exact: true }),
  ).toHaveCount(0);
  await apkRegion("DEX").getByRole("button", { name: "查看路径" }).click();
  await expect(
    page.getByRole("row", { name: /classes\.dex 未变/ }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Unity 资源", exact: true }).click();
  await expect(
    page.getByText("AssetBundle 差异", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("ui.bundle", { exact: true })).toBeVisible();
  await expect(page.getByText("YooAsset", { exact: true })).toHaveCount(2);
  await expect(
    page.getByText("assets/custom-packed", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("stable.bundle", { exact: true })).toHaveCount(0);
  const samePaths = page
    .getByRole("row")
    .filter({ hasText: "same-paths.bundle" });
  await expect(samePaths).toContainText("新增 0 / 移出 0");
  await samePaths.getByRole("button", { expanded: false }).click();
  const inline = page.getByRole("region", {
    name: "same-paths.bundle 资源明细",
  });
  const peakLevel = inline
    .getByRole("row")
    .filter({ hasText: "Assets/UI/PeakLevel.png" });
  await expect(peakLevel).toContainText("未采集");
  await expect(inline.getByText(/构建报告未记录本页资源的大小/)).toBeVisible();
  await inline.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: "../.buildsize/bundle-inline.png",
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(peakLevel.getByText("目标大小")).toBeVisible();
  await peakLevel.scrollIntoViewIfNeeded();
  await expect(peakLevel.getByText("未采集").last()).toBeInViewport();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await samePaths.getByRole("button", { expanded: true }).click();
  await expect(peakLevel).not.toBeVisible();
  const changed = page.getByRole("row").filter({ hasText: "ui.bundle" });
  await changed.getByRole("button", { expanded: false }).click();
  await expect(page.getByText("+0.50 MiB", { exact: true })).toBeVisible();
  await expect(page.getByText("移出", { exact: true })).toBeVisible();
  await changed.getByRole("button", { expanded: true }).click();
  await page
    .getByRole("button", { name: "查看 ui.bundle 中的资源", exact: true })
    .click();
  await expect(
    page.getByText("ui.bundle · 资源清单", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("Assets/UI/NewMenu.prefab", { exact: true }),
  ).toBeVisible();
  const drawer = page.getByRole("dialog");
  const mainAsset = drawer
    .getByRole("row")
    .filter({ hasText: "Assets/Scenes/Main.unity" });
  await expect(mainAsset).toContainText("1.00 MiB");
  await expect(mainAsset).toContainText("1.50 MiB");
  await expect(mainAsset).toContainText("+0.50 MiB");
  // 验证复制的是原始整数，不写开发者的系统剪贴板。
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          document.body.dataset.copied = text;
        },
      },
    });
  });
  await mainAsset
    .getByRole("button", { name: "复制 524288 bytes", exact: true })
    .click();
  await expect(page.locator("body")).toHaveAttribute("data-copied", "524288");
  await page.evaluate(() => {
    Reflect.deleteProperty(navigator, "clipboard");
    delete document.body.dataset.copied;
  });
  await expect(
    drawer.getByRole("row").filter({ hasText: "OldMenu" }),
  ).toContainText("-0.06 MiB");
  await expect(
    drawer.getByRole("row").filter({ hasText: "NewMenu" }),
  ).toContainText("+103 bytes");
  await expect(
    drawer.getByRole("row").filter({ hasText: "Unknown" }),
  ).toContainText("未采集");
  await page.screenshot({
    path: "../.buildsize/bundle-resource-drawer.png",
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(mainAsset.getByText("目标大小")).toBeVisible();
  await expect(mainAsset.getByText("+0.50 MiB")).toBeInViewport();
  await expect
    .poll(() =>
      drawer.evaluate((element) => element.scrollWidth <= window.innerWidth),
    )
    .toBe(true);
  await page.screenshot({
    path: "../.buildsize/bundle-resource-mobile.png",
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole("tab", { name: "基线构建", exact: true }).click();
  await expect(
    page.getByText("Assets/UI/OldMenu.prefab", { exact: true }),
  ).toBeVisible();
  const bundleSearch = page.getByLabel("搜索 Bundle 资源路径", { exact: true });
  await bundleSearch.fill("OldMenu");
  await bundleSearch.press("Enter");
  await expect(page.getByText("共 1 项资源", { exact: true })).toBeVisible();
  await drawer.getByRole("tab", { name: "大小对比" }).click();
  await expect(
    drawer.getByRole("row").filter({ hasText: "OldMenu" }),
  ).toContainText("移出");
  await expect(mainAsset).toHaveCount(0);
  await page.getByRole("button", { name: "关闭" }).click();
  await page
    .getByRole("button", { name: "查看 custom-packed 中的资源" })
    .click();
  await expect(
    drawer.getByText("目标构建缺少该 Bundle 的资源清单"),
  ).toBeVisible();
  await page.getByRole("button", { name: "关闭" }).click();
  await page.getByRole("tab", { name: "配置差异", exact: true }).click();
  await expect(page.locator(".bundle-resource-trigger")).toHaveCount(0);
  await expect(
    page.getByText("核对两次构建的打包设置", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("「缺失/未知」表示那次构建没有记录该设置。", {
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "Git 变更" }).click();
  await expect(page.getByText("1 次提交 · 1 个变更文件")).toBeVisible();
  await expect(
    page.getByText("Demo/Assets/Scenes/Main.unity", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/工作区有未提交改动/)).toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.screenshot({
    path: "../.buildsize/git-comparison.png",
    animations: "disabled",
    fullPage: true,
  });
  await page.setViewportSize({ width: 375, height: 1400 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "打开导航" })).toBeVisible();
  await expect(
    page.getByRole("link", { name: "查看 AI 分析和资源关联" }),
  ).toBeInViewport();
  await page.screenshot({
    path: "../.buildsize/git-comparison-mobile.png",
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.getByRole("tab", { name: "AI 分析" }).click();
  await expect(page).toHaveURL(/tab=ai/);
  await expect(
    page.getByRole("heading", { name: "优化效果核对" }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "移出复核" })).toBeVisible();
  await expect(page.getByRole("img", { name: "同组 APK 实测" })).toBeVisible();
  const group = page
    .locator(".ai-group")
    .filter({ hasText: "Git 关联" })
    .first();
  await expect(group.locator(".ai-evidence")).toHaveCount(0);
  await group.locator(":scope > summary").click();
  await expect(group.locator(".ai-evidence").first()).toBeVisible();
  await group.locator(":scope > summary").click();
  await expect(group.locator(".ai-evidence")).toHaveCount(0);
  if (process.env.BUILDSIZE_LIVE_AI_TEST === "1") {
    test.setTimeout(110000);
    const summary = page.getByRole("heading", { name: /本次变化/ });
    await expect(summary).toBeVisible({ timeout: 45000 });
    await page.locator(".ai-insight .ai-references > summary").first().click();
    await page.locator(".ai-insight .ai-evidence > summary").first().click();
    await page
      .locator(".ai-insight .ai-evidence details > summary")
      .first()
      .click();
    await expect(page.locator(".ai-insight pre").first()).toBeVisible();
    const canvas = await page
      .locator(".ai-facts canvas")
      .first()
      .elementHandle();
    await page.getByLabel("构建问题").fill("本次移除了哪些 APK 条目？");
    expect(await canvas!.evaluate((node) => node.isConnected)).toBe(true);
    await page.getByRole("button", { name: "发送问题" }).click();
    await expect(page.getByRole("heading", { name: /回答/ })).toBeVisible({
      timeout: 45000,
    });
    await page.reload();
    await expect(page.getByRole("heading", { name: /回答/ })).toBeVisible();
    await page.locator(".ai-insight .ai-references > summary").first().click();
  } else {
    await expect(page.getByText("尚未启用大模型")).toBeVisible();
    await expect(page.getByRole("button", { name: "发送问题" })).toHaveCount(0);
  }
  await page.getByRole("tab", { name: "AI 分析" }).scrollIntoViewIfNeeded();
  const aiPreview =
    process.env.BUILDSIZE_LIVE_AI_TEST === "1" ? "ai-live" : "ai-disabled";
  await page.screenshot({
    path: `../.buildsize/${aiPreview}.png`,
    animations: "disabled",
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .locator(".ai-workspace")
    .evaluate((el) => el.scrollIntoView({ block: "start" }));
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    )
    .toBe(true);
  await page.screenshot({
    path: `../.buildsize/${aiPreview}-mobile.png`,
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole("tab", { name: "原因与证据", exact: true }).click();
  await expect(
    page.getByText("数据层或来源证据不完整", { exact: true }),
  ).toBeVisible();
  const duplicate = page.getByRole("article").filter({ hasText: "徽章.png" });
  await duplicate.getByRole("button", { name: "查看证据" }).click();
  await expect(
    drawer.getByText("Packages/com.example.menu/UI/徽章.png", { exact: true }),
  ).toBeVisible();
  await expect(
    drawer.getByText("Assets/Store/Icons/徽章.png", { exact: true }),
  ).toBeVisible();
  await expect(
    drawer.getByText("com.example.menu", { exact: true }),
  ).toBeVisible();
  await expect(
    drawer.getByText("Sprite、Texture2D", { exact: true }),
  ).toHaveCount(2);
  await expect(drawer.getByText("32,768 bytes", { exact: true })).toBeVisible();
  await expect(
    drawer.getByText("assets/bin/Data/" + "1".repeat(32), { exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: "../.buildsize/duplicate-evidence.png",
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(() => drawer.evaluate((el) => el.scrollWidth <= window.innerWidth))
    .toBe(true);
  await page.screenshot({
    path: "../.buildsize/duplicate-evidence-mobile.png",
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await drawer.getByRole("button", { name: "关闭" }).click();
  await page.goto(
    `/comparisons/${built.result.comparison_id}?tab=findings&offset=25`,
  );
  const findingType = page.getByRole("combobox", { name: "发现类型" });
  const confidence = page.getByRole("combobox", { name: "置信等级" });
  await findingType.click();
  await page.getByText("原生库增长", { exact: true }).click();
  await expect(page).toHaveURL(/rule_id=NATIVE_GROWTH_UNEXPLAINED/);
  await expect(page).not.toHaveURL(/offset=25/);
  const nativeGrowth = page.getByRole("heading", {
    name: "native 增长缺少精确内部映射",
    exact: true,
  });
  await expect(nativeGrowth).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "新增 native 库条目", exact: true }),
  ).toHaveCount(0);
  await confidence.click();
  await page.getByText("已观测事实", { exact: true }).click();
  await expect(
    page.getByText("没有符合筛选条件的发现", { exact: true }),
  ).toBeVisible();
  await confidence.click();
  await page.getByText("待验证假设", { exact: true }).click();
  await page.reload();
  await expect(nativeGrowth).toBeVisible();
  await page
    .getByRole("button", { name: "查看证据", exact: true })
    .first()
    .click();
  await expect(
    page
      .getByText("证据 1 · apk", { exact: true })
      .or(page.getByText("证据 1 · derived_analysis", { exact: true })),
  ).toBeVisible();
  await page.getByRole("button", { name: "确认发现", exact: true }).click();
  await expect(page.getByText("已确认", { exact: true }).last()).toBeVisible();
  await page.getByRole("button", { name: "关闭", exact: true }).click();
  await page.goto("/projects/demo-game/settings");
  await expect(page.getByText("项目磁盘占用")).toBeVisible();
  await expect(page.getByText("合计 · 7 个文件")).toBeVisible();
  await expect(page.getByText("<0.01 MiB", { exact: true })).toBeVisible();
  await page.screenshot({
    path: "../.buildsize/storage-desktop.png",
    animations: "disabled",
  });
  await page.getByRole("button", { name: "预览清理" }).click();
  const cleanup = page.getByRole("dialog");
  await expect(
    cleanup.getByRole("link", { name: "构建 #browser-base" }),
  ).toBeVisible();
  const oldBuild = await cleanup
    .getByRole("link", { name: "构建 #browser-base" })
    .getAttribute("href");
  await expect(cleanup.getByText(/满 24 小时/)).toBeVisible();
  await expect(cleanup).toHaveCSS("opacity", "1");
  await expect(cleanup).toHaveCSS("transform", "none");
  await page.screenshot({ path: "../.buildsize/storage-preview.png" });
  await cleanup.getByRole("button", { name: /取\s*消/ }).click();
  await expect(cleanup).not.toBeVisible();
  await page.getByLabel("净增长阈值", { exact: true }).fill("1");
  await page.getByRole("button", { name: "保存规则", exact: true }).click();
  await expect(
    page.getByText("配置已保存；旧比较保留其冻结版本。", { exact: true }),
  ).toBeVisible();
  await page.goto("/projects/demo-game");
  await expect(
    page.getByRole("heading", { name: "测试项目", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("navigation")
    .getByRole("link", { name: "版本对比" })
    .click();
  await expect(page).toHaveURL(/#compare$/);
  await expect(page.getByRole("button", { name: "开始对比" })).toBeDisabled();
  await page.getByRole("combobox", { name: "基线构建", exact: true }).click();
  await page
    .getByText("#browser-base · android-release-arm64", { exact: true })
    .filter({ visible: true })
    .click();
  const targetSelect = page.getByRole("combobox", {
    name: "目标构建",
    exact: true,
  });
  await targetSelect.click();
  await targetSelect.press("Enter");
  await expect(page).toHaveURL(new RegExp("target=" + id));
  await page.getByRole("button", { name: "开始对比", exact: true }).click();
  await details.locator("summary").click();
  await expect(page.getByText("基线选择理由", { exact: true })).toBeVisible({
    timeout: 15000,
  });
  await expect(
    baselineHeader.getByRole("link", {
      name: "构建 #browser-base",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    targetHeader.getByRole("link", {
      name: "构建 #browser-target",
      exact: true,
    }),
  ).toBeVisible();
  await page.goto("/projects/demo-game");
  await expect(
    page.getByRole("heading", { name: "测试项目", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".trend-panel canvas")).toBeVisible();
  await page.screenshot({
    path: process.env.BUILDSIZE_BROWSER_SCREENSHOT,
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    page.getByRole("heading", { name: "测试项目", exact: true }),
  ).toBeVisible();
  // 图表使用 ResizeObserver，需等待其处理视口变化；仍严格检查无页面横向溢出。
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    )
    .toBe(true);
  await page.goto(
    `/comparisons/${built.result.comparison_id}?tab=findings&confidence=hypothesis`,
  );
  await expect(targetHeader).toContainText("构建 #browser-target");
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    )
    .toBe(true);
  await expect(
    page.getByText("待验证假设", { exact: true }).first(),
  ).toBeVisible();
  await page.goto(`/comparisons/${built.result.comparison_id}?tab=growth`);
  const visibleTabs = page.locator(".page-tabs > .ant-tabs-nav [role=tab]");
  await expect(visibleTabs).toHaveCount(6);
  for (const name of ["原因与证据", "增长来源"]) {
    // 聚焦后组件会在辅助名称前加上标签序号。
    const item = visibleTabs.filter({ hasText: name });
    await item.focus();
    await page.keyboard.press("Enter");
    await expect(item).toHaveAttribute("aria-selected", "true");
    await expect(item).toBeInViewport();
  }
  const area = page.locator(".growth-panel .record-content").first();
  await expect
    .poll(() => area.evaluate((e) => e.scrollWidth > e.clientWidth))
    .toBe(true);
  // 窄屏时图表排在明细上方，先滚到表格，再在表内左右核对。
  await page
    .locator(".growth-panel")
    .evaluate((el) => el.scrollIntoView({ block: "start" }));
  await area.evaluate((e) => (e.scrollLeft = e.scrollWidth));
  await expect(
    apkRegion("原生库").getByRole("button", { name: "查看路径" }),
  ).toBeInViewport();
  await apkRegion("原生库").getByRole("button", { name: "查看路径" }).click();
  await expect(
    page.getByText("lib/arm64-v8a/native.so", { exact: true }),
  ).toBeVisible();
  await area.evaluate((e) => (e.scrollLeft = 0));
  await expect(
    page.getByText("lib/arm64-v8a/native.so", { exact: true }),
  ).toBeInViewport();
  await page
    .locator(".growth-panel")
    .evaluate((el) => el.scrollIntoView({ block: "start" }));
  await page.screenshot({
    path: "../.buildsize/comparison-growth-mobile.png",
    animations: "disabled",
  });
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    )
    .toBe(true);

  await page.goto("/projects/demo-game");
  await page.getByRole("button", { name: /磁盘空间/ }).click();
  await expect(page.getByText("合计 · 7 个文件")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      ),
    )
    .toBe(true);
  await page.screenshot({
    path: "../.buildsize/storage-mobile.png",
    animations: "disabled",
  });
  await page.getByRole("button", { name: "预览清理" }).click();
  await cleanup.getByRole("button", { name: "确认清理" }).click();
  await expect(page.getByText("清理计划已执行")).toBeVisible();
  await expect(page.getByText(/已标记待删除/)).toBeVisible();
  await page.getByRole("button", { name: "预览清理" }).click();
  await expect(cleanup.getByText("当前没有符合条件的数据")).toBeVisible();
  await expect(
    cleanup.getByRole("button", { name: "确认清理" }),
  ).toBeDisabled();
  await page.goto(oldBuild!);
  await expect(page.getByRole("button", { name: "重新分析" })).toBeDisabled();
  await expect(page.getByText("原始产物已过期，索引保留")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "下载 build_meta" }),
  ).toBeVisible();
});
test("viewer 只读、跨项目隐藏及无基线/错误空态", async ({ page }) => {
  await login(page, "viewer");
  await expect(page.getByRole("link", { name: "系统设置" })).toHaveCount(0);
  await page.goto("/projects/demo-game/settings");
  await expect(page.getByText("合计 · 7 个文件")).toBeVisible();
  await expect(page.getByRole("button", { name: "预览清理" })).toHaveCount(0);
  await expect(
    page.getByText("只读：只有项目管理员可修改规则及查看审计。", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "保存规则", exact: true }),
  ).toBeDisabled();
  await page.goto(`/builds/${fixture.foreign}`);
  await expect(
    page.getByText("资源不存在或无项目权限", { exact: true }),
  ).toBeVisible();
  await page.goto(`/comparisons/${fixture.first_comparison}`);
  await expect(
    page.getByText("首版无基线：可以查看当前包，增量保持未知。", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.locator(".compare-kicker").filter({ hasText: "基线构建" }),
  ).toContainText("无基线");
  await expect(
    page
      .locator(".compare-kicker")
      .filter({ hasText: "目标构建" })
      .getByRole("link", { name: "构建 #browser-base", exact: true }),
  ).toBeVisible();
  await page.getByRole("tab", { name: "原因与证据", exact: true }).click();
  await page
    .getByRole("button", { name: "查看证据", exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("button", { name: "确认发现", exact: true }),
  ).toBeDisabled();
});

test("系统配置受独立授权保护，密钥不回填，修改可跨刷新生效", async ({
  page,
}) => {
  await login(page);
  await page.getByRole("link", { name: "系统设置" }).click();
  await expect(page.getByText("AI 配置", { exact: true })).toBeVisible();
  const key = page.getByLabel("API Key", { exact: true });
  const url = page.getByLabel("Base URL", { exact: true });
  const model = page.getByLabel("模型名称", { exact: true });
  const enabled = page.getByRole("switch", { name: "启用 AI" });
  const auto = page.getByRole("switch", { name: "自动分析" });
  const save = page.getByRole("button", { name: "保存配置" });
  const check = page.getByRole("button", { name: "测试连接" });
  await expect(key).toHaveValue("");
  await expect(save).toBeDisabled();
  if (process.env.BUILDSIZE_LIVE_AI_TEST === "1") {
    await check.click();
    await expect(page.getByText(/连接成功/)).toBeVisible({ timeout: 70000 });
  } else {
    await expect(auto).toBeDisabled();
    await enabled.click();
    await auto.click();
    await model.fill("example/test-model");
    await key.fill("synthetic-browser-fixture");
    await save.click();
    await expect(page.getByText(/配置已保存/)).toBeVisible();
    await expect(key).toHaveValue("");
    await page.reload();
    await expect(key).toHaveValue("");
    await expect(model).toHaveValue("example/test-model");
    await expect(enabled).toBeChecked();
    await expect(auto).not.toBeChecked();
  }
  await expect(page.getByText(/已配置。留空/)).toBeVisible();
  const controls = await Promise.all([check.boundingBox(), save.boundingBox()]);
  expect(controls[0]?.y).toEqual(controls[1]?.y);
  expect((await url.boundingBox())!.width).toBeGreaterThan(600);
  await page.screenshot({
    path: "../.buildsize/ai-settings.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 375, height: 1100 });
  await page.getByRole("button", { name: "打开导航" }).click();
  await expect(page.getByRole("link", { name: "系统设置" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.screenshot({
    path: "../.buildsize/ai-settings-mobile.png",
    fullPage: true,
  });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375);
  await key.fill("unsaved");
  await url.fill("https://new.example.org/v1");
  await expect(key).toHaveValue("");
  await check.click();
  await expect(page.getByText(/更换 Base URL 后/)).toBeVisible();
  await page.reload();
  await expect(url).toHaveValue("https://openrouter.ai/api/v1");
});

test("Git 设置按项目保存，限制采集范围", async ({ page }) => {
  await login(page);
  await page.getByRole("link", { name: "系统设置" }).click();
  await page.getByRole("tab", { name: "Git 仓库" }).click();
  await page.getByRole("button", { name: "选择仓库" }).first().click();
  await page.getByLabel("Unity 工程根目录").fill("Demo");
  await page.getByLabel("仓库网页地址").fill("https://github.com/example/game");
  await page.getByRole("button", { name: "保存 Git 配置" }).click();
  await expect(page.getByText("Git 配置已保存")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Unity 工程根目录")).toHaveValue("Demo");
  await page.screenshot({
    path: "../.buildsize/git-settings.png",
    fullPage: true,
  });
  await page.setViewportSize({ width: 375, height: 1400 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "打开导航" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "保存 Git 配置" }),
  ).toBeInViewport();
  await page.screenshot({
    path: "../.buildsize/git-settings-mobile.png",
    animations: "disabled",
  });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375);
  const builds = await page.request
    .get("/api/v1/projects/demo-game/builds")
    .then((r) => r.json());
  const target = builds.items.find(
    (item: { build_number: string }) => item.build_number === "browser-target",
  );
  await page.goto(`/comparisons/${target.comparison_id}?tab=git`);
  const commit = page.getByRole("link", { name: /game · 333333333333/ });
  await expect(commit).toHaveAttribute(
    "href",
    "https://github.com/example/game/commit/" + "3".repeat(40),
  );
  await expect(commit.locator("code")).toHaveCSS(
    "text-decoration-line",
    "underline",
  );
  await page.screenshot({
    path: "../.buildsize/git-linked-mobile.png",
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1440, height: 880 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page.getByRole("navigation")).toHaveCount(1);
  await expect(
    page.getByRole("link", { name: "查看变更", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: "../.buildsize/git-first-viewport.png",
    animations: "disabled",
  });
  await page.locator(".git-changes").screenshot({
    path: "../.buildsize/git-linked-panel.png",
    animations: "disabled",
  });
  await page.getByRole("button", { name: "退出登录" }).click();
  await expect(page.getByRole("heading", { name: "登录工作台" })).toBeVisible();
  expect((await page.request.get("/api/v1/auth/me")).status()).toBe(401);
});
