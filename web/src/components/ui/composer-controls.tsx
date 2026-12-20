import { forwardRef, useContext, useEffect, useRef, useState } from "react";

import {
  EFFORT_LEVELS,
  type ClaudeContextUsage,
  type CodexAccountUsage,
  type CodexRateLimitWindow,
  type ContextUsageCategory,
  type EffortLevel,
} from "@agents-remote/shared";

import { ClaudeBridgeContext } from "../../routes/claude-adapter";
import { useT } from "../../i18n";
import type { TranslateFn, TranslationKey } from "../../i18n/types";
import {
  modelDisplayLabel,
  PERMISSION_MODE_LABELS,
  resolveCurrentModelAlias,
  resolveDisplayModelId,
} from "@/lib/model-labels";
import { PhosphorIcon, type PhosphorIconName } from "@/components/shell/phosphor-icon";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import { OptionMenu, type OptionMenuAccent } from "./option-menu";

/**
 * composer 控制行三选择器（权限/模型/推理深度；v1.4 03a 单源，自 ClaudeSessionDetailRoute
 * 迁入）。trigger = 双形态：窄端彩色图标 .iicn（紫盾/蓝星/橙脑，03a 语义色）/ 宽端文字
 * pill .ipill，由 CSS @media 1024 切换显隐（与 COMPOSER_DESKTOP_MIN_WIDTH_PX 同口径，
 * 零 JS）；菜单 = glisse 卡片原位上方长出（2026-12-14 起全站菜单单源，两端同形，不落
 * 底部 sheet）。选项数据与 switch 管道自原 selector 原样承接（ModelSelector/
 * PermissionModeSelector/EffortSelector 的 switching spinner 语义保留）。
 */

/** 双形态触发钮：.iicn（窄）/.ipill（宽）由 CSS 容器查询互斥显隐（composer 卡宽 ≥ 断点
 * 显 .ipill，< 断点显 .iicn——分屏压窄面板自动收起；COMPOSER_DESKTOP_MIN_WIDTH_PX 只管
 * Enter 键分族，与本切换无关），任一时刻仅一个可见，
 * button 本身做 inline-flex 正常盒（几何 = 唯一可见子）。**不能用 display:contents**——
 * 无盒元素 getBoundingClientRect() 为全零，Radix popper anchor 塌到 (0,0)，菜单被
 * collision 翻转推到视口顶（探针 anchored 断言实锤）。**forwardRef + {...rest} 透传是
 * Radix `asChild` 硬契约**（frontend-notes §5）：DropdownMenuTrigger 的 toggle/
 * aria-haspopup/aria-expanded 都经 Slot merge 进 rest——组件不透传则 trigger 永不挂
 * （探针 H4/anchored 断言会归零）。label 走 rest（children 展示用）。
 * 导出供 codex composer 复用（真机反馈 2026-10-28：codex 三选择器从裸文字 pill 收敛到
 * 同款双形态——claude 与 codex 同一 composer 设计语言，收敛到 03a 单源）。 */
export const SelectorTrigger = forwardRef<
  HTMLButtonElement,
  React.ComponentPropsWithoutRef<"button"> & {
    /** .iicn/.ipill 的语义色变体（perm/model/eff/usage）。 */
    accent: "perm" | "model" | "eff" | "usage";
    /** Phosphor 图标名（icon 形态必传；badge 形态省略——前部渲染环形仪表）。 */
    icon?: PhosphorIconName;
    /** 宽端 pill 前置图标（原型 04f：perm/eff 有图标、model 省图标——全名已长）。 */
    pillIcon?: PhosphorIconName;
    /** usage 形态：badge（环形仪表）渲染进 .iicn/.ipill 前部、children（百分比）进
     * .iicn 尾部——三 selector 的 icon 形态不受影响（badge 缺省走 PhosphorIcon）。 */
    badge?: React.ReactNode;
    /** 三档变色 class 后缀（lvl-ok/lvl-warn/lvl-danger；CSS 按档映射语义 token）。 */
    level?: "ok" | "warn" | "danger";
    /** 形态无关尾缀插槽：渲染在两形态 span 之外、button 直接子级（inline-flex 尾随，
     * 形态切换不吞）——codex 配置选择器的「下轮生效」warning 圆点等连接级 cue。 */
    trailing?: React.ReactNode;
  }
