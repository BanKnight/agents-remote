// 边距一致性 + 光学对齐审查探针（apple-design 审查批，2026-12-02）。
//
// 覆盖单测验不到的真实浏览器 DOM 几何（禁截图，getBoundingClientRect 硬数据）：
//   Part 1  L1 四页（项目/文件/插件/设置）内容边距一致性：内容左缘 = 16px（tokens.space.screenEdge
//           HTML 档 16-20px 的实现档）、右缘对称；跨页切换边距零跳变。
//   Part 2  项目页光学对齐：段标题文字与折叠 chevron 铅垂居中；chevron 在命中圆内居中；
//           项目行 30×30 徽标与行名铅垂居中；行尾 badge 右缘贴卡内衬；活动行状态点与行名居中。
//   Part 3  搜索框跨页统一（.app-search 左缘 = 16px，mt-2.5 = 10px 三页一致）。
//
// 只读探针：不创建/删除任何数据（导航与展开均为纯客户端 state）。
// 密码自读（config.yaml → api environ），不进 agent 上下文、不打印值。
// 用法：bun scripts/probe-optical-alignment.mjs
import { chromium } from "@playwright/test";
import { readAppPassword } from "./lib/deploy-config.mjs";

const ORIGIN = process.env.AR_WEB_ORIGIN ?? "http://127.0.0.1:43012";

let passCount = 0;
let failCount = 0;
function ok(cond, msg) {
  if (cond) {
    passCount++;
    console.log(`  ✓ ${msg}`);
  } else {
    failCount++;
    console.error(`  ✗ ${msg}`);
  }
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN" });
const page = await ctx.newPage();
await page.goto(`${ORIGIN}/`);
await page.waitForSelector('input[type="password"]', { timeout: 15000 });
await page.getByLabel("访问密码").fill(await readAppPassword());
await page.getByRole("button", { name: "登录" }).click();
await page.waitForSelector("nav[aria-label]", { timeout: 15000 });

// 展开 L1 两个折叠段（默认完全折叠），等终态（headless 帧调度延迟，不写死 sleep）。
async function expandProjectsHome() {
  await page.goto(`${ORIGIN}/projects`);
  await page.waitForSelector("h1", { timeout: 15000 });
  for (const name of ["查看全部活动", "查看全部项目"]) {
    const btn = page.getByRole("button", { name, exact: true });
    if ((await btn.count()) > 0) {
      await btn.click();
      await page
        .waitForFunction(
          (label) => {
            const t = document.querySelector(
              `[aria-label="${label}"], button[aria-expanded="true"]`,
            );
            return t !== null;
          },
          name === "查看全部活动" ? "收起活动" : "收起项目",
        )
        .catch(() => {});
    }
  }
  // 等折叠套展开到 > 40px（两段各一）。
  await page
    .waitForFunction(
      () => {
        const wraps = document.querySelectorAll("[data-collapsible-rows]");
        return [...wraps].filter((w) => w.getBoundingClientRect().height > 40).length >= 1;
      },
      { timeout: 5000 },
    )
    .catch(() => {});
}
await expandProjectsHome();

console.log("Part 1: L1 页内容边距一致性（16px 实现档，屏边 token 16-20px）");
const inset = await page.evaluate(() => {
  const vw = document.documentElement.clientWidth;
  // 已知内容块：搜索框 / 段标题容器 / 卡片（取视口内在场的）。
  const sels = [".app-search"];
  const boxes = [];
  for (const sel of sels) {
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect();
      if (r.width > 40 && r.height > 4) boxes.push(r);
    }
  }
  // 段标题行 / 卡片（mx-4 实体内容块，排除结构包装层）。
  for (const el of document.querySelectorAll("main div")) {
    const cs = getComputedStyle(el);
    if (cs.marginLeft === "16px" && cs.marginRight === "16px") {
      const r = el.getBoundingClientRect();
      if (r.width > 100 && r.height > 8 && r.top >= 0 && r.bottom <= innerHeight + 40) {
        boxes.push(r);
      }
    }
  }
  const lefts = boxes.map((r) => Math.round(r.left));
  const rights = boxes.map((r) => Math.round(vw - r.right));
  return { vw, lefts, rights };
});
ok(
  inset.lefts.length >= 2 && inset.lefts.every((l) => l === 16),
  `项目页内容块左缘一致 = 16px（got ${JSON.stringify(inset.lefts)}）`,
);
ok(
  inset.rights.every((r) => r === 16),
  `项目页内容块右缘对称 = 16px（got ${JSON.stringify(inset.rights)}）`,
);

