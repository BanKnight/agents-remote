import { type ReactNode, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AUTO_RETRY_DEFAULT,
  EFFORT_LEVELS,
  PI_PROVIDER_APIS,
  type AcpCredentialsMasked,
  type AcpRuntimeConfigMasked,
  type CodexCredentialsMasked,
  type AgentProvider,
  type AgentProviderInfo,
  type ClaudeModelMapping,
  type ClaudeModelTier,
  type ClaudePresetMasked,
  type CreateClaudePresetRequest,
  type CreatePiPresetRequest,
  type EffortLevel,
  type GetSettingsResponse,
  type ListProviderModelsResponse,
  type PiPackageInfo,
  type PiPresetMasked,
  type PiProviderApi,
  type PiProviderAuthType,
  type UpdateAcpRuntimeRequest,
  type UpdateCodexRuntimeRequest,
  type UpdateClaudePresetRequest,
  type UpdatePiPresetRequest,
  type UpdatePiRuntimeRequest,
  type PushNotificationKind,
} from "@agents-remote/shared";

import { useT } from "../../i18n";
import {
  settingsBareInputClasses,
  settingsGhostButtonClasses,
  settingsHintClasses,
  settingsPrimaryBlockButtonClasses,
  settingsPrimaryButtonClasses,
  settingsTextButtonClasses,
} from "./settings-form-classes";
import type { TranslationKey } from "../../i18n/types";
import { clearAuthOk } from "../../lib/auth-storage";
import { readBuildStamp } from "../../lib/build-info";
import { isDiagEnabled, setDiagEnabled } from "../../lib/diag-log";
import { isStandaloneDisplay } from "../../lib/display-mode";
import {
  canUsePush,
  disablePush,
  enablePush,
  getPushSubscription,
  pushPermission,
} from "../../lib/push";
import { pushDiag } from "../../lib/push-diag";
import { useTheme } from "../../theme";
import {
  RowCheck,
  SectionTitle,
  toggleSwitchKnobClasses,
  toggleSwitchTrackClasses,
} from "./shell-primitives";
import { IconTile, type AppIconColor } from "./icons/icon-tile";
import type { ShellIconName } from "./icons";
import { RowChevron } from "../files/file-tree-rows";
import { useConfirm } from "./confirm-dialog";
import {
  useSettingsNav,
  useSettingsScrollOnDepth,
  type SettingsNav,
  type SettingsSection,
} from "./settings-nav";
import {
  createClaudePreset,
  createPiPreset,
  deleteClaudePreset,
  deletePiPreset,
  fetchAgentProviders,
  getSettings,
  installPiPackage,
  listPiPackages,
  listPiProviders,
  logout,
  listPresetModels,
  removePiPackage,
  testPresetModels,
  updateAcpRuntime,
  updateCodexRuntime,
  updateClaudePreset,
  updateClaudeRuntime,
  updateNotificationSettings,
  updatePiPreset,
  updatePiRuntime,
} from "../../api/client";

const TIERS: readonly ClaudeModelTier[] = ["default", "opus", "sonnet", "haiku"];

// 新建预设的模型映射默认值：全 tier 别名透传（与 v1 默认 runtime.modelMapping 一致），
// 用户可在 PresetEditorPage 内逐 tier 改成具体 ID。定义在此避免 magic literal。
const DEFAULT_PRESET_MAPPING: ClaudeModelMapping = {
  default: "sonnet",
  opus: "opus",
  sonnet: "sonnet",
  haiku: "haiku",
};

// settings.runtimes.claude 的完整视图（含 presets）——比 shared 的 ClaudeRuntimeConfig 多
// presets[]（presets 与 runtime 三旋钮同属 runtimes.claude 对象）。加载态占位让结构即时渲染。
type ClaudeRuntimeSettings = {
  presets: ClaudePresetMasked[];
  activePresetId: string;
  enable1mContext: boolean;
  effort: EffortLevel;
};

const EMPTY_CLAUDE: ClaudeRuntimeSettings = {
  presets: [],
  activePresetId: "",
  enable1mContext: false,
  effort: "high",
};

/** presets 列表加载骨架行数（对齐真实 PresetRow 高度，2 行传达列表结构即可）。 */
const PRESET_SKELETON_ROW_COUNT = 2;

const TIER_LABEL: Record<ClaudeModelTier, TranslationKey> = {
  default: "settings.tier.default",
  opus: "settings.tier.opus",
  sonnet: "settings.tier.sonnet",
  haiku: "settings.tier.haiku",
};

// 导航栈单源（决策 49）：section 标识 / 标题 / 推入栈在 settings-nav.tsx；此处 re-export
// 保持存量消费点（SettingsRoute / 单测）导入路径不变。
export { sectionTitle } from "./settings-nav";
export type { SettingsNav, SettingsSection, SettingsSubPage } from "./settings-nav";

/**
 * 设置内容（桌面 `SettingsMainPage` / 移动 `SettingsRoute` 共享，决策 44 + 48 + 49）。
 * 三层结构（Apple 设置范式）：root = 2 个入口胶囊（Claude 运行时 / 通用）；detail = 该项
 * 具体配置；再深 = 推入页栈（预设编辑器 / 取值选择 / 模型列表，`nav.stack`）。
 * `nav` 由外壳 `useSettingsNav()` 持有并传入，header 标题 / 返回钮据同一 state 渲染。
 * 不含外壳——由调用方包：移动端 `SettingsRoute` = main + MobileNavBar + 本组件 +
 * MobilePrimaryNav；桌面端 `SettingsMainPage` = main 整页（mhead + 560px col）+ 本组件。
 *
 * 分区体与栈内页**全部保持挂载**（非栈顶 `hidden`）：返回后分区局部 state（未保存的
 * effort / 激活预设编辑）不丢——Apple 原生导航同样保留上一屏 view controller。
 */
export function SettingsContent({ nav }: { nav: SettingsNav }) {
  const { t } = useT();
  const activeSection = nav.section;
  const onNavigate = nav.go;

  const settingsQuery = useQuery({ queryKey: ["settings"], queryFn: getSettings });

  const settings = settingsQuery.data?.settings;
  const loading = settingsQuery.isLoading;

  // 固定结构即时渲染（VSCode/macOS prefs 风格）：加载中也出框架，加载完填真实值。
  // 失败才替换为错误文案。
  if (!loading && !settings) {
    return (
      <p className="text-footnote text-error">
        {settingsQuery.error?.message ?? t("api.settingsFetchFailed")}
      </p>
    );
  }

  const claude = settings?.runtimes.claude ?? EMPTY_CLAUDE;

  let body: ReactNode;
  switch (activeSection) {
    case "claude":
      body = (
        <ClaudeRuntimeContent
          // key 只随 runtime 级三旋钮变（不含 presets）：preset CRUD 改 presets 不触发
          // remount，用户在激活选择/effort 的未保存编辑得以保留；runtime Save 成功或激活预设
          // 被级联清空时才 remount 重置 state。
          key={`${claude.activePresetId}|${claude.enable1mContext}|${claude.effort}`}
          claude={claude}
          loading={loading}
          nav={nav}
        />
      );
      break;
    case "pi":
      body = (
        <PiRuntimeContent
          // key 只随 activePresetId 变（preset CRUD 不触发 remount）：用户在激活选择的未保存
          // 编辑得以保留；激活预设被级联清空时才 remount 重置 state。
          key={`${settings?.runtimes.pi?.activePresetId ?? ""}`}
          pi={settings?.runtimes.pi}
          loading={loading}
          nav={nav}
        />
      );
      break;
    case "acp":
      body = <AcpRuntimeSection acp={settings?.runtimes.acp} loading={loading} />;
      break;
    case "codex":
      body = (
        <CodexRuntimeSection
          // key 随加载完成态/保存结果变（remount 回填 baseUrl 初值；hasApiKey/baseUrl 未变
          // 则不 remount，不清用户输入）——AcpRuntimeSection key 同款口径。
          key={`${Boolean(settings?.runtimes.codex?.hasApiKey)}|${settings?.runtimes.codex?.baseUrl ?? ""}`}
          credentials={settings?.runtimes.codex}
          loading={loading}
        />
      );
      break;
    case "appearance":
      body = <AppearanceSection />;
      break;
    case "language":
      body = <LanguageSection />;
      break;
    case "diagnostics":
      body = <DiagnosticsSection />;
      break;
    case "notifications":
      body = <NotificationsSection />;
      break;
    default:
      body = <SettingsRootView loading={loading} settings={settings} onNavigate={onNavigate} />;
  }

  // 分区体常驻 + 栈内页按序挂载，非栈顶 hidden（见组件 JSDoc）。
  const hasPages = nav.stack.length > 0;
  return (
    <>
      <div hidden={hasPages}>{body}</div>
      {nav.stack.map((page, i) => (
        <div hidden={i !== nav.stack.length - 1} key={page.key}>
          {page.node}
        </div>
      ))}
    </>
  );
}

/**
 * 第一层总入口（决策 48）：sect + sgroup 分组（v2 设置分组语言单源），整行点击进 detail。
 * title-only + 右 chevron（Apple 设置一级项范式）。
 */