>(function SelectorTrigger({ accent, icon, pillIcon, badge, level, trailing, ...rest }, ref) {
  const lvl = level ? ` lvl-${level}` : "";
  return (
    <button
      ref={ref}
      className="inline-flex min-w-0 items-center gap-1 cursor-pointer disabled:cursor-default disabled:opacity-40"
      type="button"
      {...rest}
    >
      <span className={`iicn ${accent}${lvl}`}>
        {badge ?? (icon ? <PhosphorIcon name={icon} /> : null)}
        {badge ? <span className="u-pct">{rest.children as React.ReactNode}</span> : null}
      </span>
      <span className={`ipill ${accent}${lvl}`}>
        {badge ?? (pillIcon ? <PhosphorIcon name={pillIcon} /> : null)}
        <span className="min-w-0 truncate">{rest.children as React.ReactNode}</span>
        <span aria-hidden="true" className="text-micro opacity-75">
          ▾
        </span>
      </span>
      {trailing}
    </button>
  );
});

/**
 * 单个配置选择器（SelectorTrigger 双形态 + 原位 glisse 菜单）。codex / pi composer 共用
 * 单源（design review M2：第三次手抄前收敛）。选项为空由调用方决定是否渲染——本组件
 * 不做能力边界判断（空目录 = 调用方隐藏，不伪造）。pending = 配置已写、待下轮 turn
 * 生效（codex 语义：warning 圆点 + title，形态无关由 SelectorTrigger trailing/ title
 * 承载）；pi 的 set_model / set_thinking_level 即时生效，不传。
 */
export function ConfigSelector({
  label,
  accent,
  icon,
  pillIcon,
  currentLabel,
  activeValue,
  options,
  onSelect,
  pending,
}: {
  label: string;
  /** 03a 语义色（.iicn/.ipill 共用；pi 用 model/eff，codex 另有 perm）。 */
  accent: "model" | "eff" | "perm";
  icon?: PhosphorIconName;
  /** 宽端 pill 前置图标（原型 04f 口径：model 全名已长省图标——claude 同款）。 */
  pillIcon?: PhosphorIconName;
  currentLabel: string;
  /** 当前选中项的 value（菜单勾选按 value；空 = 无选中，如 pi 目录未命中当前值）。 */
  activeValue?: string;
  options: { value: string; label: string; description?: string }[];
  onSelect: (value: string) => void;
  /** 配置已写、等下一轮 turn 应用（下轮生效 cue）。 */
  pending?: boolean;
}) {
  const { t } = useT();
  const nextTurnHint = t("workbench.codexConfigNextTurn");
  // 菜单高亮色按语义分流（claude 同款三色：模型 cyan / 深度琥珀 / 权限紫）。
  const menuAccent: OptionMenuAccent =
    accent === "model" ? "user" : accent === "eff" ? "assistant" : "permission";
  return (
    <OptionMenu
      accent={menuAccent}
      align="start"
      trigger={
        <SelectorTrigger
          accent={accent}
          // pending 提示由 title + 圆点承载（design review L3：aria-label 恒为 label，
          // 不拼全角括号——en 环境产出混合全角括号）。
          aria-label={label}
          icon={icon}
          pillIcon={pillIcon}
          title={pending ? nextTurnHint : undefined}
          trailing={
            pending ? (
              <span
                className="size-1.5 shrink-0 rounded-full bg-warning"
                aria-hidden="true"
                data-pending="true"
              />
            ) : null
          }
        >
          {currentLabel || label}
        </SelectorTrigger>
      }
      items={options.map((o) => ({
        label: o.label,
        description: o.description,
        isActive: o.value === activeValue,
        onSelect: () => onSelect(o.value),
      }))}
    />
  );
}