const h1Left = await page.evaluate(() => {
  const h1 = [...document.querySelectorAll("h1")].find((x) => x.textContent.trim() === "项目");
  if (!h1) return null;
  const inner = document.createRange();
  inner.selectNodeContents(h1);
  return inner.getBoundingClientRect().left;
});
ok(
  h1Left !== null && Math.abs(h1Left - 16) <= 1,
  `大标题文字左缘 = 16px 与内容同边距（got ${h1Left}）`,
);

console.log("Part 2: 项目页光学对齐");
const optical = await page.evaluate(() => {
  const out = {};
  // 段标题行：文字 vs 折叠 chevron 铅垂居中。
  const header = [...document.querySelectorAll("main div")].find((d) =>
    [...d.children].some(
      (c) =>
        c.tagName === "SPAN" &&
        c.textContent.trim() === "项目" &&
        c.className.includes("text-footnote"),
    ),
  );
  if (header) {
    const label = [...header.children].find((c) => c.tagName === "SPAN");
    const toggle = header.querySelector("[data-list-collapse]");
    if (label && toggle) {
      const lr = label.getBoundingClientRect();
      const tr = toggle.getBoundingClientRect();
      out.headerDeltaY = Math.abs(lr.top + lr.height / 2 - (tr.top + tr.height / 2));
    }
  }
  // chevron 在命中圆内居中。
  const toggle = document.querySelector("[data-list-collapse]");
  if (toggle) {
    const svg = toggle.querySelector("svg");
    const br = toggle.getBoundingClientRect();
    const ir = svg.getBoundingClientRect();
    out.chevronDx = Math.abs(br.left + br.width / 2 - (ir.left + ir.width / 2));
    out.chevronDy = Math.abs(br.top + br.height / 2 - (ir.top + ir.height / 2));
  }
  // 项目行：30×30 徽标与行内容块铅垂居中（两行内容块整体居中，非与首行名对齐）；
  // badge 右缘贴卡内衬。
  const card = [...document.querySelectorAll("main .rounded-xl")].find((c) =>
    [...c.querySelectorAll("button")].some((b) => {
      const first = b.firstElementChild;
      return first && first.getBoundingClientRect().width === 30;
    }),
  );
  if (card) {
    const row = [...card.querySelectorAll("button")].find((b) => {
      const first = b.firstElementChild;
      return first && first.getBoundingClientRect().width === 30;
    });
    const icon = row.firstElementChild.getBoundingClientRect();
    const block = row.querySelector(".min-w-0.flex-1");
    if (block) {
      const nr = block.getBoundingClientRect();
      out.rowDeltaY = Math.abs(icon.top + icon.height / 2 - (nr.top + nr.height / 2));
    }
    const badge = [...row.querySelectorAll("span")].at(-1);
    if (badge) {
      const cr = card.getBoundingClientRect();
      const bgr = badge.getBoundingClientRect();
      const cs = getComputedStyle(card);
      const innerRight = cr.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight);
      out.badgeGap = innerRight - bgr.right;
    }
  }
  return out;
});
ok(
  optical.headerDeltaY !== undefined && optical.headerDeltaY <= 1,
  `段标题与折叠 chevron 铅垂居中 Δy≤1（got ${optical.headerDeltaY}）`,
);
ok(
  optical.chevronDx !== undefined && optical.chevronDx <= 0.5 && optical.chevronDy <= 0.5,
  `chevron 在命中圆内居中 Δ≤0.5（got dx=${optical.chevronDx} dy=${optical.chevronDy}）`,
);
ok(
  optical.rowDeltaY !== undefined && optical.rowDeltaY <= 1.5,
  `项目行 30×30 徽标与行内容块铅垂居中 Δy≤1.5（got ${optical.rowDeltaY}）`,
);
ok(
  optical.badgeGap !== undefined && Math.abs(optical.badgeGap) <= 1.5,
  `行尾 badge 右缘贴卡内衬 Δ≤1.5（got ${optical.badgeGap}）`,
);