function SettingsRootView({
  loading,
  settings,
  onNavigate,
}: {
  /** settings query 首载中：值行显 shimmer 不显伪值（伪零/伪「无」家族，批 2 收敛）。 */
  loading: boolean;
  settings: GetSettingsResponse["settings"] | undefined;
  onNavigate: (section: SettingsSection) => void;
}) {
  const { t, pref: langPref } = useT();
  const { theme } = useTheme();
  const [standalone] = useState(() => isStandaloneDisplay());
  // 诊断开关态（入口行值位）：RootView 在切 detail 回 root 时重挂，useState 初值
  // 即最新（DiagnosticsSection 内切换后返回自然刷新）。
  const [diagOn] = useState(isDiagEnabled);
  // 构建标识（<meta name="app-build">，构建期注入）：底部版本行的唯一数据源。
  const [buildStamp] = useState(readBuildStamp);
  // push 订阅态（入口行值位；NotificationsSection 里变更后 invalidate/refetch 这里不动，
  // 简单 local refetch：focus 时读 getPushSubscription——subscription 是 SW 持久态，读它即可。
  const [pushOn, setPushOn] = useState(false);
  useEffect(() => {
    if (!standalone) return;
    void getPushSubscription().then((s) => setPushOn(Boolean(s)));
  }, [standalone]);
  const { confirm, holder: confirmHolder } = useConfirm();
  const logoutMutation = useLogout();

  /** 行首图标方块 = 共享 IconTile（design_spec §7.10，规格单源）；本页是设置页 = page 档。 */
  const rowIcon = (color: AppIconColor, name: ShellIconName) => (
    <IconTile color={color} icon={name} />
  );
  /** provider 预设行放品牌件（Apple 对第三方 app 同样放其 app 图标）：白底方块 + 品牌原色。 */
  const providerTile = (provider: AgentProvider) => <IconTile provider={provider} />;

  /** 值行：整行点击进 detail（无 detail 的行不传 onClick，渲染为静态行）。
   *  可点行的值内缀 `.ar` ›（07 原型：通用/RUNTIME 行有 chevron、自动重试/PWA 静态行无）。 */
  const row = (
    label: ReactNode,
    value: ReactNode,
    onClick?: () => void,
    valueClass?: string,
    icon?: ReactNode,
  ) => {
    const content = (
      <>
        {icon}
        {label}
        {value === null ? null : (
          <span className={`v${valueClass ? ` ${valueClass}` : ""}`}>{value}</span>
        )}
        {/* chevron 列贴行右缘（iOS grouped list：各行箭头 x 对齐），不进 .v——
            值列截断 overflow:hidden 会裁掉 baseline 下沉的 svg，且跟值走位置不一。 */}
        {value !== null && onClick ? (
          <span className="ar">
            <RowChevron />
          </span>
        ) : null}
      </>
    );
    return onClick ? (
      <button className="setrow cursor-pointer" onClick={onClick} type="button">
        {content}
      </button>
    ) : (
      <div className="setrow">{content}</div>
    );
  };

  // 伪值收敛（批 2）：loading 期 claude/pi 激活预设、firecrawl、ACP 配置数四行值位渲染
  // shimmer 条，不渲染「无 / 未设置 / 未配置」伪值；数据到后同槽换真实值。
  const pendingValue = (
    <span aria-hidden="true" className="skeleton-shimmer inline-block h-3.5 w-12 rounded" />
  );
  const claudeActive = settings?.runtimes.claude.activePresetId
    ? (settings.runtimes.claude.presets.find(
        (p) => p.id === settings.runtimes.claude.activePresetId,
      )?.label ?? t("settings.activePresetNone"))
    : t("settings.activePresetNone");
  const piActive = settings?.runtimes.pi.activePresetId
    ? (settings.runtimes.pi.presets.find((p) => p.id === settings.runtimes.pi.activePresetId)
        ?.label ?? t("settings.piActivePresetNone"))
    : t("settings.piActivePresetNone");
  const hasFirecrawl = Boolean(settings?.runtimes.pi.firecrawlApiKeyMasked);
  // ACP 已配置 provider 数（有据：acp 掩码配置里 hasApiKey 的项）。
  const acpConfiguredCount = Object.values(settings?.runtimes.acp ?? {}).filter(
    (c) => c?.hasApiKey,
  ).length;
  // Codex 凭据卡入口值（masked 配置的 hasApiKey，firecrawl 行同款口径）。
  const codexConfigured = Boolean(settings?.runtimes.codex?.hasApiKey);

  const themeLabel =
    theme === "system" ? t("theme.system") : theme === "light" ? t("theme.light") : t("theme.dark");
  const langLabel =
    langPref === "system"
      ? t("theme.system")
      : langPref === "zh"
        ? t("settings.langZh")
        : t("settings.langEn");

  const handleLogout = () => {
    void confirm({
      title: t("settings.logout"),
      message: t("settings.logoutConfirm"),
      confirmLabel: t("settings.logout"),
      cancelLabel: t("cancel"),
      tone: "danger",
    }).then((ok) => {
      if (ok) logoutMutation.mutate();
    });
  };

  return (
    <div className="flex flex-col">
      {/* 通用（07 第一组）：外观 / 语言 / 诊断日志 —— 值行 + › 进各自专属 detail */}
      <SectionTitle>{t("settings.section.general")}</SectionTitle>
      <div className="sgroup">
        {row(
          t("theme.label"),
          <>{themeLabel}</>,
          () => onNavigate("appearance"),
          undefined,
          rowIcon("blue", "palette"),
        )}
        {row(
          t("settings.lang"),
          <>{langLabel}</>,
          () => onNavigate("language"),
          undefined,
          rowIcon("blue", "translate"),
        )}
        {row(
          t("settings.diag.log"),
          <>{diagOn ? t("settings.diag.valueOn") : t("settings.diag.valueOff")}</>,
          () => onNavigate("diagnostics"),
          diagOn ? "ok" : undefined,
          rowIcon("gray", "bug"),
        )}
      </div>

      {/* RUNTIME 预设（07 第二组）：新建实例时可选；全局默认，会话 ℹ 可覆盖 */}
      <SectionTitle>{t("settings.runtimePresets")}</SectionTitle>
      <div className="sgroup">
        {row(
          t("settings.claudePreset"),
          loading ? pendingValue : <>{claudeActive}</>,
          () => onNavigate("claude"),
          undefined,
          providerTile("claude"),
        )}
        {row(
          t("settings.piProvider"),
          loading ? pendingValue : <>{piActive}</>,
          () => onNavigate("pi"),
          undefined,
          providerTile("omp"),
        )}
        {row(
          t("settings.firecrawlKey"),
          loading ? pendingValue : hasFirecrawl ? t("settings.keySet") : t("settings.keyUnset"),
          () => onNavigate("pi"),
          loading ? undefined : hasFirecrawl ? "ok" : undefined,
          rowIcon("yellow", "key"),
        )}
        {/* ACP 段入口（07 原型只画 3 行，但 ACP 是真实 runtime——无入口则配置能力被割裂，
            且与 §6.8 自述「四行含 ACP」一致）。值 = 已配置 provider 数（有据：acp 掩码配置）。 */}
        {row(
          t("settings.section.acp"),
          loading ? (
            pendingValue
          ) : (
            <>
              {acpConfiguredCount > 0
                ? t("settings.acpConfiguredCount", { n: acpConfiguredCount })
                : t("settings.acpNotConfigured")}
            </>
          ),
          () => onNavigate("acp"),
          loading ? undefined : acpConfiguredCount > 0 ? "ok" : undefined,
          rowIcon("blue", "plugs"),
        )}
        {/* Codex 段入口（app-server 直连凭据卡）。值 = keySet/keyUnset（凭据语义单值）。 */}
        {row(
          t("settings.section.codex"),
          loading ? pendingValue : codexConfigured ? t("settings.keySet") : t("settings.keyUnset"),
          () => onNavigate("codex"),
          loading ? undefined : codexConfigured ? "ok" : undefined,
          providerTile("codex"),
        )}
      </div>

      {/* 自动重试默认（07 第三组）：真实默认值静态展示（会话 ℹ 可覆盖） */}
      <SectionTitle>{t("settings.autoRetryDefaults")}</SectionTitle>
      <div className="sgroup">
        {row(
          t("settings.retryMaxLabel"),
          <>{t("settings.retryMaxValue", { n: AUTO_RETRY_DEFAULT.maxPerWindow })}</>,
          undefined,
          undefined,
          rowIcon("orange", "arrow-clockwise"),
        )}
        {row(
          t("settings.retryDelay"),
          <>
            {t("settings.retryDelayValue", {
              s: Math.round(AUTO_RETRY_DEFAULT.delayMs / 1000),
              m: Math.round(AUTO_RETRY_DEFAULT.windowMs / 60_000),
            })}
          </>,
          undefined,
          undefined,
          rowIcon("orange", "timer"),
        )}
        {row(
          t("settings.retryMessage"),
          <>{`「${t("session.autoRetry.defaultMessage")}」`}</>,
          undefined,
          "mono",
          rowIcon("orange", "chat-text"),
        )}
      </div>

      {/* 服务器（07 第四组）：地址 + PWA 安装态；连接状态/版本无数据源不画（§6.8） */}
      <SectionTitle>{t("settings.section.server")}</SectionTitle>
      <div className="sgroup">
        {row(
          <span className="font-mono">{window.location.host}</span>,
          null,
          undefined,
          undefined,
          rowIcon("gray", "hard-drives"),
        )}
        {row(
          t("settings.pwa"),
          <>{standalone ? t("settings.pwaInstalled") : t("settings.pwaBrowser")}</>,
          undefined,
          standalone ? "ok" : undefined,
          rowIcon("gray", "device-mobile"),
        )}
        {/* 通知入口（PWA 通知批）：值 = push 订阅态；非 standalone 显「需添加到主屏幕」 */}
        {row(
          t("settings.section.notifications"),
          <>
            {standalone
              ? pushOn
                ? t("settings.notifications.enabled")
                : t("settings.notifications.off")
              : t("settings.notifications.needsPwa")}
          </>,
          standalone ? () => onNavigate("notifications") : undefined,
          undefined,
          rowIcon("red", "bell"),
        )}
      </div>

      <button className="logout" onClick={handleLogout} type="button">
        {t("settings.logout")}
      </button>
      {logoutMutation.error ? (
        <p className="mx-4 mt-3 text-center text-caption text-error">{t("api.logoutFailed")}</p>
      ) : null}
      {/* 构建标识（Apple 设置 root 版本行形态）：主屏 PWA 旧 SW precache 伺候旧页面的排查锚点。 */}
      {buildStamp ? (
        <p className="mt-6 mb-2 text-center text-caption text-ink-3">
          {t("settings.buildStamp", { tag: buildStamp })}
        </p>
      ) : null}
      {confirmHolder}
    </div>
  );
}

/**
 * 设置值勾选列表 detail 单源（2026-12-04 真机反馈②，取代满宽 `.segc` 三段分段）：
 * Apple Settings「外观 / App 语言」原生形态 = 勾选行列表（lists-and-tables：选项表
 * 选中行加 ✓），.sgroup 卡内 role=radio 行 + 选中行 ✓（accent 色）+ kfoot 脚注。
 * AppearanceSection / LanguageSection 消费——状态源不同（themeAtom / i18n 偏好），
 * 结构单源防漂移。
 *
 * 与 SettingsChoicePage（决策 49）的差异：那类是编辑器字段取值页（选中即提交并
 * 返回，isActive = push 快照）；本形态用于**即时生效设置**——选择后留在当前页、
 * 勾选随 state 实时移动（当场可见主题/语言切换效果）。
 */
function ChoiceListDetail<T extends string>({
  ariaLabel,
  options,
  selected,
  onSelect,
  hint,
}: {
  ariaLabel: string;
  options: readonly { value: T; label: string }[];
  selected: T;
  onSelect: (value: T) => void;
  hint: string;
}) {
  return (
    <div className="flex flex-col">
      <div aria-label={ariaLabel} className="sgroup" role="radiogroup">
        {options.map((opt) => (
          <button
            aria-checked={selected === opt.value}
            className="setrow h-auto cursor-pointer py-2.5"
            key={opt.value}
            onClick={() => onSelect(opt.value)}
            role="radio"
            type="button"
          >
            <span className="min-w-0 flex-1">
              <span className="block">{opt.label}</span>
            </span>
            {selected === opt.value ? (
              <span className="ar text-primary">
                <RowCheck />
              </span>
            ) : null}
          </button>
        ))}
      </div>
      <p className="kfoot mx-4">{hint}</p>
    </div>
  );
}

/**
 * 外观 detail（07 原型「外观」行专属 UI）：三态勾选列表（跟随系统/明亮/暗黑，
 * `themeAtom` 持久化）。root 值行点入、只承载外观一项（值行 → 专属 detail 规则）。
 */
function AppearanceSection() {
  const { t } = useT();
  const { theme, setTheme } = useTheme();
  return (
    <ChoiceListDetail
      ariaLabel={t("theme.label")}
      hint={t("theme.hint")}
      onSelect={setTheme}
      options={[
        { value: "system", label: t("theme.system") },
        { value: "light", label: t("theme.light") },
        { value: "dark", label: t("theme.dark") },
      ]}
      selected={theme}
    />
  );
}

/**
 * 语言 detail（07 原型「语言」行专属 UI）：三态勾选列表（跟随系统/中文/English，
 * 偏好写 i18n localStorage）。与外观同构：「全局默认、覆盖系统偏好」三态选择。
 */