/** 切换中的占位（对齐原 ModelSelector/PermissionModeSelector 的 spinner 行为）。 */
function SwitchingHint({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-micro font-medium text-assistant">
      <span className="h-2.5 w-2.5 animate-spin rounded-full border-2 border-assistant/40 border-t-assistant" />
      {label}
    </span>
  );
}

export function ModelSelector({
  opusplanActive,
  currentModel,
  currentResolved,
  availableModels,
  availableModelResolved,
  modelSwitchVersion,
  permissionMode,
}: {
  opusplanActive: boolean | undefined;
  currentModel?: string;
  currentResolved?: string;
  availableModels: string[];
  availableModelResolved?: Record<string, string>;
  modelSwitchVersion: number;
  permissionMode?: string;
}) {
  const { t } = useT();
  const bridge = useContext(ClaudeBridgeContext);
  const [switchingTo, setSwitchingTo] = useState<string | null>(null);
  const preSwitchResolvedRef = useRef<string | undefined>(undefined);

  // Clear the spinner when the server confirms the switch:
  //   a) currentResolved changes from its pre-switch baseline (system.init
  //      carries the resolved model name), OR
  //   b) modelSwitchVersion increments after a control_response confirms the
  //      set_model control_request succeeded (in-process switch, no restart).
  //   c) modelSwitchVersion also covers failure: the adapter increments it
  //      on error too, so the spinner clears and the model reverts.
  const preSwitchVersionRef = useRef(modelSwitchVersion);
  useEffect(() => {
    if (!switchingTo) {
      preSwitchResolvedRef.current = undefined;
      preSwitchVersionRef.current = modelSwitchVersion;
      return;
    }
    if (preSwitchResolvedRef.current === undefined) {
      // First render after the switch was requested — capture the baseline.
      preSwitchResolvedRef.current = currentResolved;
      preSwitchVersionRef.current = modelSwitchVersion;
      return;
    }
    const resolvedChanged = currentResolved !== preSwitchResolvedRef.current;
    const versionChanged = modelSwitchVersion !== preSwitchVersionRef.current;
    if (resolvedChanged || versionChanged) {
      setSwitchingTo(null);
      preSwitchResolvedRef.current = undefined;
    }
  }, [currentResolved, switchingTo, modelSwitchVersion]);

  if (availableModels.length === 0) return null;

  const current = currentModel ?? availableModels[0];
  const currentAlias = resolveCurrentModelAlias(current, availableModelResolved);
  // checkmark 停在用户选择的 alias（opusplan/sonnet/...），不随运行态移动。
  // trigger 标签显示「解析后的映射 model ID」（对齐 CLI 状态栏渲染 runtimeModel）：
  // opusplan + plan → opus 映射、opusplan + 非 plan → sonnet 映射、普通 tier → 自身映射。
  // 解析不到（无 resolved 映射 / 老数据）才 fallback 到 alias 友好名。
  const displayModelId = resolveDisplayModelId(
    currentAlias,
    permissionMode,
    availableModelResolved,
    opusplanActive,
  );
  const label = displayModelId ?? (currentAlias ? modelDisplayLabel(currentAlias) : "");

  if (switchingTo) {
    return (
      <SwitchingHint
        label={t("claude.switchingModel", { model: modelDisplayLabel(switchingTo) })}
      />
    );
  }

  return (
    <OptionMenu
      accent="user"
      align="start"
      trigger={
        <SelectorTrigger accent="model" aria-label={t("claude.composer.modelLabel")} icon="sparkle">
          {label}
        </SelectorTrigger>
      }
      items={availableModels.map((modelId) => ({
        label: modelDisplayLabel(modelId),
        // opusplan 无 resolved（普通/Plan 模式分别由 CLI 经 env 自选），不展示具体 ID；
        // tier alias 配对展示对应具体 ID（含 [1m]）。具体 ID（兼容老数据）无 description。
        description: availableModelResolved?.[modelId],
        isActive: modelId === currentAlias,
        onSelect: () => {
          if (bridge) {
            setSwitchingTo(modelId);
            bridge.switchModel(modelId);
          }
        },
      }))}
    />
  );
}

/** 上下文规模 → 紧凑显示串（纯函数，单测直测）。<1k 原值；<100k 一位小数 k；
 * <1M 整数 k；≥1M 一位小数 M。 */
