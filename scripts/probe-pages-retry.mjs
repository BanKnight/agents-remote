#!/usr/bin/env bun
// probe-pages-retry.mjs — pages 面板错误态重试按钮探针（2026-11-09 错误态恢复批验收）。
//
// 单测验不到的面：浏览器内错误注入（route 拦截 config 500）下的完整恢复行为链——
// 错误面板 + 重试按钮在场 → 后端仍失败时重试保持错误态（refetch 期骨架→回来）→
// 后端恢复后重试恢复根行。跑法：bun scripts/probe-pages-retry.mjs
//（dev api 43011 + web 43012 需在跑；真登录 agents-remote 项目）。
// 断言：
//   1. 错误面板显示「加载页面配置失败」+ 重试按钮在场（ResourceStatePanel children 槽）。
//   2. 重试（后端仍 500）→ refetch 期短暂回骨架（isLoading），失败后错误面板回来且按钮可用。
//   3. 放行后重试 → 根行恢复（/p/agents-remote/ 在场）。
// 密码自读不打印。

import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const WEB_ORIGIN = "http://127.0.0.1:43012";
const CONFIG_GLOB = "**/api/projects/agents-remote/pages/config";
const results = [];
const record = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
};

const browser = await chromium.launch();
try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
  });
  const page = await context.newPage();
  await page.addInitScript(() => localStorage.setItem("workbenchRightCollapsed", "false"));

  // 500 注入（登录页之后才挂——login 是 /api/auth/login 不同 glob，无冲突，直接全程挂）。
  let failConfig = true;
  await page.route(CONFIG_GLOB, async (route) => {
    if (failConfig)
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: '{"error":{"code":"X","message":"injected"}}',
      });
    else await route.continue();
  });

  await page.goto(`${WEB_ORIGIN}/`);
  await page.locator("input[type='password']").fill(await readAppPassword());
  await page.locator("button[type='submit']").click();
  await page.waitForTimeout(600);
  await page.goto(`${WEB_ORIGIN}/projects/agents-remote?v=1`);
  await page.waitForSelector("nav.side", { timeout: 15000 });

  const aside = page.locator("main > div > aside").nth(1);
  await aside.getByRole("tab", { name: "页面" }).click();

  // 1) 错误面板 + 重试按钮在场。
  await aside.getByText("加载页面配置失败").waitFor({ timeout: 8000 });
  const retryBtn = aside.getByRole("button", { name: "重试" });
  const retryVisible = await retryBtn.isVisible();
  record("error panel shows retry button", retryVisible);

  // 1b) 样式契约（§6.82）：面板圆角 card 档 20、标题 15/600 紧凑档、正文 13、
  //     标题/正文 = 对比度校正的 --c-danger-text；重试钮 = glisse filled 主蓝 40 高无渐变。
  const style = await aside.evaluate((a) => {
    const titleEl = [...a.querySelectorAll("p")].find((p) =>
      p.textContent?.includes("加载页面配置失败"),
    );
    const panel = titleEl?.parentElement;
    if (!panel) return null;
    const msgEl = [...panel.querySelectorAll("p")].find((p) => p !== titleEl);
    const btn = panel.querySelector("button");
    const probeColor = document.createElement("span");
    probeColor.style.color = "var(--c-danger-text)";
    document.body.appendChild(probeColor);
    const dangerText = getComputedStyle(probeColor).color;
    probeColor.remove();
    const probeBg = document.createElement("span");
    probeBg.style.backgroundColor = "var(--primary)";
    document.body.appendChild(probeBg);
    const primaryBg = getComputedStyle(probeBg).backgroundColor;
    probeBg.remove();
    const ps = getComputedStyle(panel);
    const ts = getComputedStyle(titleEl);
    const ms = msgEl ? getComputedStyle(msgEl) : null;
    const bs = btn ? getComputedStyle(btn) : null;
    const br = btn?.getBoundingClientRect();
    const ir = btn?.querySelector("[data-shell-icon]")?.getBoundingClientRect();
    return {
      radius: ps.borderRadius,
      titleFontSize: ts.fontSize,
      titleFontWeight: ts.fontWeight,
      titleColor: ts.color,
      msgFontSize: ms?.fontSize ?? "",
      msgColor: ms?.color ?? "",
      dangerText,
      btnClass: btn?.className ?? "",
      btnVariant: btn?.getAttribute("data-variant") ?? "",
      btnBg: bs?.backgroundColor ?? "",
      btnBgImage: bs?.backgroundImage ?? "",
      btnHeight: br?.height ?? 0,
      btnIconW: ir?.width ?? 0,
      btnIconH: ir?.height ?? 0,
      primaryBg,
    };
  });
  record("error panel card radius 20px", style?.radius === "20px", `实测 ${style?.radius}`);
  record(
    "error panel title compact title tier + danger text token",
    style?.titleFontSize === "15px" &&
      style?.titleFontWeight === "600" &&
      style?.titleColor === style?.dangerText,
    `实测 ${style?.titleFontSize}/${style?.titleFontWeight} ${style?.titleColor} vs ${style?.dangerText}`,
  );
  record(
    "error panel message footnote 13px + danger text token",
    style?.msgFontSize === "13px" && style?.msgColor === style?.dangerText,
    `实测 ${style?.msgFontSize} ${style?.msgColor} vs ${style?.dangerText}`,
  );
  record(
    "retry button is glisse filled primary lg 40px (no gradient)",
    (style?.btnClass.includes("lg-button") ?? false) &&
      style?.btnVariant === "filled" &&
      style?.btnHeight === 40 &&
      // glisse filled 钮自带 rim 高光 background-image（data:image/png）——断言「无渐变」，
      // 不断言 backgroundImage === none（旧 ActionButton 的 bg-gradient-to-r 才会出 gradient）。
      !(style?.btnBgImage ?? "").includes("gradient") &&
      style?.btnBg === style?.primaryBg,
    `实测 class=${style?.btnClass} variant=${style?.btnVariant} h=${style?.btnHeight} bg=${style?.btnBg} img=${(style?.btnBgImage ?? "").slice(0, 40)}`,
  );
  // ShellIcon svg 无固有尺寸（WebKit 裸 svg 收缩 0×0，frontend-notes §15⑤）——锁显式 size-5=20×20。
  record(
    "retry button icon explicit 20px (size-5)",
    style?.btnIconW === 20 && style?.btnIconH === 20,
    `实测 ${style?.btnIconW}×${style?.btnIconH}`,
  );

  // 2) 点击重试（仍 500）→ refetch 期短暂回骨架（isLoading），失败后错误面板回来。
  //    先等 refetch 响应落地再断「错误面板 + 按钮可用」：点完立刻轮询会读到点击前的
  //    旧 DOM（同一帧内尚未重渲染成骨架）→ 假通过后紧接着 click2 撞上卸载 = detached；
  //    而全局 retry:1 会再等 ~1s 自动重试，期间 isLoading 为真（骨架），只有重试耗尽后
  //    错误面板才稳定回来（按钮 enabled = refetch 结束）。
  await Promise.all([
    page.waitForResponse((r) => r.url().includes("/api/projects/agents-remote/pages/config")),
    retryBtn.click(),
  ]);
  await page.waitForFunction(
    () => {
      const a = document.querySelectorAll("main > div > aside")[1];
      const btn = [...(a?.querySelectorAll("button") ?? [])].find((b) =>
        b.textContent?.includes("重试"),
      );
      return (
        (a?.textContent?.includes("加载页面配置失败") ?? false) &&
        !!btn &&
        !btn.disabled &&
        btn.getAttribute("aria-busy") === null
      );
    },
    { timeout: 6000 },
  );
  record("retry with failing backend keeps error state", true);

  // 3) 放行 → 点重试 → 根行恢复（同样先等响应落地，避免点击撞上上一轮卸载）。
  failConfig = false;
  await Promise.all([
    page.waitForResponse((r) => r.url().includes("/api/projects/agents-remote/pages/config")),
    retryBtn.click(),
  ]);
  await page.waitForFunction(
    () => {
      const a = document.querySelectorAll("main > div > aside")[1];
      return a?.textContent?.includes("/p/agents-remote/") ?? false;
    },
    { timeout: 8000 },
  );
  record("retry after backend recovers restores root row", true);
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length > 0 ? 1 : 0);