function LanguageSection() {
  const { t, pref: langPref, setLang } = useT();
  return (
    <ChoiceListDetail
      ariaLabel={t("settings.lang")}
      hint={t("settings.langHint")}
      onSelect={setLang}
      options={[
        { value: "system", label: t("theme.system") },
        { value: "zh", label: t("settings.langZh") },
        { value: "en", label: t("settings.langEn") },
      ]}
      selected={langPref}
    />
  );
}

/**
 * 诊断日志 detail（通用诊断基建批）：开关行 + 行为说明 kfoot。root 值行
 *（已开启/已关闭）点入；切换即时生效（写 diag-log 开关 + 广播，横幅随事件显隐）。
 */
function DiagnosticsSection() {
  const { t } = useT();
  const [diagOn, setDiagOn] = useState(isDiagEnabled());
  return (
    <div className="flex flex-col">
      <div className="sgroup">
        <button
          aria-checked={diagOn}
          className="setrow h-auto cursor-pointer gap-3 py-2.5"
          onClick={() => {
            const next = !diagOn;
            setDiagEnabled(next);
            setDiagOn(next);
          }}
          role="switch"
          type="button"
        >
          <span className="min-w-0 flex-1">
            <span className="block">{t("settings.diag.log")}</span>
            <span className={settingsHintClasses}>{t("settings.diag.hint")}</span>
          </span>
          <span
            aria-hidden="true"
            className={`ml-auto shrink-0 ${toggleSwitchTrackClasses(diagOn)}`}
          >
            <span className={toggleSwitchKnobClasses(diagOn)} />
          </span>
        </button>
      </div>
      <p className="kfoot mx-4">{t("settings.diag.sectionHint")}</p>
    </div>
  );
}

const KIND_LABEL: Record<PushNotificationKind, TranslationKey> = {
  blocked: "settings.notifications.kindBlocked",
  done: "settings.notifications.kindDone",
  error: "settings.notifications.kindError",
};

const KIND_HINT: Record<PushNotificationKind, TranslationKey> = {
  blocked: "settings.notifications.kindBlockedHint",
  done: "settings.notifications.kindDoneHint",
  error: "settings.notifications.kindErrorHint",
};

/**
 * 通知 detail（PWA 通知批）：推送开关（手势内 enable/disable，权限 denied 显系统设置指引）
 * + 三类事件 toggle（偏好存服务端，PUT /api/settings/notifications）。
 * 非支持环境（非 standalone / 无 PushManager）整组降级：推送行显「需添加到主屏幕」。
 */
function NotificationsSection() {
  const { t } = useT();
  const queryClient = useQueryClient();
  const settingsQuery = useQuery({ queryKey: ["settings"], queryFn: getSettings });
  const [subscribed, setSubscribed] = useState<boolean | null>(null);
  const [denied, setDenied] = useState(false);
  // 失败时存完整文案（前缀文案 + 底层 error.message）——真机排障靠它读出断在哪一步。
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    setDenied(pushPermission() === "denied");
    void getPushSubscription().then((s) => {
      pushDiag(
        `settings probe: subscription=${s ? "alive" : "gone"} permission=${pushPermission()}`,
      );
      setSubscribed(Boolean(s));
    });
  }, []);

  const settingsMutation = useMutation({
    mutationFn: updateNotificationSettings,
    // 成败都失效：等待往返后以服务端值刷新（弱网下 toggle 短暂滞后属实况，非乐观 UI）。
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ["settings"] }),
  });

  const pushMutation = useMutation({
    mutationFn: async (enable: boolean) => {
      if (enable) {
        await enablePush();
      } else {
        await disablePush();
      }
    },
    onSuccess: () => {
      setActionError(null);
      void getPushSubscription().then((s) => setSubscribed(Boolean(s)));
      setDenied(pushPermission() === "denied");
    },
    onError: (error, enable) => {
      const message = error instanceof Error ? error.message : String(error);
      const prefix = t(enable ? "api.pushSubscribeFailed" : "api.pushUnsubscribeFailed");
      setActionError(`${prefix}：${message}`);
      setDenied(pushPermission() === "denied");
    },
  });

  const supported = canUsePush();
  // subscribed=null = 探测中（不渲染开关误导）；denied 时推送行仍可点（点了无意义，
  // hint 指引系统设置）。
  const pushBusy = pushMutation.isPending;
  const kindToggleDisabled = subscribed !== true || settingsMutation.isPending;

  const kindRow = (kind: PushNotificationKind) => {
    const on = settingsQuery.data?.settings.notifications?.[kind] ?? true;
    return (
      <button
        aria-checked={on}
        className="setrow h-auto cursor-pointer gap-3 py-2.5 disabled:cursor-default disabled:opacity-60"
        disabled={kindToggleDisabled}
        onClick={() => settingsMutation.mutate({ [kind]: !on })}
        role="switch"
        type="button"
      >
        <span className="min-w-0 flex-1">
          <span className="block">{t(KIND_LABEL[kind])}</span>
          <span className={settingsHintClasses}>{t(KIND_HINT[kind])}</span>
          {kindToggleDisabled ? (
            <span className={settingsHintClasses}>
              {t("settings.notifications.kindDisabledHint")}
            </span>
          ) : null}
        </span>
        <span aria-hidden="true" className={`ml-auto shrink-0 ${toggleSwitchTrackClasses(on)}`}>
          <span className={toggleSwitchKnobClasses(on)} />
        </span>
      </button>
    );
  };

  return (
    <div className="flex flex-col">
      <SectionTitle>{t("settings.section.notifications")}</SectionTitle>
      <div className="sgroup">
        <button
          aria-checked={subscribed === true}
          className="setrow h-auto cursor-pointer gap-3 py-2.5 disabled:cursor-default disabled:opacity-60"
          disabled={!supported || pushBusy}
          onClick={() => pushMutation.mutate(subscribed !== true)}
          role="switch"
          type="button"
        >
          <span className="min-w-0 flex-1">
            <span className="block">{t("settings.notifications.status")}</span>
            <span className={settingsHintClasses}>{t("settings.notifications.statusHint")}</span>
            {!supported ? (
              <span className={settingsHintClasses}>{t("settings.notifications.needsPwa")}</span>
            ) : null}
            {denied ? (
              <span className={settingsHintClasses}>{t("settings.notifications.deniedHint")}</span>
            ) : null}
            {actionError ? (
              <span className="mt-0.5 block text-caption text-error">{actionError}</span>
            ) : null}
          </span>
          <span
            aria-hidden="true"
            className={`ml-auto shrink-0 ${toggleSwitchTrackClasses(subscribed === true)}`}
          >
            <span className={toggleSwitchKnobClasses(subscribed === true)} />
          </span>
        </button>
      </div>

      <div className="sect">{t("settings.notifications.kindsTitle")}</div>
      <div className="sgroup">
        {kindRow("blocked")}
        {kindRow("done")}
        {kindRow("error")}
      </div>
    </div>
  );
}

/** PWA standalone（已安装）检测——见 `lib/display-mode.ts`（AuthGate 共用同实现）。 */

/**
 * 退出登录（07 pin ④）：调 POST /api/auth/logout 清 HttpOnly cookie + 本地免登标记，
 * 随后失效 auth query（AuthGate 立即回登录帧）。服务端数据与会话不受影响。
 * onSettled（成败都失效）：成功 → 回登录帧；失败 → 与服务端真实状态对齐
 *（cookie 未清则如实留在应用），错误经调用方行内提示可见（security review P2）。
 */
function useLogout() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: logout,
    onSuccess: () => {
      clearAuthOk();
    },
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: ["auth", "me"] });
    },
  });
}

/**
 * 桌面设置 main 整页（07m 原型，v2 M9 批次 d）：并入 mainPage 体系取代 SettingsDialog——
 * side 恒定 sidewin（footnav 设置项 .on 激活由 Sidebar 判定），main = mhead 标题 +
 * 560px 居中限宽列（07m 原型 `.col{width:560px;margin:0 auto}`——设置页与文件/插件页
 * 布局本应不同：居中窄列是设置页的特殊排版。2026-10-11「边距统筹」批曾删 mx-auto
 * 对齐另两 mainPage 左对齐内容线，2026-10-12 真机反馈否决恢复）。
 * 三层结构契约同移动
 * SettingsRoute（决策 48 + 49：导航栈由 `useSettingsNav` 单源持有，切走 unmount 自然回
 * root）；detail / 推入页 mhead 加返回箭头、无关闭钮（离开 = footnav 导航别处）。
 */
export function SettingsMainPage() {
  const { t } = useT();
  const nav = useSettingsNav();
  const isRoot = nav.section === "root" && nav.depth === 0;
  const scrollRef = useRef<HTMLDivElement>(null);
  useSettingsScrollOnDepth(scrollRef, nav.depth, nav.section);
  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* header 钉高 44px：与 MainPageShell 同串同修（三 mainPage 标题位置跨页恒定）。 */}
      <header className="flex h-11 shrink-0 items-center gap-2 px-5">
        {nav.canBack ? (
          <button
            type="button"
            aria-label={t("settings.back")}
            onClick={nav.back}
            className="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-ink-2 transition hover:bg-ink-1/5 hover:text-ink-1 active:bg-ink-1/10"
          >
            <svg className="h-4 w-4" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                d="M10 3L5 8l5 5"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        ) : null}
        <h1 className="min-w-0 flex-1 truncate text-large-title-compact font-bold text-ink-1">
          {nav.title}
        </h1>
      </header>
      {/* 560px 居中限宽列（07m `.col{width:560px;margin:0 auto}`；2026-10-12 真机反馈①恢复
          mx-auto——边距统筹 2026-10-11 去居中的决策被否决，设置页居中列与文件/插件页全宽
          贴左的差异是原型本意）。px-1 4px + .sect/.sgroup 自带 16px margin = 20px 内容线。
          顶部节奏按态分施（同移动 SettingsRoute isRoot 分支，design review P2）：root 态
          首组 .sect margin-top 14px → -mt-0.5 补偿为 header 底 + 12px；detail 态 pt-3
          直接给 12px（detail 首组有无 .sect 两种形态都成立——无 .sgroup margin-top 0，
          曾被 -mt-0.5 拉进 header 下裁掉顶边框；带 .sect 的叠 14px 与移动端同节奏）。 */}
      <div className="min-h-0 flex-1 overflow-y-auto" ref={scrollRef}>
        <div className={`mx-auto w-full max-w-[560px] px-1 pb-6 ${isRoot ? "-mt-0.5" : "pt-3"}`}>
          <SettingsContent nav={nav} />
        </div>
      </div>
    </div>
  );
}

// ── Claude runtime detail：激活预设 + effort/1m + 预设列表 ────────────────

/**
 * Claude 运行时段（决策 4：UI 合并进运行时）。顶部 = 激活预设选择 + effort/1M（runtime 级，
 * Save 持久化 activePresetId/enable1mContext/effort）；下方 = 预设列表 CRUD（PresetListSection，
 * 每个预设自带 baseUrl/key/modelMapping，CRUD 即时持久化）。key 只随 runtime 三旋钮变
 * （见 SettingsContent），preset CRUD 不触发 remount。
 */