export function formatContextTokens(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  if (tokens < 100_000) return `${(tokens / 1000).toFixed(1)}k`;
  if (tokens < 1_000_000) return `${Math.round(tokens / 1000)}k`;
  return `${(tokens / 1_000_000).toFixed(1)}M`;
}

// 三档阈值（spec 4.1-3 拍板：≤70 正常 / >70 警告 / >85 危险；命名常量禁魔数）。
export const USAGE_WARN_PCT = 70;
export const USAGE_DANGER_PCT = 85;

// 分类图例映射（CLI get_context_usage categories 的稳定 name → 色点 class + i18n key）。
// 色全部走语义 token（v2-primitives.css .u-cat-* 定义 --u-dot）；CLI 终端 color 名不采。
// 未知名中性兜底（u-cat-sysprompt）。
const CONTEXT_USAGE_CATEGORY_STYLES: Record<string, { dotClass: string; i18nKey: TranslationKey }> =
  {
    "System prompt": {
      dotClass: "u-cat-sysprompt",
      i18nKey: "claude.composer.contextUsageCatSystemPrompt",
    },
    "System tools": {
      dotClass: "u-cat-systools",
      i18nKey: "claude.composer.contextUsageCatSystemTools",
    },
    "Custom agents": {
      dotClass: "u-cat-agents",
      i18nKey: "claude.composer.contextUsageCatCustomAgents",
    },
    "Memory files": {
      dotClass: "u-cat-memory",
      i18nKey: "claude.composer.contextUsageCatMemoryFiles",
    },
    Skills: { dotClass: "u-cat-skills", i18nKey: "claude.composer.contextUsageCatSkills" },
    Messages: { dotClass: "u-cat-messages", i18nKey: "claude.composer.contextUsageCatMessages" },
    "Autocompact buffer": {
      dotClass: "u-cat-buffer",
      i18nKey: "claude.composer.contextUsageCatAutocompact",
    },
    "Free space": {
      dotClass: "u-cat-free",
      i18nKey: "claude.composer.contextUsageCatFreeSpace",
    },
  };

// kind 优先于 name（buffer/free 形态固定），已知名查表，未知名中性兜底。
const categoryDotClass = (cat: ContextUsageCategory): string => {
  if (cat.kind === "buffer") return "u-cat-buffer";
  if (cat.kind === "free") return "u-cat-free";
  return CONTEXT_USAGE_CATEGORY_STYLES[cat.name]?.dotClass ?? "u-cat-sysprompt";
};

const categoryLabel = (cat: ContextUsageCategory, t: TranslateFn): string => {
  const key = CONTEXT_USAGE_CATEGORY_STYLES[cat.name]?.i18nKey;
  return key ? t(key) : cat.name;
};

/** 占用百分比 → 档位（纯函数，单测直测）。档位驱动三档变色（CSS 语义 token 映射）
 * 与浮层进度条 fill 色。 */
export function contextUsageLevel(pct: number): "ok" | "warn" | "danger" {
  if (pct > USAGE_DANGER_PCT) return "danger";
  if (pct > USAGE_WARN_PCT) return "warn";
  return "ok";
}

/** 环形仪表（spec 4.1-3）：弧 = 占用弧长（12 点起顺时针，stroke-dasharray），track =
 * 全环软色；`stroke=currentColor` 继承档位色。环心刻意不放数字/图标——SVG 需随窄端
 * 14px / 浮层 28px 双尺寸缩放，环心文字缩到不可读，百分比固定环外旁注（ZCode 同构）。 */
export function ContextUsageRing({ pct }: { pct: number }) {
  const radius = 8.25;
  const circumference = 2 * Math.PI * radius;
  const filled = Math.min(pct, 100);
  return (
    <svg aria-hidden="true" className="u-ring" viewBox="0 0 22 22">
      <circle className="u-ring-track" cx="11" cy="11" r={radius} />
      {/* filled=0 不渲染弧：round linecap 对零长 dash 仍画出一个档色残点。 */}
      {filled > 0 ? (
        <circle
          className="u-ring-arc"
          cx="11"
          cy="11"
          r={radius}
          strokeDasharray={`${(filled / 100) * circumference} ${circumference}`}
          transform="rotate(-90 11 11)"
        />
      ) : null}
    </svg>
  );
}