console.log(
  "Part 3: 搜索框跨页统一（左缘 16px / mt 10px；文件/插件页 = CollapsibleSearchRow 同构行）",
);
async function searchBoxMetrics(path) {
  await page.goto(`${ORIGIN}${path}`);
  await page.waitForSelector("h1", { timeout: 15000 });
  return page.evaluate(() => {
    // 项目页 = .app-search；文件/插件页 = mx-4 mt-2.5 的搜索行（CollapsibleSearchRow 同构）。
    const box = document.querySelector(".app-search") ?? document.querySelector("main .mt-2\\.5");
    if (!box) return null;
    const r = box.getBoundingClientRect();
    const cs = getComputedStyle(box);
    return { left: Math.round(r.left), mt: cs.marginTop };
  });
}
const pjSearch = await searchBoxMetrics("/projects");
ok(pjSearch?.left === 16, `项目页搜索框左缘 16（got ${pjSearch?.left}）`);
for (const [path, label] of [
  ["/files", "文件"],
  ["/plugins", "插件"],
]) {
  const m = await searchBoxMetrics(path);
  ok(
    m !== null && m.left === 16 && m.mt === pjSearch?.mt,
    `${label}页搜索框左缘/上距与项目页一致（left=${m?.left} mt=${m?.mt} vs ${pjSearch?.mt}）`,
  );
}

console.log("Part 4: 其余 L1 页内容边距（文件/插件/设置；margin 或 padding 承担皆可）");
async function contentInset(path) {
  await page.goto(`${ORIGIN}${path}`);
  await page.waitForSelector("h1", { timeout: 15000 });
  return page.evaluate(() => {
    // 不区分 margin/padding 承担方式：可见实体内容块（宽>200）左缘=16 且右缘对称即通过。
    for (const el of document.querySelectorAll("main *")) {
      const r = el.getBoundingClientRect();
      if (
        r.width > 200 &&
        r.height > 8 &&
        r.top >= 0 &&
        r.bottom <= innerHeight + 40 &&
        Math.round(r.left) === 16 &&
        Math.round(document.documentElement.clientWidth - r.right) === 16
      ) {
        return { left: 16, right: 16 };
      }
    }
    return null;
  });
}
const filesCard = await contentInset("/files");
ok(
  filesCard !== null && filesCard.left === 16 && filesCard.right === 16,
  `文件页内容左/右缘 16px（got ${JSON.stringify(filesCard)}）`,
);
const pluginCard = await contentInset("/plugins");
ok(
  pluginCard !== null && pluginCard.left === 16 && pluginCard.right === 16,
  `插件页内容左/右缘 16px（got ${JSON.stringify(pluginCard)}）`,
);
const settingsCard = await contentInset("/settings");
ok(
  settingsCard !== null && settingsCard.left === 16 && settingsCard.right === 16,
  `设置页内容左/右缘 16px（got ${JSON.stringify(settingsCard)}）`,
);

await browser.close();
console.log(`\n结果: ${passCount} pass / ${failCount} fail`);
process.exit(failCount > 0 ? 1 : 0);