function ClaudeRuntimeContent({
  claude,
  loading = false,
  nav,
}: {
  claude: ClaudeRuntimeSettings;
  loading?: boolean;
  nav: SettingsNav;
}) {
  const { t } = useT();
  const queryClient = useQueryClient();

  const [activePresetId, setActivePresetId] = useState(claude.activePresetId);
  const [enable1m, setEnable1m] = useState(claude.enable1mContext);
  const [effort, setEffort] = useState<EffortLevel>(claude.effort);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const dirty =
    !loading &&
    (activePresetId !== claude.activePresetId ||
      effort !== claude.effort ||
      enable1m !== claude.enable1mContext);

  const handleSave = async () => {
    if (loading) return;
    setError(null);
    setSaving(true);
    try {
      await updateClaudeRuntime({
        activePresetId,
        enable1mContext: enable1m,
        effort,
      });
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
      setJustSaved(true);
      window.setTimeout(() => setJustSaved(false), 2000);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const selectedLabel = activePresetId
    ? (claude.presets.find((p) => p.id === activePresetId)?.label ?? activePresetId)
    : t("settings.activePresetNone");

  return (
    <div className="flex flex-col">
      {/* 运行时三旋钮单组（v2 二级换代：一级同构分组语言；原型未覆盖二级，按 Apple
          Settings 语言补位）：值行（点行推入选择页，决策 49）+ 开关行 + 值行 + 保存行，
          行间 sep-row 由 `.setrow + .setrow` 自动接管。 */}
      <div className="sgroup">
        <button
          className="setrow h-auto cursor-pointer py-3 disabled:cursor-default disabled:opacity-60"
          disabled={loading}
          onClick={() =>
            nav.push({
              key: "claude-active-preset",
              title: t("settings.activePreset"),
              node: (
                <SettingsChoicePage
                  items={[
                    {
                      key: "",
                      label: t("settings.activePresetNone"),
                      isActive: activePresetId === "",
                      onSelect: () => setActivePresetId(""),
                    },
                    ...claude.presets.map((p) => ({
                      key: p.id,
                      label: p.label,
                      isActive: p.id === activePresetId,
                      onSelect: () => setActivePresetId(p.id),
                    })),
                  ]}
                  onClose={nav.pop}
                />
              ),
            })
          }
          type="button"
        >
          <span className="min-w-0 flex-1">
            <span className="block">{t("settings.activePreset")}</span>
            <span className={settingsHintClasses}>{t("settings.activePresetHint")}</span>
          </span>
          <span className="v">{selectedLabel}</span>
          <span className="ar">
            <RowChevron />
          </span>
        </button>

        <button
          aria-checked={enable1m}
          className="setrow h-auto cursor-pointer gap-3 py-3 disabled:cursor-default disabled:opacity-60"
          disabled={loading}
          onClick={() => !loading && setEnable1m(!enable1m)}
          role="switch"
          type="button"
        >
          <span className="min-w-0 flex-1">
            <span className="block">{t("settings.enable1m")}</span>
            <span className={settingsHintClasses}>{t("settings.enable1mHint")}</span>
          </span>
          <span
            aria-hidden="true"
            className={`ml-auto shrink-0 ${toggleSwitchTrackClasses(enable1m)}`}
          >
            <span className={toggleSwitchKnobClasses(enable1m)} />
          </span>
        </button>

        <button
          className="setrow h-auto cursor-pointer py-3 disabled:cursor-default disabled:opacity-60"
          disabled={loading}
          onClick={() =>
            nav.push({
              key: "claude-effort",
              title: t("settings.effort"),
              node: (
                <SettingsChoicePage
                  items={EFFORT_LEVELS.map((level) => ({
                    key: level,
                    label: level,
                    isActive: level === effort,
                    onSelect: () => setEffort(level),
                  }))}
                  onClose={nav.pop}
                />
              ),
            })
          }
          type="button"
        >
          <span className="min-w-0 flex-1">
            <span className="block">{t("settings.effort")}</span>
            <span className={settingsHintClasses}>{t("settings.effortHint")}</span>
          </span>
          <span className="v">{effort}</span>
          <span className="ar">
            <RowChevron />
          </span>
        </button>

        {/* 保存行（组末行）：左脏态/已保存状态 + 右主色实心钮（显式保存语义不变）。 */}
        <div className="setrow">
          <span
            className={`text-footnote ${justSaved ? "font-medium text-success-text" : "text-ink-2"}`}
          >
            {justSaved ? `✓ ${t("settings.saved")}` : dirty ? t("settings.unsavedChanges") : ""}
          </span>
          <button
            className={`ml-auto ${settingsPrimaryButtonClasses}`}
            disabled={loading || !dirty || saving}
            onClick={handleSave}
            type="button"
          >
            {saving ? t("settings.saving") : t("settings.save")}
          </button>
        </div>
      </div>

      {error && <p className="mx-4 mt-2 text-footnote text-error">{error}</p>}

      <PresetListSection nav={nav} presets={claude.presets} loading={loading} />
    </div>
  );
}

// ── pi runtime detail：激活预设 + 预设列表（v5 presets 体系） ──────────

/**
 * pi 运行时段（v5 presets 体系）：chat 全局会话运行时。顶部 = 激活预设选择（None = 停用，
 * Save 持久化 activePresetId）；下方 = 预设列表 CRUD（PiPresetListSection，每个预设自带
 * provider/model/apiKey/baseUrl/api，CRUD 即时持久化）。key 只随 activePresetId 变
 * （见 SettingsContent），preset CRUD 不触发 remount。
 */
/**
 * ACP 运行时段（per-provider 凭据切片）：provider 列表来自 GET /api/agent-providers
 * （profile 注册表投影——新 ACP CLI 注册后此列表自动跟随，UI 零改动），每个
 * transport=acp 的 provider 渲染一张凭据卡（AcpRuntimeContent，独立保存）。枚举失败
 * 显示错误文本（凭据表单不可盲写 provider）。
 */
function AcpRuntimeSection({
  acp,
  loading = false,
}: {
  acp: AcpRuntimeConfigMasked | undefined;
  loading?: boolean;
}) {
  const { t } = useT();
  const providersQuery = useQuery({
    queryKey: ["agent-providers"],
    queryFn: fetchAgentProviders,
  });
  if (providersQuery.isError) {
    return (
      <p className="text-footnote text-error">
        {providersQuery.error instanceof Error
          ? providersQuery.error.message
          : t("api.agentProvidersFailed")}
      </p>
    );
  }
  const acpProviders = providersQuery.data?.providers.filter((p) => p.transport === "acp") ?? [];
  return (
    <div className="flex flex-col">
      {acpProviders.map((info) => (
        <AcpRuntimeContent
          // key 随加载完成态变（loading → loaded remount 回填 baseUrl 初值）；保存成功后
          // masked 值刷新也走同 key（hasApiKey/baseUrl 未变则不 remount，不清用户输入）。
          key={`${info.provider}|${Boolean(acp?.[info.provider]?.hasApiKey)}|${acp?.[info.provider]?.baseUrl ?? ""}`}
          info={info}
          credentials={acp?.[info.provider]}
          loading={loading}
        />
      ))}
    </div>
  );
}

/**
 * ACP 单 provider 凭据卡：apiKey + baseUrl 保存（无 preset 列表——command/模型切换预设
 * 留 Phase 2）。apiKey 语义同 claude/pi preset PUT：留空 = 不改（masked 占位提示现有
 * key）；baseUrl 明文回填，清空保存 = 删除（回退官方端点）。保存走 updateAcpRuntime
 * （带 provider），成功 invalidate settings 刷 masked 值。hint 按 profile 投影增强：
 * 注入 env 变量名（技术标识不翻译）。凭据 provider 平权：切片未配置 = 走 agent 自身
 * 凭证链，不借用其它 runtime 的配置。
 */
function AcpRuntimeContent({
  info,
  credentials,
  loading = false,
}: {
  info: AgentProviderInfo;
  credentials: AcpCredentialsMasked | undefined;
  loading?: boolean;
}) {
  const { t } = useT();
  const queryClient = useQueryClient();

  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(credentials?.baseUrl ?? "");
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasApiKey = Boolean(credentials?.hasApiKey);
  const baseUrlDirty = baseUrl.trim() !== (credentials?.baseUrl ?? "");
  const dirty = !loading && (apiKey.trim() !== "" || baseUrlDirty);

  const handleSave = async () => {
    if (loading) return;
    setError(null);
    setSaving(true);
    try {
      const input: UpdateAcpRuntimeRequest = { provider: info.provider };
      // apiKey：非空 = 覆盖；空 = 不改（编辑态留空保留原 key）。
      if (apiKey.trim()) input.apiKey = apiKey.trim();
      // baseUrl：显式传值（含空串 = 删除）；未改 = 不传。
      if (baseUrlDirty) input.baseUrl = baseUrl.trim();
      await updateAcpRuntime(input);
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
      setApiKey("");
      setJustSaved(true);
      window.setTimeout(() => setJustSaved(false), 2000);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  // env 注入名（CLI 固有，来自 profile 投影；无 credentials 声明的 provider 不显示）。
  const envNames = [info.credentialsEnv?.apiKeyEnv, info.credentialsEnv?.baseUrlEnv]
    .filter((v) => typeof v === "string" && v.length > 0)
    .join(" / ");

  return (
    <div>
      <div className="sect">{info.label}</div>
      <div className="sgroup">
        {/* apiKey 输入行：卡内裸输入（白卡即输入面，2026-12-04 编辑器同语言）。 */}
        <CardField hint={t("settings.apiKeyHint")} label={t("settings.apiKey")}>
          <input
            aria-label={t("settings.apiKey")}
            autoComplete="off"
            className={settingsBareInputClasses}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={hasApiKey ? credentials?.apiKeyMasked : t("settings.acpApiKeyBlank")}
            type="text"
            value={apiKey}
          />
        </CardField>

        {/* baseUrl 输入行 */}
        <CardField hint={t("settings.acpBaseUrlHint")} label={t("settings.baseUrl")}>
          <input
            aria-label={t("settings.baseUrl")}
            autoComplete="off"
            className={settingsBareInputClasses}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://api.anthropic.com"
            type="text"
            value={baseUrl}
          />
        </CardField>

        {/* 保存行（组末行）：显式保存语义不变。 */}
        <div className="setrow">
          <span
            className={`text-footnote ${justSaved ? "font-medium text-success-text" : "text-ink-2"}`}
          >
            {justSaved ? `✓ ${t("settings.saved")}` : dirty ? t("settings.unsavedChanges") : ""}
          </span>
          <button
            className={`ml-auto ${settingsPrimaryButtonClasses}`}
            disabled={loading || !dirty || saving}
            onClick={handleSave}
            type="button"
          >
            {saving ? t("settings.saving") : t("settings.save")}
          </button>
        </div>
      </div>

      <p className="kfoot mx-4">{t("settings.acpHint")}</p>
      {envNames ? (
        <p className="kfoot mx-4">
          {t("settings.acpEnvHint")} <span className="font-mono">{envNames}</span>
        </p>
      ) : null}
      {error && <p className="mx-4 mt-2 text-footnote text-error">{error}</p>}
    </div>
  );
}

/**
 * Codex 凭据卡（app-server 直连）：apiKey + baseUrl 保存（单卡，无 provider 维度）。三态
 * 语义同 ACP 卡：apiKey 留空 = 不改（masked 占位提示现有 key）；baseUrl 明文回填，清空
 * 保存 = 删除（回退 codex 自身凭证链）。保存走 updateCodexRuntime，成功 invalidate
 * settings 刷 masked 值。凭据未配置 = 走 codex 自身凭证链（auth.json / ChatGPT 登录）；
 * 改动对新建会话生效（每次 spawn 前读）。
 */
function CodexRuntimeSection({
  credentials,
  loading = false,
}: {
  credentials: CodexCredentialsMasked | undefined;
  loading?: boolean;
}) {
  const { t } = useT();
  const queryClient = useQueryClient();

  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(credentials?.baseUrl ?? "");
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasApiKey = Boolean(credentials?.hasApiKey);
  const baseUrlDirty = baseUrl.trim() !== (credentials?.baseUrl ?? "");
  const dirty = !loading && (apiKey.trim() !== "" || baseUrlDirty);

  const handleSave = async () => {
    if (loading) return;
    setError(null);
    setSaving(true);
    try {
      const input: UpdateCodexRuntimeRequest = {};
      // apiKey：非空 = 覆盖；空 = 不改（编辑态留空保留原 key）。
      if (apiKey.trim()) input.apiKey = apiKey.trim();
      // baseUrl：显式传值（含空串 = 删除）；未改 = 不传。
      if (baseUrlDirty) input.baseUrl = baseUrl.trim();
      await updateCodexRuntime(input);
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
      setApiKey("");
      setJustSaved(true);
      window.setTimeout(() => setJustSaved(false), 2000);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <SectionTitle>{t("settings.section.codex")}</SectionTitle>
      <div className="sgroup">
        {/* apiKey 输入行：卡内裸输入（白卡即输入面，2026-12-04 编辑器同语言）。 */}
        <CardField hint={t("settings.codexApiKeyHint")} label={t("settings.apiKey")}>
          <input
            aria-label={t("settings.apiKey")}
            autoComplete="off"
            className={settingsBareInputClasses}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={hasApiKey ? credentials?.apiKeyMasked : t("settings.codexApiKeyBlank")}
            type="text"
            value={apiKey}
          />
        </CardField>

        {/* baseUrl 输入行 */}
        <CardField hint={t("settings.codexBaseUrlHint")} label={t("settings.baseUrl")}>
          <input
            aria-label={t("settings.baseUrl")}
            autoComplete="off"
            className={settingsBareInputClasses}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://api.openai.com/v1"
            type="text"
            value={baseUrl}
          />
        </CardField>

        {/* 保存行（组末行）：显式保存语义不变。 */}
        <div className="setrow">
          <span
            className={`text-footnote ${justSaved ? "font-medium text-success-text" : "text-ink-2"}`}
          >
            {justSaved ? `✓ ${t("settings.saved")}` : dirty ? t("settings.unsavedChanges") : ""}
          </span>
          <button
            className={`ml-auto ${settingsPrimaryButtonClasses}`}
            disabled={loading || !dirty || saving}
            onClick={handleSave}
            type="button"
          >
            {saving ? t("settings.saving") : t("settings.save")}
          </button>
        </div>
      </div>

      <p className="kfoot mx-4">{t("settings.codexHint")}</p>
      <p className="kfoot mx-4">
        {t("settings.codexEnvHint")}{" "}
        <span className="font-mono">OPENAI_API_KEY / OPENAI_BASE_URL</span>
      </p>
      {error && <p className="mx-4 mt-2 text-footnote text-error">{error}</p>}
    </div>
  );
}

function PiRuntimeContent({
  pi,
  loading = false,
  nav,
}: {
  pi:
    | { presets: PiPresetMasked[]; activePresetId: string; firecrawlApiKeyMasked?: string }
    | undefined;
  loading?: boolean;
  nav: SettingsNav;
}) {
  const { t } = useT();
  const queryClient = useQueryClient();

  const [activePresetId, setActivePresetId] = useState(pi?.activePresetId ?? "");
  const [firecrawlKey, setFirecrawlKey] = useState("");
  const [firecrawlClearing, setFirecrawlClearing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasFirecrawlKey = Boolean(pi?.firecrawlApiKeyMasked);
  const firecrawlDirty = (firecrawlClearing && hasFirecrawlKey) || firecrawlKey.trim() !== "";
  const dirty = !loading && (activePresetId !== (pi?.activePresetId ?? "") || firecrawlDirty);

  const handleSave = async () => {
    if (loading) return;
    setError(null);
    setSaving(true);
    try {
      const input: UpdatePiRuntimeRequest = { activePresetId };
      // firecrawl key 语义：清除 → 空串（移除）；非空 → 新 key；空 + 未清除 → 不改。
      if (firecrawlClearing) input.firecrawlApiKey = "";
      else if (firecrawlKey.trim()) input.firecrawlApiKey = firecrawlKey.trim();
      await updatePiRuntime(input);
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
      setFirecrawlKey("");
      setFirecrawlClearing(false);
      setJustSaved(true);
      window.setTimeout(() => setJustSaved(false), 2000);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const selectedLabel = activePresetId
    ? (pi?.presets.find((p) => p.id === activePresetId)?.label ?? activePresetId)
    : t("settings.piActivePresetNone");

  return (
    <div className="flex flex-col">
      <div className="sgroup">
        {/* 值行：激活预设（None = 停用）——点行推入选择页（决策 49），选中即提交返回。 */}
        <button
          className="setrow h-auto cursor-pointer py-2.5 disabled:cursor-default disabled:opacity-60"
          disabled={loading}
          onClick={() =>
            nav.push({
              key: "pi-active-preset",
              title: t("settings.activePreset"),
              node: (
                <SettingsChoicePage
                  items={[
                    {
                      key: "",
                      label: t("settings.piActivePresetNone"),
                      isActive: activePresetId === "",
                      onSelect: () => setActivePresetId(""),
                    },
                    ...(pi?.presets ?? []).map((p) => ({
                      key: p.id,
                      label: p.label,
                      isActive: p.id === activePresetId,
                      onSelect: () => setActivePresetId(p.id),
                    })),
                  ]}
                  onClose={nav.pop}
                />
              ),
            })
          }
          type="button"
        >
          <span className="min-w-0 flex-1">
            <span className="block">{t("settings.activePreset")}</span>
            <span className={settingsHintClasses}>{t("settings.piActivePresetHint")}</span>
          </span>
          <span className="v">{selectedLabel}</span>
          <span className="ar">
            <RowChevron />
          </span>
        </button>

        {/* firecrawl 输入行：卡内裸输入；清除/取消小钮落在行首 label 行右侧。 */}
        <CardField
          hint={t("settings.firecrawlKeyHint")}
          label={
            <span className="flex items-center justify-between gap-2">
              {t("settings.firecrawlKey")}
              {hasFirecrawlKey && !firecrawlClearing ? (
                <button
                  className={`shrink-0 ${settingsTextButtonClasses}`}
                  onClick={() => setFirecrawlClearing(true)}
                  type="button"
                >
                  {t("settings.clear")}
                </button>
              ) : null}
              {firecrawlClearing ? (
                <button
                  className={`shrink-0 ${settingsTextButtonClasses}`}
                  onClick={() => setFirecrawlClearing(false)}
                  type="button"
                >
                  {t("cancel")}
                </button>
              ) : null}
            </span>
          }
        >
          <input
            aria-label={t("settings.firecrawlKey")}
            autoComplete="off"
            className={settingsBareInputClasses}
            onChange={(e) => setFirecrawlKey(e.target.value)}
            placeholder={
              hasFirecrawlKey ? pi?.firecrawlApiKeyMasked : t("settings.firecrawlKeyBlank")
            }
            type="text"
            value={firecrawlKey}
          />
        </CardField>

        {/* 保存行（组末行）：显式保存语义不变。 */}
        <div className="setrow">
          <span
            className={`text-footnote ${justSaved ? "font-medium text-success-text" : "text-ink-2"}`}
          >
            {justSaved ? `✓ ${t("settings.saved")}` : dirty ? t("settings.unsavedChanges") : ""}
          </span>
          <button
            className={`ml-auto ${settingsPrimaryButtonClasses}`}
            disabled={loading || !dirty || saving}
            onClick={handleSave}
            type="button"
          >
            {saving ? t("settings.saving") : t("settings.save")}
          </button>
        </div>
      </div>

      <p className="kfoot mx-4">{t("settings.piHint")}</p>
      {error && <p className="mx-4 mt-2 text-footnote text-error">{error}</p>}

      <PiPresetListSection nav={nav} presets={pi?.presets ?? []} loading={loading} />

      <PiPackagesSection />
    </div>
  );
}

/**
 * pi 扩展（npm 包）段：用户级 ~/.pi/agent 单源，与终端 pi 共用。安装/卸载只对新会话生效，
 * 文案如实说明。列表行 = source + 卸载文字钮；安装行 = 卡内裸输入 + 组末安装钮（与 codex
 * 段同语言）。安装走 npm 可能较慢，按钮呈「安装中」态并禁用整段动作。
 */
function PiPackagesSection() {
  const { t } = useT();
  const queryClient = useQueryClient();
  const { confirm, holder: confirmHolder } = useConfirm();
  const packagesQuery = useQuery({ queryKey: ["pi-packages"], queryFn: listPiPackages });

  const [source, setSource] = useState("");
  const [busy, setBusy] = useState<"install" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const packages = (packagesQuery.data?.packages ?? []) as PiPackageInfo[];
  const trimmed = source.trim();

  // 响应带安装后的全量列表 → 直接落缓存，不额外重查（安装可能耗时，重查再等一轮不必要）。
  const applyPackages = (next: PiPackageInfo[]) =>
    queryClient.setQueryData(["pi-packages"], { packages: next });

  const handleInstall = async () => {
    if (!trimmed || busy) return;
    setError(null);
    setBusy("install");
    try {
      const res = await installPiPackage(trimmed);
      applyPackages(res.packages);
      setSource("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const handleRemove = async (pkgSource: string) => {
    if (busy) return;
    const ok = await confirm({
      title: t("settings.piPackageRemove"),
      message: t("settings.piPackageRemoveConfirm", { source: pkgSource }),
      confirmLabel: t("settings.piPackageRemove"),
      cancelLabel: t("cancel"),
      tone: "danger",
    });
    if (!ok) return;
    setError(null);
    setBusy("remove");
    try {
      const res = await removePiPackage(pkgSource);
      applyPackages(res.packages);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="flex flex-col">
      {confirmHolder}
      <div className="sect">{t("settings.piPackages")}</div>
      <div className="sgroup">
        {packagesQuery.isPending ? (
          <div aria-hidden="true">
            {Array.from({ length: PRESET_SKELETON_ROW_COUNT }, (_, i) => (
              <div className="setrow h-auto items-center gap-2 py-2.5" key={i}>
                <span className="skeleton-shimmer block h-4 w-40 rounded" />
              </div>
            ))}
          </div>
        ) : packagesQuery.isError ? (
          <p className="py-2.5 text-footnote text-ink-2">{t("settings.piPackagesLoadFailed")}</p>
        ) : packages.length === 0 ? (
          <p className="py-2.5 text-footnote text-ink-2">{t("settings.piPackagesEmpty")}</p>
        ) : (
          packages.map((pkg) => (
            // 行主文本块走 setrow 唯一结构 `.tx > .tt(.mono) + .st`（design review P1）：
            // 包名 = 等宽 13（长 npm 来源名不撑破行），未自动加载 = 副行 12。
            <div className="setrow gap-2" key={pkg.source}>
              <span className="tx">
                <span className="tt mono">{pkg.source}</span>
                {pkg.filtered ? (
                  <span className="st">{t("settings.piPackageFiltered")}</span>
                ) : null}
              </span>
              <button
                className={`shrink-0 ${settingsTextButtonClasses} text-error`}
                disabled={busy !== null}
                onClick={() => handleRemove(pkg.source)}
                type="button"
              >
                {t("settings.piPackageRemove")}
              </button>
            </div>
          ))
        )}

        {/* 安装行：卡内裸输入（npm: 来源单源提示）+ 组末安装钮。 */}
        <CardField hint={t("settings.piPackageSourceHint")} label={t("settings.piPackageSource")}>
          <input
            aria-label={t("settings.piPackageSource")}
            autoComplete="off"
            className={settingsBareInputClasses}
            onChange={(e) => setSource(e.target.value)}
            placeholder="npm:pi-kit"
            type="text"
            value={source}
          />
        </CardField>
        <div className="setrow">
          <span className="text-footnote text-ink-2">
            {busy === "install"
              ? t("settings.piPackageInstallRunning")
              : busy === "remove"
                ? t("settings.piPackageRemoveRunning")
                : ""}
          </span>
          <button
            className={`ml-auto ${settingsPrimaryButtonClasses}`}
            disabled={trimmed === "" || busy !== null}
            onClick={handleInstall}
            type="button"
          >
            {t("settings.piPackageInstall")}
          </button>
        </div>
      </div>
      <p className="kfoot mx-4">{t("settings.piPackagesHint")}</p>
      {error && <p className="mx-4 mt-2 text-footnote text-error">{error}</p>}
    </section>
  );
}

/**
 * pi 预设列表段（v5 presets 体系）：sect + sgroup 分组行（v2 设置语言）+ 整行点击推入编辑页
 *（决策 49：编辑/新建 = 推入页，删除收进编辑器页底部破坏性行）；删除走 confirm +
 * deletePiPreset，即时持久化 + invalidate settings。删除激活预设的级联清空由后端保证。
 */
function PiPresetListSection({
  presets,
  loading = false,
  nav,
}: {
  presets: PiPresetMasked[];
  loading?: boolean;
  nav: SettingsNav;
}) {
  const { t } = useT();

  const openEditor = (preset: PiPresetMasked | null) => {
    nav.push({
      key: preset ? `pi-preset-${preset.id}` : "pi-preset-new",
      title: preset ? t("settings.editPreset") : t("settings.newPreset"),
      node: <PiPresetEditorPage nav={nav} onClose={nav.pop} preset={preset} />,
    });
  };

  return (
    <section className="flex flex-col">
      <div className="sect">{t("settings.presets")}</div>
      <div className="sgroup">
        <div className="max-h-72 overflow-y-auto">
          {loading ? (
            <div aria-hidden="true">
              {Array.from({ length: PRESET_SKELETON_ROW_COUNT }, (_, i) => (
                <div className="setrow h-auto items-center gap-2 py-2.5" key={i}>
                  <span className="min-w-0 flex-1">
                    <span className="skeleton-shimmer block h-4 w-28 rounded" />
                    <span className="skeleton-shimmer mt-1.5 block h-3 w-48 rounded" />
                  </span>
                  <span className="skeleton-shimmer size-8 shrink-0 rounded-md" />
                </div>
              ))}
            </div>
          ) : presets.length === 0 ? (
            <p className="py-2.5 text-footnote text-ink-2">{t("settings.piNoPresets")}</p>
          ) : (
            presets.map((p) => <PiPresetRow key={p.id} preset={p} onOpen={() => openEditor(p)} />)
          )}
        </div>
        {/* 添加行（Apple 分组列表添加行惯例）：c-primary 文字 + ＋ 前缀；滚动容器外，
            与列表段之间用 row-sep 伪元素线分隔（.setrow + .setrow 隔容器不生效；
            出血盒上 border-t 必通栏，见 v2-primitives .sgroup 段注释）。 */}
        <button
          className="setrow row-sep cursor-pointer text-primary disabled:cursor-default disabled:opacity-40"
          disabled={loading}
          onClick={() => openEditor(null)}
          type="button"
        >
          ＋ {t("settings.addPreset")}
        </button>
      </div>
      <p className="kfoot mx-4">{t("settings.piPresetsHint")}</p>
    </section>
  );
}

/** pi 预设导航行：label + provider/model 摘要 + 右 chevron（Apple 二级导航行惯例；
 *  删除入口在编辑器页内）。 */
function PiPresetRow({ preset, onOpen }: { preset: PiPresetMasked; onOpen: () => void }) {
  return (
    <div
      className="setrow h-auto cursor-pointer gap-2 py-2.5"
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
      role="button"
      tabIndex={0}
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate">{preset.label}</span>
        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-caption text-ink-2">
          <span>
            {preset.provider} / {preset.model}
          </span>
          {preset.baseUrl ? <span>{preset.baseUrl}</span> : null}
          {preset.apiKeyMasked ? <span>{preset.apiKeyMasked}</span> : null}
        </span>
      </span>
      <span className="ar">
        <RowChevron />
      </span>
    </div>
  );
}

// provider 认证形态的选择页标记文案（对齐 pi-agent-dashboard「Subscriptions (OAuth) / API Keys」分组语义）。
function piAuthTypeLabel(authType: PiProviderAuthType): string {
  switch (authType) {
    case "api_key":
      return "API key";
    case "oauth":
      return "OAuth";
    case "both":
      return "API key / OAuth";
    default:
      return "";
  }
}

/**
 * pi 预设编辑/新建推入页（决策 49，取代 PiPresetDialog 的 sheet/dialog 分流）。预设 =
 * provider + model + apiKey + 可选 baseUrl/api（自定义兼容端点）。不做模型发现/测试连接
 *（决策 4：model id 手填）。apiKey 编辑态留空 = 不改（后端回退原 key）；baseUrl 显式空串 =
 * 删除（联动删 api）。api 选择页仅 baseUrl 非空时可达。
 * 页面自持：props 是 push 时刻的快照（初值 + 回调），不读父级活值；provider/api 再推入
 * 选择页（决策 49）——nav 由列表层捕获传入（pop/push 均 useCallback 稳定引用）。
 */
function PiPresetEditorPage({
  nav,
  preset,
  onClose,
}: {
  nav: SettingsNav;
  preset: PiPresetMasked | null;
  onClose: () => void;
}) {
  const { t } = useT();
  const queryClient = useQueryClient();
  const isEdit = preset !== null;
  const { confirm, holder: confirmHolder } = useConfirm();
  const deleteMutation = useMutation({
    mutationFn: deletePiPreset,
    // 删除成功 → invalidate + 返回（列表经 settings 重查刷新，行消失）。
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["settings"] });
      onClose();
    },
  });

  // 破坏性行（Apple 二级页惯例：删除放表单末尾）：confirm alert 是 runtime 段唯一弹层（决策 49）。
  const handleDelete = async () => {
    if (!preset) return;
    const ok = await confirm({
      title: t("settings.deletePreset"),
      message: t("settings.piDeletePresetConfirm", { label: preset.label }),
      confirmLabel: t("settings.deletePreset"),
      cancelLabel: t("cancel"),
      tone: "danger",
    });
    if (ok) await deleteMutation.mutateAsync(preset.id);
  };

  const [label, setLabel] = useState(preset?.label ?? "");
  const [provider, setProvider] = useState(preset?.provider ?? "");
  const [model, setModel] = useState(preset?.model ?? "");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(preset?.baseUrl ?? "");
  const [api, setApi] = useState<PiProviderApi | undefined>(preset?.api);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // 内置 provider 枚举（原 ProviderSelect 的 query 移入页面层；枚举失败静默降级手填——
  // provider 列表是可选便利，不影响自定义 id 手填路径）。activeProvider = 当前值命中内置
  // 项（行显示显示名）；认证形态决定 apiKey 输入框渲染与必填校验，枚举失败/自定义 id →
  // unknown（apiKey 可选）。
  const providersQuery = useQuery({ queryKey: ["pi-providers"], queryFn: listPiProviders });
  const builtin = providersQuery.data?.providers ?? [];
  const activeProvider = builtin.find((p) => p.id === provider.trim());
  const activeAuthType = activeProvider?.authType ?? "unknown";

  const trimmedBaseUrl = baseUrl.trim();
  const showApiSelect = trimmedBaseUrl !== "";

  const handleSubmit = async () => {
    setError(null);
    const trimmedLabel = label.trim();
    const trimmedProvider = provider.trim();
    const trimmedModel = model.trim();
    if (!trimmedLabel) {
      setError(t("settings.labelHint"));
      return;
    }
    if (!trimmedProvider) {
      setError(t("settings.piProvider"));
      return;
    }
    if (!trimmedModel) {
      setError(t("settings.piModel"));
      return;
    }
    // 新建态 apiKey 必填仅限纯 API-key 型 provider；OAuth/both/unknown 可留空（走凭证链）。
    if (!isEdit && activeAuthType === "api_key" && !apiKey.trim()) {
      setError(t("settings.apiKey"));
      return;
    }
    setSaving(true);
    try {
      if (isEdit && preset) {
        // apiKey 留空 = 不传 = 不改（后端回退原 key）；baseUrl 显式空串 = 删除（联动删 api）。
        const input: UpdatePiPresetRequest = {
          label: trimmedLabel,
          provider: trimmedProvider,
          model: trimmedModel,
          baseUrl: trimmedBaseUrl,
        };
        if (apiKey.trim()) input.apiKey = apiKey.trim();
        if (trimmedBaseUrl && api) input.api = api;
        await updatePiPreset(preset.id, input);
      } else {
        const input: CreatePiPresetRequest = {
          label: trimmedLabel,
          provider: trimmedProvider,
          apiKey: apiKey.trim(),
          model: trimmedModel,
        };
        if (trimmedBaseUrl) {
          input.baseUrl = trimmedBaseUrl;
          if (api) input.api = api;
        }
        await createPiPreset(input);
      }
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  // 表单体两端共享（多端同构铁律：行为能力单份，只分容器）。页体 = 「底 + 白卡 + 内容」
  //（2026-12-04 真机反馈①：平铺 Field 表单与 Apple 分组表单语言不符）——凭证字段收进
  // sgroup 卡（CardField 堆叠行 + bare 输入），可点字段 = 卡内 button.setrow 值行
  // （按压 edge-to-edge），测试连接/保存/删除组在卡外。
  return (
    <div className="flex flex-col gap-4 px-4 pt-1 pb-2">
      <div className="sgroup mx-0">
        <CardField label={t("settings.label")}>
          <input
            aria-label={t("settings.label")}
            className={settingsBareInputClasses}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={t("settings.labelHint")}
            type="text"
            value={label}
          />
        </CardField>
        {/* 选择页单入口（决策 49，取代「选择器 + 文本框」双入口）：点值行推入 provider
            选择页（手填行 + 内置列表，页内一键提交/返回）。行显示 = 内置显示名，否则
            原值，否则占位（枚举失败静默降级为纯手填，provider 列表是可选便利）。 */}
        <button
          className="setrow h-auto cursor-pointer gap-2 py-2.5"
          onClick={() =>
            nav.push({
              key: "pi-preset-provider",
              title: t("settings.piProvider"),
              node: (
                <SettingsChoicePage
                  items={builtin.map((p) => {
                    const authLabel = piAuthTypeLabel(p.authType);
                    return {
                      key: p.id,
                      label: p.name,
                      description: authLabel ? `${p.id} · ${authLabel}` : p.id,
                      isActive: p.id === provider.trim(),
                      onSelect: () => setProvider(p.id),
                    };
                  })}
                  manual={{
                    label: t("settings.piProvider"),
                    value: provider,
                    placeholder: "anthropic",
                    onChange: setProvider,
                  }}
                  onClose={nav.pop}
                />
              ),
            })
          }
          type="button"
        >
          <span className="min-w-0 flex-1">
            <span className="block">{t("settings.piProvider")}</span>
            <span className="mt-0.5 block text-caption leading-5 text-ink-2">
              {t("settings.piProviderHint")}
            </span>
          </span>
          <span className="v">
            {activeProvider?.name ?? (provider || t("settings.piProviderPick"))}
          </span>
          <span className="ar">
            <RowChevron />
          </span>
        </button>
        <CardField label={t("settings.piModel")} hint={t("settings.piModelHint")}>
          <input
            aria-label={t("settings.piModel")}
            className={settingsBareInputClasses}
            onChange={(e) => setModel(e.target.value)}
            placeholder="claude-sonnet-5"
            type="text"
            value={model}
          />
        </CardField>
        {activeAuthType === "oauth" ? (
          <CardField label={t("settings.apiKey")}>
            <p className="text-caption leading-5 text-ink-2">{t("settings.piAuthOauthHint")}</p>
          </CardField>
        ) : (
          <CardField
            label={t("settings.apiKey")}
            hint={
              isEdit
                ? t("settings.apiKeyHint")
                : activeAuthType === "api_key"
                  ? undefined
                  : activeAuthType === "both"
                    ? t("settings.piApiKeyOptionalHint")
                    : t("settings.piApiKeyLocalHint")
            }
          >
            {/* 明文：个人私有部署无密码管理器必要；placeholder 露 masked 指纹提示已配置。 */}
            <input
              aria-label={t("settings.apiKey")}
              autoComplete="off"
              className={settingsBareInputClasses}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={isEdit ? preset?.apiKeyMasked : "sk-ant-..."}
              type="text"
              value={apiKey}
            />
          </CardField>
        )}
        <CardField label={t("settings.baseUrl")} hint={t("settings.piBaseUrlHint")}>
          <input
            aria-label={t("settings.baseUrl")}
            className={settingsBareInputClasses}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://api.example.com"
            type="text"
            value={baseUrl}
          />
        </CardField>
        {showApiSelect && (
          <button
            className="setrow h-auto cursor-pointer gap-2 py-2.5"
            onClick={() =>
              nav.push({
                key: "pi-preset-api",
                title: t("settings.piApi"),
                node: (
                  <SettingsChoicePage
                    items={PI_PROVIDER_APIS.map((value) => ({
                      key: value,
                      label: value,
                      isActive: value === api,
                      onSelect: () => setApi(value),
                    }))}
                    onClose={nav.pop}
                  />
                ),
              })
            }
            type="button"
          >
            <span className="min-w-0 flex-1">
              <span className="block">{t("settings.piApi")}</span>
              <span className="mt-0.5 block text-caption leading-5 text-ink-2">
                {t("settings.piApiHint")}
              </span>
            </span>
            <span className="v">{api ?? t("settings.piApiDefault")}</span>
            <span className="ar">
              <RowChevron />
            </span>
          </button>
        )}
      </div>

      {error && <p className="text-footnote text-error">{error}</p>}

      {/* 主操作 = 全宽实心保存钮（Apple 表单动作区，2026-12-04）：取消由头部返回承担
          （推入页语义），不再占按钮位；删除行独占一组放最底。 */}
      <button
        className={settingsPrimaryBlockButtonClasses}
        disabled={saving}
        onClick={handleSubmit}
        type="button"
      >
        {saving ? t("settings.saving") : t("settings.save")}
      </button>

      {/* 破坏性行（编辑态）：Apple 二级页把删除放表单末尾的组卡里（红字居中）。
          mx-0：编辑器根容器已有 px-4，`.sgroup` 自带 16px margin 会再内缩一档
          （2026-12-04 真机反馈「两个按钮一长一短」）——取消组卡外边距，与保存钮同宽同位。 */}
      {isEdit ? (
        <div className="sgroup mx-0">
          <button
            className="setrow w-full cursor-pointer justify-center text-error"
            onClick={handleDelete}
            type="button"
          >
            {t("settings.deletePreset")}
          </button>
        </div>
      ) : null}
      {confirmHolder}
    </div>
  );
}

/**
 * 预设列表段（决策 4：预设 CRUD 合并进 Claude 运行时段）。sect + sgroup 分组行（v2 设置
 * 语言）+ 整行点击推入编辑页（决策 49：删除收进编辑器页底部破坏性行，列表行退化为纯导航行）；
 * 删除走 confirm + deleteClaudePreset，即时持久化 + invalidate settings。
 * 删除激活预设的级联清空由后端保证。
 */
function PresetListSection({
  presets,
  loading = false,
  nav,
}: {
  presets: ClaudePresetMasked[];
  loading?: boolean;
  nav: SettingsNav;
}) {
  const { t } = useT();

  const openEditor = (preset: ClaudePresetMasked | null) => {
    nav.push({
      key: preset ? `claude-preset-${preset.id}` : "claude-preset-new",
      title: preset ? t("settings.editPreset") : t("settings.newPreset"),
      node: <PresetEditorPage nav={nav} onClose={nav.pop} preset={preset} />,
    });
  };

  return (
    <section className="flex flex-col">
      <div className="sect">{t("settings.presets")}</div>
      <div className="sgroup">
        <div className="max-h-72 overflow-y-auto">
          {loading ? (
            <div aria-hidden="true">
              {Array.from({ length: PRESET_SKELETON_ROW_COUNT }, (_, i) => (
                <div className="setrow h-auto items-center gap-2 py-2.5" key={i}>
                  <span className="min-w-0 flex-1">
                    <span className="skeleton-shimmer block h-4 w-28 rounded" />
                    <span className="skeleton-shimmer mt-1.5 block h-3 w-48 rounded" />
                  </span>
                  <span className="skeleton-shimmer size-8 shrink-0 rounded-md" />
                </div>
              ))}
            </div>
          ) : presets.length === 0 ? (
            <p className="py-2.5 text-footnote text-ink-2">{t("settings.noPresets")}</p>
          ) : (
            presets.map((p) => <PresetRow key={p.id} preset={p} onOpen={() => openEditor(p)} />)
          )}
        </div>
        {/* 添加行（Apple 分组列表添加行惯例）：c-primary 文字 + ＋ 前缀；滚动容器外，
            与列表段之间用 row-sep 伪元素线分隔（.setrow + .setrow 隔容器不生效；
            出血盒上 border-t 必通栏，见 v2-primitives .sgroup 段注释）。 */}
        <button
          className="setrow row-sep cursor-pointer text-primary disabled:cursor-default disabled:opacity-40"
          disabled={loading}
          onClick={() => openEditor(null)}
          type="button"
        >
          ＋ {t("settings.addPreset")}
        </button>
      </div>
      <p className="kfoot mx-4">{t("settings.presetsHint")}</p>
    </section>
  );
}

/** Claude 预设导航行：label + 端点摘要 + 右 chevron（Apple 二级导航行惯例；删除入口在
 *  编辑器页内）。 */
function PresetRow({ preset, onOpen }: { preset: ClaudePresetMasked; onOpen: () => void }) {
  return (
    <div
      className="setrow h-auto cursor-pointer gap-2 py-2.5"
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
      role="button"
      tabIndex={0}
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate">{preset.label}</span>
        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-caption text-ink-2">
          {preset.baseUrl ? <span>{preset.baseUrl}</span> : null}
          {preset.apiKeyMasked ? <span>{preset.apiKeyMasked}</span> : null}
        </span>
      </span>
      <span className="ar">
        <RowChevron />
      </span>
    </div>
  );
}

/**
 * 预设编辑/新建推入页（决策 49，取代 PresetDialog 的 sheet/dialog 分流）。预设 = baseUrl +
 * apiKey + 4-tier 模型映射（与端点绑定一体）。模型发现凭证源（ModelTierSelect + 测试连接）：
 * 编辑态未改凭证（无内联 apiKey）→ listPresetModels 用已保存 preset 凭证；新建态或改了
 * apiKey/baseUrl → testPresetModels 内联凭证。两者共享同一 useQuery（queryKey 含凭证签名），
 * 凭证变自动重拉；测试连接按钮 = refetch。删除 = 页尾破坏性行（confirm alert）。
 * 页面自持：props 是 push 时刻的快照（初值 + 回调），不读父级活值。
 */
function PresetEditorPage({
  preset,
  nav,
  onClose,
}: {
  preset: ClaudePresetMasked | null;
  nav: SettingsNav;
  onClose: () => void;
}) {
  const { t } = useT();
  const queryClient = useQueryClient();
  const isEdit = preset !== null;
  const presetId = preset?.id ?? null;
  const { confirm, holder: confirmHolder } = useConfirm();
  const deleteMutation = useMutation({
    mutationFn: deleteClaudePreset,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["settings"] });
      onClose();
    },
  });

  const handleDelete = async () => {
    if (!preset) return;
    const ok = await confirm({
      title: t("settings.deletePreset"),
      message: t("settings.deletePresetConfirm", { label: preset.label }),
      confirmLabel: t("settings.deletePreset"),
      cancelLabel: t("cancel"),
      tone: "danger",
    });
    if (ok) await deleteMutation.mutateAsync(preset.id);
  };

  const [label, setLabel] = useState(preset?.label ?? "");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState(preset?.baseUrl ?? "");
  const [modelMapping, setModelMapping] = useState<ClaudeModelMapping>(
    preset?.modelMapping ?? DEFAULT_PRESET_MAPPING,
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // 模型发现：queryKey 含 presetId + baseUrl + apiKey 签名，凭证变即重拉。编辑态未输内联 key
  // → listPresetModels 回退已保存原 key（原 key 永不出 api 进程，前端只持 masked）。
  const trimmedBaseUrl = baseUrl.trim();
  const hasInlineKey = !!apiKey.trim();
  const modelsQuery = useQuery({
    queryKey: ["preset-models", presetId ?? "new", trimmedBaseUrl, hasInlineKey ? "k" : "n"],
    queryFn: async (): Promise<ListProviderModelsResponse> => {
      if (presetId && !hasInlineKey) return listPresetModels(presetId);
      return testPresetModels({
        ...(presetId ? { id: presetId } : {}),
        ...(hasInlineKey ? { apiKey: apiKey.trim() } : {}),
        ...(trimmedBaseUrl ? { baseUrl: trimmedBaseUrl } : {}),
      });
    },
    enabled: !!trimmedBaseUrl,
    staleTime: 5 * 60_000,
    retry: false,
  });

  const handleSubmit = async () => {
    setError(null);
    const trimmedLabel = label.trim();
    if (!trimmedLabel) {
      setError(t("settings.labelHint"));
      return;
    }
    if (!isEdit && !apiKey.trim()) {
      setError(t("settings.apiKey"));
      return;
    }
    if (!trimmedBaseUrl) {
      setError(t("settings.baseUrlRequired"));
      return;
    }
    setSaving(true);
    try {
      if (isEdit && preset) {
        // apiKey 留空 = 不传 = 不改（后端回退原 key）；baseUrl 必填；modelMapping 整体传。
        const input: UpdateClaudePresetRequest = {
          label: trimmedLabel,
          baseUrl: trimmedBaseUrl,
          modelMapping,
        };
        if (apiKey.trim()) input.apiKey = apiKey.trim();
        await updateClaudePreset(preset.id, input);
      } else {
        const input: CreateClaudePresetRequest = {
          label: trimmedLabel,
          apiKey: apiKey.trim(),
          baseUrl: trimmedBaseUrl,
          modelMapping,
        };
        await createClaudePreset(input);
      }
      await queryClient.invalidateQueries({ queryKey: ["settings"] });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  const models = modelsQuery.data?.ok ? modelsQuery.data.models : [];
  const modelsLoading = modelsQuery.isFetching && !modelsQuery.data;

  // 「查看全部模型」→ 推入模型列表页（决策 49，取代嵌套弹窗；models 快照随 push 自持）。
  const openModelsPage = () => {
    nav.push({
      key: "preset-models",
      title: t("settings.modelsDialogTitle", { count: models.length }),
      node: <ModelsListPage models={models} />,
    });
  };

  // 表单体两端共享（多端同构铁律）：取消 = muted 文字钮、保存 = 主色实心钮（v2 钮语言）。
  // 页体 = 「底 + 白卡 + 内容」（2026-12-04 真机反馈①，与 Pi 编辑器同构）：凭证字段收进
  // sgroup 卡（CardField 堆叠行 + bare 输入），模型映射 = 卡外组标题 + tier 值行卡；
  // 测试连接/保存/删除组在卡外。
  return (
    <div className="flex flex-col gap-4 px-4 pt-1 pb-2">
      <div className="sgroup mx-0">
        <CardField label={t("settings.label")}>
          <input
            aria-label={t("settings.label")}
            className={settingsBareInputClasses}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={t("settings.labelHint")}
            type="text"
            value={label}
          />
        </CardField>
        <CardField label={t("settings.baseUrl")} hint={t("settings.baseUrlHint")}>
          <input
            aria-label={t("settings.baseUrl")}
            className={settingsBareInputClasses}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="https://api.example.com"
            type="text"
            value={baseUrl}
          />
        </CardField>
        <CardField
          label={t("settings.apiKey")}
          hint={isEdit ? t("settings.apiKeyHint") : undefined}
        >
          {/* 明文：个人私有部署无密码管理器必要；type=password 会触发浏览器「保存密码」提示。 */}
          <input
            aria-label={t("settings.apiKey")}
            autoComplete="off"
            className={settingsBareInputClasses}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={isEdit ? preset?.apiKeyMasked : "sk-ant-..."}
            type="text"
            value={apiKey}
          />
        </CardField>
      </div>

      {/* 模型映射（4-tier）：tier 行 = 卡内 button.setrow 值行（44px，按压 edge-to-edge），
          点行推入选择页（决策 49：手填行 + 模型列表同页；无列表时页面只有手填行，手填
          语义不丢；选项 = 拉取列表 ∪ 当前值，当前值不在列表时加 (custom) 标记保留旧值）。 */}
      <div className="flex flex-col gap-2">
        <p className="text-footnote text-ink-2">{t("settings.modelMapping")}</p>
        <p className="text-caption leading-5 text-ink-2">{t("settings.modelMappingHint")}</p>
        <div className="sgroup mx-0">
          {TIERS.map((tier) => {
            const value = modelMapping[tier];
            const fetchedSet = new Set(models);
            return (
              <button
                className="setrow h-auto cursor-pointer py-2.5"
                key={tier}
                onClick={() => {
                  const options = fetchedSet.has(value) ? models : [value, ...models];
                  nav.push({
                    key: `preset-tier-${tier}`,
                    title: t(TIER_LABEL[tier]),
                    node: (
                      <SettingsChoicePage
                        items={options.map((m) => ({
                          key: m,
                          label:
                            m === value && !fetchedSet.has(m)
                              ? `${m} ${t("settings.modelSelectCustom")}`
                              : m,
                          isActive: m === value,
                          onSelect: () => setModelMapping({ ...modelMapping, [tier]: m }),
                        }))}
                        manual={{
                          label: t("settings.modelSelectManual"),
                          value,
                          placeholder: tier,
                          onChange: (v) => setModelMapping({ ...modelMapping, [tier]: v }),
                        }}
                        onClose={nav.pop}
                      />
                    ),
                  });
                }}
                type="button"
              >
                <span className="min-w-0 flex-1">{t(TIER_LABEL[tier])}</span>
                <span className="v">
                  {value ||
                    (modelsLoading
                      ? t("settings.modelSelectLoading")
                      : t("settings.modelSelectPlaceholder"))}
                </span>
                <span className="ar">
                  <RowChevron />
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 测试连接：refetch modelsQuery，与 modelMapping 拉取共享同一凭证源。凭证不全
          （baseUrl 空）时按钮禁用。上游失败 → {ok:false}，前端展示测试结果而非报错 toast。 */}
      <div className="flex flex-col gap-1.5">
        <button
          className={`w-fit ${settingsGhostButtonClasses}`}
          disabled={modelsQuery.isFetching || saving || !trimmedBaseUrl}
          onClick={() => modelsQuery.refetch()}
          type="button"
        >
          {modelsQuery.isFetching
            ? t("settings.testConnectionRunning")
            : t("settings.testConnection")}
        </button>
        {modelsQuery.data && (
          <p
            className={`text-footnote ${modelsQuery.data.ok ? "text-success-text" : "text-error"}`}
          >
            {modelsQuery.data.ok
              ? modelsQuery.data.models.length > 0
                ? t("settings.testConnectionOk", { count: modelsQuery.data.models.length })
                : t("settings.testConnectionOkEmpty")
              : t("settings.testConnectionFailed", { error: modelsQuery.data.error ?? "" })}
          </p>
        )}
        {modelsQuery.data?.ok && modelsQuery.data.models.length > 0 && (
          <p className="truncate font-mono text-micro text-ink-2">
            {modelsQuery.data.models.slice(0, 5).join(" · ")}
          </p>
        )}
        {modelsQuery.data?.ok && modelsQuery.data.models.length > 5 && (
          <button
            className="flex w-fit cursor-pointer items-center gap-1 px-1.5 py-0.5 text-footnote text-primary transition hover:bg-primary/10"
            onClick={openModelsPage}
            type="button"
          >
            {t("settings.viewAllModels", { count: modelsQuery.data.models.length })}
          </button>
        )}
      </div>

      {error && <p className="text-footnote text-error">{error}</p>}

      {/* 主操作 = 全宽实心保存钮（Apple 表单动作区，2026-12-04）：取消由头部返回承担
          （推入页语义），不再占按钮位；删除行独占一组放最底。 */}
      <button
        className={settingsPrimaryBlockButtonClasses}
        disabled={saving}
        onClick={handleSubmit}
        type="button"
      >
        {saving ? t("settings.saving") : t("settings.save")}
      </button>

      {/* 破坏性行（编辑态）：Apple 二级页把删除放表单末尾的组卡里（红字居中）。
          mx-0：编辑器根容器已有 px-4，`.sgroup` 自带 16px margin 会再内缩一档
          （2026-12-04 真机反馈「两个按钮一长一短」）——取消组卡外边距，与保存钮同宽同位。 */}
      {isEdit ? (
        <div className="sgroup mx-0">
          <button
            className="setrow w-full cursor-pointer justify-center text-error"
            onClick={handleDelete}
            type="button"
          >
            {t("settings.deletePreset")}
          </button>
        </div>
      ) : null}
      {confirmHolder}
    </div>
  );
}

// 测试连接拉到 >5 模型时展示完整列表的推入页（决策 49，取代嵌套弹窗）。只读快照
//（models 随 push 自持），sgroup 卡承载 + 行间 hairline（设置语言单源）。
function ModelsListPage({ models }: { models: string[] }) {
  return (
    <div className="pt-3 pb-4">
      <div className="sgroup max-h-[50vh] overflow-y-auto">
        {models.map((m, index) => (
          <div
            className="break-words border-b border-sep-row py-2 font-mono text-caption text-ink-1 last:border-b-0"
            key={`${m}-${index}`}
          >
            {m}
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Shared field primitives ──────────────────────────────────────────

/** 卡内堆叠字段行（2026-12-04 编辑器白卡结构）：label 上 + 值控件 + hint 下，整行是
 *  .setrow（吃 .sgroup 出血/行间 hairline，贴卡缘）。纯展示无按压（不带 role=button，
 *  不会命中 .sgroup 按压规则）；可点字段用独立 button.setrow 值行（label 左 + .v 值 +
 *  .ar chevron，按压 edge-to-edge）。 */
function CardField({
  label,
  hint,
  children,
}: {
  /** ReactNode：首行可能混入行动作（如 Firecrawl 的清除/取消），文字样式由调用方保留。 */
  label: ReactNode;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="setrow h-auto flex-col items-stretch gap-1 py-2.5">
      <p className="text-footnote text-ink-2">{label}</p>
      {children}
      {hint && <p className="text-caption leading-5 text-ink-2">{hint}</p>}
    </div>
  );
}

// ── 取值推入选择页（决策 49：设置内多值选择一律 push，不用下拉/sheet）────────
// HIG pickers「Avoid switching views to show a picker」的反向例外边界 = 设置内的
// 多值选择 + 深层编辑；行内二值开关仍留清单页。

/** 选择页选项行：isActive = push 时刻快照（渲染 ✓）；onSelect 提交，页随即关闭。 */
type SettingsChoiceItem = {
  key: string;
  label: string;
  description?: string;
  isActive: boolean;
  onSelect: () => void;
};

/** 手填行（provider 自定义 id / tier 自定义模型）：defaultValue 快照，键入即镜像父级。 */
type SettingsChoiceManual = {
  label: string;
  value: string;
  placeholder?: string;
  onChange: (v: string) => void;
};

/**
 * 设置推入选择页单源（决策 49）：[可选 手填行] + [选项行 × N（右 ✓ = isActive 快照）]。
 * 选中即提交并返回（onSelect → onClose）——页面零 state（快照渲染，无勾选重算面）；
 * 手填行 defaultValue + onChange 镜像（分区体保持挂载，父 setter 在栈后仍有效）。
 */
function SettingsChoicePage({
  items,
  manual,
  onClose,
}: {
  items: SettingsChoiceItem[];
  manual?: SettingsChoiceManual;
  onClose: () => void;
}) {
  return (
    <div className="pt-3 pb-4">
      <div className="sgroup">
        {manual ? (
          <CardField label={manual.label}>
            <input
              aria-label={manual.label}
              className={settingsBareInputClasses}
              defaultValue={manual.value}
              onChange={(e) => manual.onChange(e.target.value)}
              placeholder={manual.placeholder}
              type="text"
            />
          </CardField>
        ) : null}
        {items.map((item) => (
          <button
            className="setrow h-auto cursor-pointer py-2.5"
            key={item.key}
            onClick={() => {
              item.onSelect();
              onClose();
            }}
            type="button"
          >
            <span className="min-w-0 flex-1">
              <span className="block">{item.label}</span>
              {item.description ? (
                <span className={settingsHintClasses}>{item.description}</span>
              ) : null}
            </span>
            {item.isActive ? (
              <span className="ar text-primary">
                <RowCheck />
              </span>
            ) : null}
          </button>
        ))}
      </div>
    </div>
  );
}

// 选择行勾选标已上移 shell-primitives（设置「外观 / 语言」与 Git 分支列表同源）。