/** 额度窗口名按 windowDurationMins 派生（窗口长度随 plan 变，不写死「5 小时/周」）。 */
function windowLabelKey(windowDurationMins: number): { key: TranslationKey; count: number } {
  if (windowDurationMins % 1440 === 0 && windowDurationMins >= 1440) {
    return { key: "claude.composer.accountWindowDays", count: windowDurationMins / 1440 };
  }
  if (windowDurationMins % 60 === 0) {
    return { key: "claude.composer.accountWindowHours", count: windowDurationMins / 60 };
  }
  return { key: "claude.composer.accountWindowMinutes", count: windowDurationMins };
}

/** resetsAt → 本地时间文案：日窗口以上带日期（周窗口只给时刻判断不出是哪天）；固定
 *  24h 制（toLocaleTimeString 默认跟随浏览器 locale，与全站 i18n 不一致）；畸形串 → ""。 */
function formatResetTime(iso: string, windowDurationMins: number): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return windowDurationMins <= 1440
    ? `${hh}:${mm}`
    : `${d.getMonth() + 1}-${d.getDate()} ${hh}:${mm}`;
}

/** 单个额度窗口行（窗口名 + 用量 + 重置时刻）；primary/secondary 同构不重复 JSX。 */
function AccountWindowRow({ limit }: { limit: CodexRateLimitWindow }) {
  const { t } = useT();
  const name = windowLabelKey(limit.windowDurationMins);
  const resets = limit.resetsAt ? formatResetTime(limit.resetsAt, limit.windowDurationMins) : "";
  return (
    <div className="u-row">
      <span>{t(name.key, { count: name.count })}</span>
      <span className="u-row-val">
        {Math.round(limit.usedPercent)}%
        {resets ? ` · ${t("claude.composer.accountResets", { time: resets })}` : ""}
      </span>
    </div>
  );
}

/** 上下文占用指示（统一会话标量管道第一个标量的显示端）。环形仪表 trigger + 族A
 * 锚定浮层（进度条 + 已用/窗口上限 + 明细区 + 账号额度段 + 压缩动作行）。明细区
 * **替换式**：有 categories（get_context_usage 权威分类）显示分段堆叠条 + 分类图例；
 * 无（JSONL seed 刚恢复/stdout 折算帧）回退 usage 四行。**无 usage 但带 account /
 * onCompact 时仍渲染环**——codex 首轮前没有 tokenUsage，额度与压缩入口不该因此被藏。
 * **布局交调用方**：本组件不带 ml-auto——.send2 也是 margin-left:auto，两个
 * auto margin 会均分剩余空间把本组件推到正中；「右组」由调用方把本组件与 Stop/Send
 * 同包一个 ml-auto 容器实现（容器内无剩余空间，.send2 的 auto 归零）。 */
export function ContextUsageIndicator({
  contextUsage,
  account,
  onCompact,
  compactDisabled,
  extraRows,
}: {
  contextUsage?: ClaudeContextUsage;
  /** 账号额度段（批 E parity）：缺省 = 不渲染（apiKey/网关登录下服务端采集不到 → 恒隐藏）。 */
  account?: CodexAccountUsage;
  /** 压缩动作行（批 E parity）：缺省 = 不渲染（其余调用点零改动）。claude 发 `/compact`、
   *  codex 发 compact 帧。 */
  onCompact?: () => void;
  compactDisabled?: boolean;
  /** 额外明细行（pi 的轮次/工具调用/费用等非 token 统计）；缺省 = 不渲染。 */
  extraRows?: Array<[string, string]>;
}) {
  const { t } = useT();
  const usage = contextUsage && contextUsage.contextWindow > 0 ? contextUsage : null;
  if (!usage && !account && !onCompact) return null;
  const pct = usage ? (usage.contextTokens / usage.contextWindow) * 100 : 0;
  const level = contextUsageLevel(pct);
  const pctLabel = usage ? `${Math.round(pct)}%` : "";
  const rows: Array<[string, number]> = usage
    ? [
        [t("claude.composer.contextUsageInput"), usage.inputTokens],
        [t("claude.composer.contextUsageCacheRead"), usage.cacheReadTokens],
        [t("claude.composer.contextUsageCacheWrite"), usage.cacheCreationTokens],
        [t("claude.composer.contextUsageOutput"), usage.outputTokens],
      ]
    : [];
  return (
    <>
      <Popover>
        <PopoverTrigger asChild>
          <SelectorTrigger
            accent="usage"
            aria-label={[t("claude.composer.contextUsageLabel"), pctLabel].join(" ").trim()}
            // 未知 ≠ 0%：分母/占用未回读时不画空环（读成「用了 0%」是假信息）。
            badge={usage ? <ContextUsageRing pct={pct} /> : undefined}
            level={level}
          >
            {pctLabel}
          </SelectorTrigger>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className={`u-pop u-lvl-${level}`}
          // 关闭不回焦 trigger（frontend-notes §33）：Radix 默认程序化回焦 × WebKit 对
          // tap 后脚本 focus 仍判 :focus-visible → iOS PWA 关浮层后 pill 出系统蓝环；
          // 移动端无键盘焦点诉求，结构性免疫引擎分歧。
          onCloseAutoFocus={(e) => e.preventDefault()}
          side="top"
        >
          {usage ? (
            <>
              <div className="flex items-center gap-2">
                <ContextUsageRing pct={pct} />
                <span className="text-sm font-semibold tabular-nums text-ink-1">{pctLabel}</span>
                <span className="ml-auto text-caption tabular-nums text-ink-2">
                  {formatContextTokens(usage.contextTokens)} /{" "}
                  {formatContextTokens(usage.contextWindow)}
                </span>
              </div>
              {usage.categories?.length ? (
                <>
                  {/* 分段堆叠条：used+buffer 各占 tokens/window 宽，free 段不渲染（track 即
                      free）；宽度取窗口而非 totalTokens——分段总览覆盖整个窗口刻度。 */}
                  <div className="u-bar">
                    {usage.categories
                      .filter((c) => c.kind !== "free" && c.tokens > 0)
                      .map((c) => (
                        <span
                          className={`u-bar-seg ${categoryDotClass(c)}`}
                          key={c.name}
                          style={{ width: `${(c.tokens / usage.contextWindow) * 100}%` }}
                        />
                      ))}
                  </div>
                  <div className="u-rows">
                    {usage.categories.map((c) => (
                      <div className="u-row u-row-cat" key={c.name}>
                        <span className="u-row-name">
                          <span aria-hidden="true" className={`u-dot ${categoryDotClass(c)}`} />
                          {categoryLabel(c, t)}
                        </span>
                        <span className="u-row-val">{formatContextTokens(c.tokens)}</span>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <>
                  <div className="u-bar">
                    <div className="u-bar-fill" style={{ width: `${Math.min(pct, 100)}%` }} />
                  </div>
                  <div className="u-rows">
                    {rows.map(([label, value]) => (
                      <div className="u-row" key={label}>
                        <span>{label}</span>
                        <span className="u-row-val">{formatContextTokens(value)}</span>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </>
          ) : null}
          {extraRows?.length ? (
            // 会话级统计（pi 的轮次/工具调用/费用）与 token 构成是两个数据集：分区展示，
            // 且不依赖 usage 是否存在（否则无窗口时整段静默消失，design review P2-4）。
            <div className={usage ? "mt-1 border-t border-sep-strong pt-2" : ""}>
              <div className="u-rows">
                {extraRows.map(([label, value]) => (
                  <div className="u-row" key={label}>
                    <span>{label}</span>
                    <span className="u-row-val">{value}</span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          {account ? (
            // 分区靠强分隔线（中性发丝线在双主题下对比 1.1:1，读不出分区）。
            <div className={`border-t border-sep-strong pt-2 ${usage ? "mt-1" : ""}`}>
              <div className="u-rows">
                {account.planType ? (
                  <div className="u-row">
                    <span>{t("claude.composer.accountPlan")}</span>
                    <span className="u-row-val">{account.planType}</span>
                  </div>
                ) : null}
                {account.primary ? <AccountWindowRow limit={account.primary} /> : null}
                {account.secondary ? <AccountWindowRow limit={account.secondary} /> : null}
                {account.lifetimeTokens != null ? (
                  <div className="u-row">
                    <span>{t("claude.composer.accountLifetime")}</span>
                    <span className="u-row-val">{formatContextTokens(account.lifetimeTokens)}</span>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}
          {onCompact ? (
            <button
              className="btn ghost mt-2 w-full disabled:cursor-default disabled:opacity-50"
              disabled={compactDisabled}
              onClick={onCompact}
              type="button"
            >
              {t("claude.compact.action")}
            </button>
          ) : null}
        </PopoverContent>
      </Popover>
    </>
  );
}

export function PermissionModeSelector({
  currentMode,
  availableModes,
}: {
  currentMode?: string;
  availableModes: string[];
}) {
  const { t } = useT();
  const bridge = useContext(ClaudeBridgeContext);
  const [switchingTo, setSwitchingTo] = useState<string | null>(null);

  const modes =
    availableModes.length > 0
      ? availableModes
      : ["default", "acceptEdits", "bypassPermissions", "plan", "auto", "dontAsk"];

  const pending = currentMode === undefined;
  const mode = currentMode ?? "__pending__";
  const label = pending ? "..." : (PERMISSION_MODE_LABELS[mode] ?? mode);

  // Clear switching animation when mode changes
  useEffect(() => {
    if (switchingTo && switchingTo === currentMode) setSwitchingTo(null);
  }, [currentMode, switchingTo]);

  if (switchingTo) {
    return <SwitchingHint label={PERMISSION_MODE_LABELS[switchingTo] ?? switchingTo} />;
  }

  return (
    <OptionMenu
      accent="permission"
      align="start"
      trigger={
        <SelectorTrigger
          accent="perm"
          aria-label={t("claude.composer.permLabel")}
          disabled={pending}
          icon="shield-check"
          pillIcon="shield-check"
        >
          {label}
        </SelectorTrigger>
      }
      items={modes.map((pmId) => ({
        label: PERMISSION_MODE_LABELS[pmId] ?? pmId,
        isActive: pmId === mode,
        onSelect: () => {
          if (bridge) {
            setSwitchingTo(pmId);
            bridge.switchPermissionMode(pmId);
          }
        },
      }))}
    />
  );
}

// Per-session runtime effort switch. Unlike model/permission (in-process), the
// CLI has no runtime effort switch on a direct-pull host, so changing effort
// relaunches the CLI (--resume + new CLAUDE_CODE_EFFORT_LEVEL) and reconnects
// the stream. The parent owns the side-effect orchestration (switch + detail
// invalidation + running-turn confirm); this component is purely presentational.
// Level values (low/medium/high/xhigh/max) are shown verbatim — they are CLI
// identifiers passed through as CLAUDE_CODE_EFFORT_LEVEL, not localized.
export function EffortSelector({
  currentEffort,
  onSelectEffort,
}: {
  currentEffort?: EffortLevel;
  onSelectEffort: (effort: EffortLevel) => void;
}) {
  const { t } = useT();
  // Default "high" matches DEFAULT_CLAUDE_RUNTIME.effort (Opus 4.8 built-in);
  // shown while the session detail is still loading.
  const current: EffortLevel = currentEffort ?? "high";
  return (
    <OptionMenu
      accent="assistant"
      align="start"
      trigger={
        <SelectorTrigger
          accent="eff"
          aria-label={t("claude.composer.effortLabel")}
          icon="brain"
          pillIcon="brain"
        >
          {current}
        </SelectorTrigger>
      }
      items={EFFORT_LEVELS.map((effort) => ({
        label: effort,
        isActive: effort === current,
        onSelect: () => onSelectEffort(effort),
      }))}
    />
  );
}
