import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useAtom } from "jotai";
import {
  isSkillTextPath,
  type AddMcpServerRequest,
  type McpServerType,
} from "@agents-remote/shared";
import { Button, Modal as GlisseModal } from "glisse";

import { ApiClientError } from "../../api/client";
import { useT } from "../../i18n";
import { formatBytes } from "../../lib/format";
import { cn } from "../../lib/utils";
import { useIsMobile } from "../../lib/use-is-mobile";
import { DEFAULT_SKILL_AGENT, parseEnvLines } from "../../routes/plugins-shared";
import {
  useIsDesktopViewport,
  useWorkbenchBack,
  workbenchLastProjectAtom,
} from "../../routes/workbench-model";
import { useSwipeBack } from "../../hooks/use-swipe-back";
import { toggleSwitchKnobClasses, toggleSwitchTrackClasses } from "../shell/shell-primitives";
import {
  useAddMcpServer,
  useMcpMarketDetail,
  useMcpServers,
  useRemoveMcpServer,
  useSetMcpDisabled,
} from "../../hooks/mcp";
import {
  useAutoCheckSkillUpdates,
  useInstallSkill,
  useInstalledSkills,
  useMarketSkillPreview,
  useSetSkillDisabled,
  useSkillFile,
  useSkillPreview,
  useUninstallSkill,
  useUpdateSkill,
} from "../../hooks/skills";
import { MarkdownString } from "../markdown/MarkdownString";
import { useConfirm } from "../shell/confirm-dialog";
import { MobileSheet } from "../shell/mobile-sheet";
import { ListGroup, ListRow, LoadingBlock, SectionTitle } from "../shell/shell-primitives";
import { InstallAuditSheet, McpInstallAuditSheet, PluginNav } from "./mobile-plugins-market";

/**
 * 12 技能详情移动页（v2 M6，spec §3.5）：nav（‹ 已安装技能 / mono 名 = name 单点展示）→
 * dtitle（仅「有更新」时承载 chip）→ dmeta（来源 · 作用域）→ ddesc（frontmatter description）→
 * SKILL.md 正文段（FrontmatterCard 排除 name/description，第七轮去重）→ 更新
 * CTA（有更新时）→ 卸载 → 卸载确认 Alert(spec §5:删除类确认走 useConfirm,不走 sheet)。
 *
 * 能力边界（§6.6 摊牌 + M6-b 记档）：原型 12 的 upcard（更新内容 changelog）与「注入给 Agent 的
 * 能力」arow 无数据源（SkillUpdateStatus 只有 hasUpdate/manageable/sourceUrl；skill 无
 * capabilities 声明）不画；「已启用」toggle（v1.4 批6，09b）= 停用/启用（保留文件、停止注入，
 * 服务端 rename 进/出停用区 + reload 闭环）；版本号
 * 无数据源（npx skills 不回版本），dmeta/CTA 均不带版本。更新流（2026-11-12 修订）：
 * 进详情自动检测（缓存空时一次；失败可回列表手动「检查更新」）→ 有更新出 chip + CTA →
 * update 202 + SSE waitForSkillTask → 成功 CTA 区转「✓ 已更新」常驻（hook 乐观
 * hasUpdate:false 会让旧实现整块消失、零成功提示——用户实报「更新中→变回来→不知道结果」）、
 * 失败保留按钮可重试 + error 行。SKILL.md 正文段是实现扩展（有据：useSkillPreview 读本地
 * 文件），保留 v1 起的只读预览能力。
 *
 * 项目作用域（?pluginProject，2026-10-24）：同一页承载项目段技能——数据全走项目 API，
 * dmeta 作用域行显示「本项目 · <项目>」，无更新检测（项目无 updates 数据源）。
 */
export function MobileSkillDetail({
  name,
  marketSkillId,
  marketSource,
  projectName,
}: {
  name: string;
  /** 市场条目的来源 slug（owner/repo）。非空 = 市场入口进入，已装查找走复合键。 */
  marketSource?: string;
  /** 市场条目的技能 id（skills.sh search 的 skillId，缺省 = name）。 */
  marketSkillId?: string;
  projectName?: string;
}) {
  const { t } = useT();
  const navigate = useNavigate();
  // 市场身份（2026-12-11 反馈③）：`source + (skillId || name)` 复合键——同名跨源条目
  // 各自独立判定已装。null = 非市场入口（列表/搜索已装卡点入），按裸名查本地已装。
  const marketId = marketSource ? marketSkillId || name : null;
  const installed = useInstalledSkills(DEFAULT_SKILL_AGENT, projectName);
  // 已装查找复合化：市场入口命中同源同 id 才拼接已装态（否则 = 市场态预览 + 安装 CTA）。
  const skillEntry = marketId
    ? (installed.data?.skills ?? []).find((s) => s.source === marketSource && s.name === marketId)
    : (installed.data?.skills ?? []).find((s) => s.name === name);
  // 市场态 = 市场入口但本地未装。installed 加载窗（data 未到）按「已装可能」渲染骨架，
  // 防市场卡点入已装技能时先闪市场态（远端预览 + 安装 CTA）再跳回已装态。
  const installedResolving = Boolean(marketId) && installed.isPending;
  // isError 同样不算「未装」——查询失败 ≠ 该技能不存在，不落市场态（误显安装 CTA）。
  const marketMode = Boolean(marketId) && !installedResolving && !skillEntry && !installed.isError;
  const updates = useAutoCheckSkillUpdates(DEFAULT_SKILL_AGENT, projectName, {
    enabled: !marketMode,
  });
  // projectName 非空 = 项目段技能：preview/停用/卸载/更新全走项目 API（项目技能只在项目目录）。
  // 市场态 = 远端 SKILL.md 只读预览（GitHub raw，GitHub Trees 限速 60/h 由服务端缓存不涉）。
  const preview = useSkillPreview(marketMode ? null : name, DEFAULT_SKILL_AGENT, projectName);
  const marketPreview = useMarketSkillPreview(
    marketMode ? (marketSource ?? null) : null,
    marketMode ? marketId : null,
  );
  const update = useUpdateSkill(projectName);
  const uninstall = useUninstallSkill(projectName);
  const install = useInstallSkill();
  const setDisabled = useSetSkillDisabled(projectName);
  const { confirm, holder } = useConfirm();
  // 市场态安装落审计 sheet（单源信任说明，与市场页/搜索融合层同款），成功后 invalidate
  // 已装列表 → skillEntry 命中 → 本页自然翻回已装态（无需手工导航）。
  const [installOpen, setInstallOpen] = useState(false);
  // 停用态（批6）：列表项 disabled 字段（服务端 rename 进停用区）。undefined = 未检出（防御）。
  const skillDisabled = Boolean(skillEntry?.disabled);
  // 来源行（原型 12 dmeta「来源:x · 全局作用域」，2026-10-04 对齐）：与 09 列表副行同源
  //（installed 的锁 slug）；不用 preview.source（realpath 文件路径，非来源语义）。
  // skillEntry 未检出（installed 加载窗，深链/刷新直达 query 缓存冷）= 未知 ≠ 本地，
  // 来源段不渲染（design review P2：防「先本地后跳变 slug」闪变）。
  const sourceLabel = skillEntry
    ? skillEntry.source
      ? t("plugins.skillSource", { source: skillEntry.source })
      : t("plugins.skillLocal")
    : null;

  // 「有更新」仅检测出结果后出现（updates.data undefined = 尚未检测），与 09 列表 chip 同源。
  // 项目段无更新检测数据源（服务端无项目 updates 路由）：屏蔽全局检测缓存，防同名技能误报。
  const hasUpdate =
    !projectName && (updates.data?.updates ?? []).some((u) => u.name === name && u.hasUpdate);
  // 详情页自足检测见 useAutoCheckSkillUpdates（hook 单源，两页共用）。
  // back pop 优先（导航栈同族，第十一轮复验）；深链直达无来路时 push /plugins 兜底。
  const backNav = useWorkbenchBack();
  const back = () => backNav(() => void navigate({ to: "/plugins" }));
  // iOS 边缘手势返回（design_spec §7.6）：push 深页整页热区，与 PluginNav back 同语义。
  const [swipeBackNode, setSwipeBackNode] = useState<HTMLDivElement | null>(null);
  useSwipeBack(swipeBackNode, back);

  const showUpdateCta =
    !marketMode &&
    !skillDisabled &&
    (hasUpdate || update.isPending || update.isSuccess || update.error);
  // 桌面 /plugins/skill/$（mainPage，spec §3.5）：不渲染内层 PluginNav（否则 MainPageShell 44 +
  // PluginNav 52 = 双层头 104px），主体走限宽单滚动列（720）。移动保持原型分组布局。
  const isDesktop = useIsDesktopViewport();
  // 预览单源：市场态 = 远端 SKILL.md（GitHub raw），已装态 = 本地文件；两态共用下方渲染。
  const previewData = marketMode ? marketPreview.data : preview.data;
  const previewLoading = marketMode ? marketPreview.isLoading : preview.isLoading;
  const previewError = marketMode ? marketPreview.error : preview.error;
  // 预览失败按错误码分流：UNSUPPORTED = 该来源无可预览内容（市场域名 / 仓内无 SKILL.md），
  // 中性提示 + 保留安装入口；其余（网络/大小超限）维持 error 样式便于排障。
  const previewUnsupported =
    previewError instanceof ApiClientError && previewError.code === "SKILL_PREVIEW_UNSUPPORTED";
  // 技能文件清单（两态同形）：除 SKILL.md 外还有文件才渲染（单文件技能零额外噪音）。
  const skillFiles = previewData?.files ?? [];
  const hasExtraSkillFiles = skillFiles.some((f) => f.path.toLowerCase() !== "skill.md");
  const [openFilePath, setOpenFilePath] = useState<string | null>(null);
  // 展开态以「当前清单里仍存在的路径」为准：同一路由实例切到另一个技能（或预览重载）后，
  // 旧路径不在新清单里 → 自动收起，避免残留卡对错目标发请求。
  const openSkillFile =
    openFilePath && skillFiles.some((f) => f.path === openFilePath) ? openFilePath : null;
  const skillFile = useSkillFile(
    previewData
      ? marketMode
        ? { kind: "market", source: marketSource ?? "", skillDir: previewData.skillDir }
        : { kind: "installed", name, agent: DEFAULT_SKILL_AGENT, projectName }
      : null,
    openSkillFile,
  );
  // 市场态 meta 行：来源 + 全局作用域（无版本/作用域 toggle/检测——能力边界见 spec §3.5）。
  const marketSourceLabel = marketSource
    ? t("plugins.skillSource", { source: marketSource })
    : null;
  const scopeLabel = projectName
    ? t("plugins.scopeProjectValue", { name: projectName })
    : t("plugins.scopeGlobal");

  const uninstallSkill = () => {
    void confirm({
      cancelLabel: t("cancel"),
      confirmLabel: t("skills.uninstall"),
      message: t("skills.uninstallConfirmBody"),
      title: t("skills.uninstallConfirmTitle"),
      tone: "danger",
    }).then((ok) => {
      if (!ok) return;
      void uninstall
        .mutateAsync({ name, agent: DEFAULT_SKILL_AGENT })
        .then(() => back())
        .catch(() => {
          // 失败:error 行显示在按钮行下方,可重试。
        });
    });
  };
  const updateSkill = () => {
    void update.mutateAsync({ name, agent: DEFAULT_SKILL_AGENT }).catch(() => {
      // 失败保留 CTA 区（error 行），可重试。
    });
  };
  const toggleDisabled = () =>
    setDisabled.mutate({ name, agent: DEFAULT_SKILL_AGENT, disabled: !skillDisabled });

  /** SKILL.md 正文块（两态两端共用；前端 frontmatter 已由 MarkdownString 排除 name/description）。
   *  不带外层边距——容器由调用方给（桌面在限宽列内、移动在滚动区内），避免与内层内距叠加。 */
  const skillMdBody = previewLoading ? (
    <LoadingBlock className="py-4" label={t("skills.previewLoading")} />
  ) : previewError ? (
    previewUnsupported ? (
      <p className="rounded-input border border-sep bg-elevated px-3 py-2 text-footnote text-ink-2">
        {t("skills.previewUnsupported")}
      </p>
    ) : (
      <p className="rounded-input bg-error/10 px-3 py-2 text-footnote text-error">
        {previewError.message}
      </p>
    )
  ) : previewData ? (
    <div className="rounded-input border border-sep bg-elevated p-3">
      <MarkdownString frontmatterExclude={["name", "description"]} text={previewData.content} />
    </div>
  ) : null;

  /** 技能文件清单（多目录技能展示）：扁平行（mono 路径 + 大小），文本文件点开在列表下方
   *  内联预览（单文件互斥展开），二进制只报大小不可点（诚实能力边界）。 */
  const skillFilesBody = hasExtraSkillFiles ? (
    <>
      <ListGroup className="mx-0" variant="grouped">
        {skillFiles.map((file) => {
          const text = isSkillTextPath(file.path);
          const expanded = openSkillFile === file.path;
          return (
            <ListRow
              key={file.path}
              aria-disabled={!text}
              chevron={text}
              mono
              selected={expanded}
              title={file.path}
              value={formatBytes(file.size)}
              onClick={text ? () => setOpenFilePath(expanded ? null : file.path) : undefined}
            />
          );
        })}
      </ListGroup>
      {openSkillFile ? (
        <div className="mt-2 rounded-input border border-sep bg-elevated p-3">
          {skillFile.isLoading ? (
            <LoadingBlock className="py-2" label={t("skills.previewLoading")} />
          ) : skillFile.error ? (
            <p className="text-footnote text-error">{skillFile.error.message}</p>
          ) : (
            <pre className="max-h-[320px] overflow-y-auto font-mono text-footnote whitespace-pre-wrap text-ink-1">
              {skillFile.data?.content}
            </pre>
          )}
        </div>
      ) : null}
    </>
  ) : null;

  const description = previewData?.description;

  if (isDesktop) {
    // 桌面 = 单滚动列（限宽 720 居中）：头部卡（名 + 状态 chip + meta）→ 描述 → 状态行 →
    // 动作行（更新 + 卸载并排 / 市场态安装）→ 开关卡（仅已装态）→ SKILL.md 段 + 正文卡。
    // 频次分组：身份/状态/动作 = 高频（顶部不滚出屏幕），配置开关次之，长正文最低。
    return (
      <div className="flex h-full min-h-0 flex-col" ref={setSwipeBackNode}>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[720px] px-5 pt-3 pb-8">
            <div className="rounded-card border border-sep bg-elevated px-4 py-3">
              <div className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-mono text-subhead font-semibold text-ink-1">
                  {name}
                </span>
                <span className="flex shrink-0 gap-2">
                  {hasUpdate ? <span className="dchip up">{t("skills.hasUpdate")}</span> : null}
                  {skillEntry && !marketMode ? (
                    <span
                      className={cn(
                        "dchip",
                        skillDisabled
                          ? "bg-tint-orange text-warning-text"
                          : "bg-tint-green text-success-text",
                      )}
                    >
                      {skillDisabled ? t("plugins.disabledChip") : t("plugins.enabledToggle")}
                    </span>
                  ) : null}
                </span>
              </div>
              <div className="mt-1.5 text-footnote text-ink-2">
                {(marketMode ? [marketSourceLabel] : [sourceLabel])
                  .concat([scopeLabel])
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            </div>

            {description ? (
              <p className="mt-3 px-0.5 text-footnote text-ink-1">{description}</p>
            ) : null}

            {marketMode ? null : (
              <div className="mt-2 text-caption text-ink-2">
                {!projectName &&
                !hasUpdate &&
                !update.isPending &&
                !update.isSuccess &&
                !update.error
                  ? updates.isFetching
                    ? t("skills.checking")
                    : updates.error
                      ? null
                      : updates.data
                        ? t("skills.upToDate")
                        : null
                  : null}
              </div>
            )}
            {!marketMode && updates.error && !hasUpdate ? (
              <p className="mt-2 break-all rounded-input bg-error/10 px-3 py-2 text-footnote text-error">
                {updates.error.message}
              </p>
            ) : null}

            <div className="mt-3 flex items-stretch gap-2">
              {marketMode ? (
                <button
                  className="cta m-0 min-w-0 flex-1"
                  disabled={install.isPending}
                  onClick={() => setInstallOpen(true)}
                  type="button"
                >
                  {install.isPending ? t("skills.installing") : t("skills.install")}
                </button>
              ) : (
                <>
                  {showUpdateCta ? (
                    update.isSuccess && !hasUpdate ? (
                      <div className="ctanote m-0 flex min-w-0 flex-1 items-center justify-center">
                        {t("skills.updatedDone")}
                      </div>
                    ) : (
                      <button
                        className="cta m-0 min-w-0 flex-1"
                        disabled={update.isPending}
                        onClick={updateSkill}
                        type="button"
                      >
                        {update.isPending ? t("skills.updating") : t("skills.update")}
                      </button>
                    )
                  ) : null}
                  <button
                    className="rm m-0 min-w-0 flex-1 cursor-pointer"
                    disabled={uninstall.isPending}
                    onClick={uninstallSkill}
                    type="button"
                  >
                    {t("skills.uninstall")}…
                  </button>
                </>
              )}
            </div>
            {marketMode ? null : showUpdateCta ? (
              update.error ? (
                <p className="mt-2 rounded-input bg-error/10 px-3 py-2 text-footnote text-error">
                  {update.error.message}
                </p>
              ) : update.isSuccess && !hasUpdate ? null : (
                <div className="ctanote">{t("skills.updateNote")}</div>
              )
            ) : null}
            {marketMode ? (
              <p className="mt-2 text-center text-footnote text-ink-2">
                {t("skills.installConfirmBody")}
              </p>
            ) : (
              <div className="rmnote">{t("skills.uninstallNote")}</div>
            )}
            {!marketMode && uninstall.error ? (
              <p className="mt-2 rounded-input bg-error/10 px-3 py-2 text-footnote text-error">
                {uninstall.error.message}
              </p>
            ) : null}

            {marketMode ? null : (
              <ListGroup className="mx-0" variant="grouped">
                <button
                  aria-checked={!skillDisabled}
                  className="setrow w-full cursor-pointer text-left disabled:cursor-default disabled:opacity-60"
                  disabled={setDisabled.isPending}
                  onClick={toggleDisabled}
                  role="switch"
                  type="button"
                >
                  <span className="tx">
                    <span className="tt">{t("plugins.enabledToggle")}</span>
                    <span className="st">{t("plugins.enabledToggleNote")}</span>
                  </span>
                  <span className={toggleSwitchTrackClasses(!skillDisabled)}>
                    <span className={toggleSwitchKnobClasses(!skillDisabled)} />
                  </span>
                </button>
              </ListGroup>
            )}
            {!marketMode && setDisabled.error ? (
              <p className="mt-2 rounded-input bg-error/10 px-3 py-2 text-footnote text-error">
                {setDisabled.error.message}
              </p>
            ) : null}

            {/* 桌面段标题走 SectionTitle（15/600 桌面档 + 24/8 节奏）；px-0 让位给列的
                px-5 单层内距（design review 2026-12-12：原 .sect 13/400 反而低移动一档）。 */}
            <SectionTitle className="px-0">{t("skills.skillMdSection")}</SectionTitle>
            {skillMdBody}
            {hasExtraSkillFiles ? (
              <>
                <SectionTitle className="px-0">{t("skills.filesSection")}</SectionTitle>
                {skillFilesBody}
              </>
            ) : null}
          </div>
        </div>
        {installOpen && marketMode ? (
          <InstallAuditSheet
            entry={{ name, source: marketSource ?? "" }}
            error={install.error ? install.error.message : null}
            installing={install.isPending}
            onCancel={() => {
              install.reset();
              setInstallOpen(false);
            }}
            onConfirm={async () => {
              try {
                await install.mutateAsync({
                  source: marketSource ?? "",
                  skillId: marketId ?? name,
                  agent: DEFAULT_SKILL_AGENT,
                });
                setInstallOpen(false);
              } catch {
                // 失败保留 sheet（error 文案显示），用户可取消或重试。
              }
            }}
          />
        ) : null}
        {holder}
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col" ref={setSwipeBackNode}>
      <PluginNav backLabel={t("skills.installedTitle")} mono onBack={back} title={name} />
      {/* 固定头区（2026-11-12 用户反馈「更新/卸载按钮在底部要拉滚动条才能看到」，对齐
          Apple Store app 页范式）：状态（chip/元信息/检测结论）+ 动作（更新/卸载）不随
          内容滚动；ddesc/停用/SKILL.md 在下方滚动区。 */}
      <div className="flex-none pb-2">
        {/* name 已在 nav h1 单点展示（第七轮去重）；dtitle 仅在「有更新」时承载 chip。 */}
        {hasUpdate ? (
          <div className="dtitle">
            <span className="dchips">
              <span className="dchip up">{t("skills.hasUpdate")}</span>
            </span>
          </div>
        ) : null}
        <div className="dmeta">
          {(marketMode ? [marketSourceLabel] : [sourceLabel])
            .concat([scopeLabel])
            .filter(Boolean)
            .join(" · ")}
        </div>
        {/* 检测结论行（2026-11-12）：检查中 / 已是最新 / 检测失败——让用户知道「有没有
            更新」，更新 CTA 才有可解释的出现原因（有更新时 dtitle chip 已承载结论）。
            更新流程进行中/有结果时让位（code-review P2-1：成功后「已是最新」与
            「✓ 已更新到最新版本」两条同义信息长期同屏）。自动检测失败后可返回列表点
            「检查更新」重试，或重新进入详情（ref 守卫随挂载重置）。 */}
        {!projectName && !hasUpdate && !update.isPending && !update.isSuccess && !update.error ? (
          updates.isFetching ? (
            <p className="px-4 pb-1 text-caption text-ink-2">{t("skills.checking")}</p>
          ) : updates.error ? (
            <p className="mx-4 mb-1 break-all rounded-input bg-error/10 px-3 py-2 text-footnote text-error">
              {updates.error.message}
            </p>
          ) : updates.data ? (
            <p className="px-4 pb-1 text-caption text-ink-2">{t("skills.upToDate")}</p>
          ) : null
        ) : null}
        {/* 操作行（更新主钮 + 卸载描边钮并排；m-0/flex-1 utility 覆盖 components 层的
            全宽 margin——v2-primitives @layer components < utilities；rm 的 h-11+leading-42
            对齐 .cta 外盒 44——.rm 原显式 42 挡住 items-stretch 会差 2px 底缘，且 h-auto +
            leading-44 会把 border 加进 auto 高（实测 46），显式 44 + 行高 42 保持 .rm 的
            border 补偿居中关系）。更新 CTA 终态反馈（2026-11-12 用户报「更新中→变回来→
            不知道结果」）：isSuccess 常驻「✓ 已更新」直到离开本页；但 hasUpdate 再度变
            true 时（自动补检出新版本，reviewer P3）按钮必须回来——成功文案让位。失败保留
            按钮可重试 + error 行。停用中隐藏——服务端 update 守卫拒绝停用技能（防复活），
            CTA 出来也必败。 */}
        <div className="flex items-stretch gap-2 px-4 pt-3">
          {marketMode ? (
            // 市场态：唯一动作 = 安装（审计 sheet 单源信任说明）；无更新/停用/卸载。
            <button
              className="cta m-0 min-w-0 flex-1"
              disabled={install.isPending}
              onClick={() => setInstallOpen(true)}
              type="button"
            >
              {install.isPending ? t("skills.installing") : t("skills.install")}
            </button>
          ) : (
            <>
              {showUpdateCta ? (
                update.isSuccess && !hasUpdate ? (
                  <div className="ctanote m-0 flex min-w-0 flex-1 items-center justify-center">
                    {t("skills.updatedDone")}
                  </div>
                ) : (
                  <button
                    className="cta m-0 min-w-0 flex-1"
                    disabled={update.isPending}
                    onClick={updateSkill}
                    type="button"
                  >
                    {update.isPending ? t("skills.updating") : t("skills.update")}
                  </button>
                )
              ) : null}
              <button
                className="rm m-0 min-w-0 flex-1 cursor-pointer"
                disabled={uninstall.isPending}
                onClick={uninstallSkill}
                type="button"
              >
                {t("skills.uninstall")}…
              </button>
            </>
          )}
        </div>
        {marketMode ? (
          <div className="ctanote">{t("skills.installConfirmBody")}</div>
        ) : (
          <>
            {showUpdateCta ? (
              update.error ? (
                <p className="mx-4 mt-2 rounded-input bg-error/10 px-3 py-2 text-footnote text-error">
                  {update.error.message}
                </p>
              ) : update.isSuccess && !hasUpdate ? null : (
                <div className="ctanote">{t("skills.updateNote")}</div>
              )
            ) : null}
            <div className="rmnote">{t("skills.uninstallNote")}</div>
            {uninstall.error ? (
              <p className="mx-4 mt-2 rounded-input bg-error/10 px-3 py-2 text-footnote text-error">
                {uninstall.error.message}
              </p>
            ) : null}
          </>
        )}
      </div>
      {/* 滚动区：描述 / 已启用 toggle / SKILL.md 正文。 */}
      <div className="min-h-0 flex-1 overflow-y-auto pb-[max(16px,var(--shell-mobile-bottom-nav-space,0px))]">
        {description ? <div className="ddesc">{description}</div> : null}

        {/* 已启用 toggle（v1.4 批6，09b）：停用 = 保留文件与配置、停止注入（目录 rename 进停用区）。
            停用后详情页保留（文件未删），toggle 可再启用；停用中更新 CTA 隐藏（服务端守卫拒绝更新停用技能）。
            市场态（未安装）无开关语义不渲染。 */}
        {marketMode ? null : (
          <button
            aria-checked={!skillDisabled}
            className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-input px-4 py-1 text-left transition hover:bg-surface-inset/40 disabled:cursor-default disabled:opacity-60"
            disabled={setDisabled.isPending}
            onClick={toggleDisabled}
            role="switch"
            type="button"
          >
            <span className="min-w-0">
              {/* 行主标题 subhead 15 regular（2026-12-02 反馈③：text-sm 14 非 iOS 档 +
               600 过粗——iOS 列表行标题不加重，层次靠字号与颜色拉开）。 */}
              <span className="block text-subhead text-ink-1">{t("plugins.enabledToggle")}</span>
              {/* 行副标题 footnote 13（caption 12 升档贴 Apple 副标题）。 */}
              <span className="block text-footnote text-ink-2">
                {t("plugins.enabledToggleNote")}
              </span>
            </span>
            {/* on 态 = success 绿（对齐原型 12 toggle）；开关几何单源在 shell-primitives
              helper（UISwitch 51×31 实测档，redesign-v2 §6.24）。 */}
            <span className={toggleSwitchTrackClasses(!skillDisabled)}>
              <span className={toggleSwitchKnobClasses(!skillDisabled)} />
            </span>
          </button>
        )}
        {!marketMode && setDisabled.error ? (
          <p className="mx-4 mt-2 rounded-input bg-error/10 px-3 py-2 text-footnote text-error">
            {setDisabled.error.message}
          </p>
        ) : null}

        {/* SKILL.md 正文（有据扩展：本地只读预览，原型 12 无此段）。plain = 文件名事实
            不做 uppercase（review P2-1）。 */}
        <div className="dsect plain">
          <span>{t("skills.skillMdSection")}</span>
        </div>
        <div className="mx-4 mb-2">{skillMdBody}</div>
        {hasExtraSkillFiles ? (
          <>
            <div className="dsect plain">
              <span>{t("skills.filesSection")}</span>
            </div>
            <div className="mx-4 mb-2">{skillFilesBody}</div>
          </>
        ) : null}
      </div>
      {installOpen && marketMode ? (
        <InstallAuditSheet
          entry={{ name, source: marketSource ?? "" }}
          error={install.error ? install.error.message : null}
          installing={install.isPending}
          onCancel={() => {
            install.reset();
            setInstallOpen(false);
          }}
          onConfirm={async () => {
            try {
              await install.mutateAsync({
                source: marketSource ?? "",
                skillId: marketId ?? name,
                agent: DEFAULT_SKILL_AGENT,
              });
              setInstallOpen(false);
            } catch {
              // 失败保留 sheet（error 文案显示），用户可取消或重试。
            }
          }}
        />
      ) : null}
      {holder}
    </div>
  );
}

/** MCP 类型文案（i18n 单一实现：09 副行 / 13 配置行 / 14 stabseg 三处共用）。 */
export function mcpTypeLabel(s: { type: McpServerType }, t: ReturnType<typeof useT>["t"]): string {
  if (s.type === "stdio") return t("mcp.typeStdio");
  if (s.type === "sse") return t("mcp.typeSse");
  return t("mcp.typeHttp");
}

/**
 * 13 MCP 服务器详情页（v2 M6，spec §3.5）：已装态 nav（‹ 插件 / mono 名）→ 配置段（cfg 键值行：
 * 类型/命令/URL/环境变量脱敏）→ 注入范围 → 启停 toggle → 移除 → 移除确认 Alert(spec §5:删除类
 * 确认走 useConfirm,不走 sheet)。
 *
 * 市场未装态（2026-12-11 反馈②，?marketRegistryName 非空）：meta（版本 · 官方 Registry 章）→
 * 描述 → 配置卡 → 必填变量 → 安装 CTA（审计浮层）。同名已安装直接落已装态（installed 加载窗按
 * 「已装可能」渲染骨架防闪变，同 MobileSkillDetail 市场态；安装成功 invalidate 自动翻回已装态）。
 *
 * 桌面档（mainPage）：不渲染内层 PluginNav（MainPageShell 已承担返回 + mono 名，防双头），
 * 主体走限宽 720 单滚动列（同 MobileSkillDetail）；市场态审计浮层 / 已装态确认 Alert 双端同源。
 *
 * 能力边界（§6.6 摊牌）：原型 13 的 stcard（● 已连接/重启/启动时间）与工具清单 trow 不画——
 * 后端不 connect、无运行时状态与工具列表（McpServerEntry 只有静态配置）。env 值脱敏回显
 *（原型编号③「密钥存服务器、脱敏回显」：•••• 不出真值）。编辑走桌面/后续（⋯ 菜单本页不画，
 * 原型编号③的「修改走编辑」入口无移动容器，记档）。
 */
export function MobileMcpDetail({
  marketRegistryName,
  name,
}: {
  /** 市场未装条目的 registry 全名（reverse-domain）。非空 = 市场入口（未装态预览 + 安装 CTA）。 */
  marketRegistryName?: string;
  name: string;
}) {
  const { t } = useT();
  const navigate = useNavigate();
  // 两个作用域都看：市场安装浮层可把条目装进「本项目」（workbenchLastProjectAtom，与这里
  // 同一单源）——只查 user scope 会让刚装的项目服务器仍显示安装 CTA（2026-12-12 记档项）。
  const [lastProject] = useAtom(workbenchLastProjectAtom);
  const userServers = useMcpServers("user");
  const projectServers = useMcpServers("project", lastProject || undefined);
  const userEntry = (userServers.data?.servers ?? []).find((s) => s.name === name);
  const projectEntry = lastProject
    ? (projectServers.data?.servers ?? []).find((s) => s.name === name)
    : undefined;
  const entry = userEntry ?? projectEntry;
  // 已装所在作用域决定停用/移除走哪套 API（同名两处都有时以全局为准，与已装列表口径一致）。
  // 无项目名绝不可传 ("project", undefined)——client 会回落 user 端点，等于把全局条目当项目条目改。
  const installedProject = userEntry ? undefined : projectEntry ? lastProject : undefined;
  const installedScope = installedProject ? "project" : "user";
  const removeServer = useRemoveMcpServer(installedScope, installedProject);
  const setMcpDisabled = useSetMcpDisabled(installedScope, installedProject);
  const { confirm, holder } = useConfirm();
  const [installOpen, setInstallOpen] = useState(false);

  // 两 scope 聚合的查询态（entry 已在场就不阻塞渲染配置）：无条目时任一 pending = 加载中。
  const listPending =
    !entry && (userServers.isPending || (Boolean(lastProject) && projectServers.isPending));
  // 只有 user scope 失败才否决「未装」判定（user 是全局真相面）；project 失败降级为「该 scope
  // 无条目」——workbench 记住的项目可能已被删除/改名（404），不能因此把市场预览锁成错误态。
  const listFailed = userServers.isError && !entry;
  // 市场态判定（同 MobileSkillDetail）：市场入口且两 scope 都未装同名服务器；installed 加载窗
  // 按「已装可能」渲染骨架，防市场卡点入已装服务器时先闪市场态再跳回。查询失败 ≠ 未装——
  // 不落市场态（同 MobileSkillDetail）。
  const installedResolving = Boolean(marketRegistryName) && listPending;
  const marketMode = Boolean(marketRegistryName) && !installedResolving && !entry && !listFailed;
  // 已装作用域行（项目作用域装进来的条目不能显示「全局」——与安装浮层的作用域单源）。
  const scopeLabel = installedProject
    ? t("mcp.scopeProjectValue", { name: installedProject })
    : t("mcp.scopeGlobalValue");
  // 已装判定窗过后仍是市场态才拉 registry 详情（已装态零请求）。
  const marketDetail = useMcpMarketDetail(marketMode ? marketRegistryName : undefined);
  const marketServer = marketDetail.data?.server;
  const installable = Boolean(
    marketServer && (marketServer.remote !== null || marketServer.package !== null),
  );
  // registry 必填变量名（安装审计浮层里输入；详情页只列名，不预填、不伪造默认值）。
  const requiredNames = marketServer
    ? [
        ...(marketServer.package?.requiredEnv ?? []).map((v) => v.name),
        ...(marketServer.remote?.requiredHeaders ?? []).map((h) => h.name),
      ]
    : [];
  // 市场态 meta（name 已在标题单点展示）：版本 · 官方 Registry 章。
  const marketMeta = marketServer
    ? [marketServer.version ? `v${marketServer.version}` : null, t("mcp.marketRegistryBadge")]
        .filter(Boolean)
        .join(" · ")
    : null;

  // back pop 优先（同 MobileSkillDetail）；深链直达无来路时 push /plugins 兜底。
  const backNav = useWorkbenchBack();
  const back = () => backNav(() => void navigate({ to: "/plugins" }));
  // iOS 边缘手势返回（design_spec §7.6）：push 深页整页热区，与 PluginNav back 同语义。
  const [swipeBackNode, setSwipeBackNode] = useState<HTMLDivElement | null>(null);
  useSwipeBack(swipeBackNode, back);
  // 桌面 /plugins/mcp/$（mainPage，spec §3.5）：不渲染内层 PluginNav（否则 MainPageShell 44 +
  // PluginNav 52 = 双层头 104px），主体走限宽单滚动列（720）。
  const isDesktop = useIsDesktopViewport();

  // 市场态安装审计浮层（双端同源；不可一键安装时 CTA disabled，浮层永不打开）。
  const installSheetNode =
    installOpen && marketServer ? (
      <McpInstallAuditSheet entry={marketServer} onCancel={() => setInstallOpen(false)} />
    ) : null;

  // —— 市场态主体（两端共用内容块；desktop 仅改容器边距 utility——`.cfg/.ddesc` 的 16px
  // 移动边距在限宽列内让位给 px-5，`.cta` 全宽 margin 让位给 flex 行）。 ——
  const renderMarketBody = (desktop: boolean) => {
    if (marketDetail.isLoading) {
      return <LoadingBlock className="px-4 py-4" label={t("mcp.loading")} />;
    }
    if (marketDetail.error) {
      return (
        <p
          className={`rounded-input bg-error/10 px-3 py-2 text-footnote text-error ${
            desktop ? "mx-0" : "mx-4 mt-2"
          }`}
        >
          {marketDetail.error.message}
        </p>
      );
    }
    if (!marketServer) return null;
    const cfgCls = desktop ? "cfg mx-0" : "cfg";
    return (
      <>
        {desktop ? (
          /* 身份卡（同桌面技能详情头部卡形制）：mono 名 + Registry 章 + 版本 meta。 */
          <div className="rounded-card border border-sep bg-elevated px-4 py-3">
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate font-mono text-subhead font-semibold text-ink-1">
                {name}
              </span>
              {/* .dchip 基类无底色（只有 .dchip.up 补色）——Registry 章补中性底
                  （同 sheet 版本 pill 档），否则渲染成裸文字（design review 2026-12-12）。 */}
              <span className="dchip bg-elevated2 text-ink-2">{t("mcp.marketRegistryBadge")}</span>
            </div>
            {marketServer.version ? (
              <div className="mt-1.5 text-footnote text-ink-2">v{marketServer.version}</div>
            ) : null}
          </div>
        ) : (
          <div className="dmeta">{marketMeta}</div>
        )}
        {marketServer.description ? (
          desktop ? (
            <p className="mt-3 px-0.5 text-footnote text-ink-1">{marketServer.description}</p>
          ) : (
            <div className="ddesc">{marketServer.description}</div>
          )
        ) : null}
        {desktop ? (
          <SectionTitle className="px-0">{t("mcp.detailConfig")}</SectionTitle>
        ) : (
          <div className="dsect">
            <span>{t("mcp.detailConfig")}</span>
          </div>
        )}
        <div className={cfgCls}>
          {marketServer.remote ? (
            <>
              <div className="krow">
                <span className="k">{t("mcp.type")}</span>
                <span className="v">{marketServer.remote.transport}</span>
              </div>
              <div className="krow">
                <span className="k">{t("mcp.url")}</span>
                <span className="v">{marketServer.remote.url}</span>
              </div>
            </>
          ) : marketServer.package ? (
            <div className="krow">
              <span className="k">{t("mcp.command")}</span>
              <span className="v">npx -y {marketServer.package.identifier}</span>
            </div>
          ) : null}
        </div>
        {requiredNames.length > 0 ? (
          <p className={`mt-2 text-footnote text-ink-2 ${desktop ? "" : "mx-4"}`}>
            {t("mcp.marketRequiredFields", { names: requiredNames.join(", ") })}
          </p>
        ) : null}
        <div className={desktop ? "mt-3 flex items-stretch gap-2" : undefined}>
          <button
            className={desktop ? "cta m-0 min-w-0 flex-1" : "cta"}
            disabled={!installable}
            onClick={() => setInstallOpen(true)}
            type="button"
          >
            {t("skills.install")}
          </button>
        </div>
        {/* 桌面列已有 px-5，说明行去掉自身 16px 横距以免与卡缘错位（design review 2026-12-12）。 */}
        <div className={desktop ? "ctanote mx-0" : "ctanote"}>
          {installable ? t("mcp.addConfirmBody") : t("plugins.mcpManualConfigNote")}
        </div>
      </>
    );
  };

  // —— 已装配置 krows（桌面/移动共用）——
  const installedConfigRows = entry ? (
    <>
      <div className="krow">
        <span className="k">{t("mcp.type")}</span>
        <span className="v">{mcpTypeLabel(entry, t)}</span>
      </div>
      {entry.command ? (
        <div className="krow">
          <span className="k">{t("mcp.command")}</span>
          <span className="v">{[entry.command, ...(entry.args ?? [])].join(" ")}</span>
        </div>
      ) : null}
      {entry.url ? (
        <div className="krow">
          <span className="k">{t("mcp.url")}</span>
          <span className="v">{entry.url}</span>
        </div>
      ) : null}
      {entry.env
        ? Object.keys(entry.env).map((key) => (
            <div className="krow" key={key}>
              <span className="k">{key}</span>
              <span className="v">{t("mcp.envMasked")}</span>
            </div>
          ))
        : null}
    </>
  ) : null;

  // 移除确认 Alert（spec §5：删除类确认走 useConfirm，双端同源）。
  const removeWithConfirm = () => {
    void confirm({
      cancelLabel: t("cancel"),
      confirmLabel: t("mcp.removeConfirmCta"),
      message: t("mcp.removeConfirmBody"),
      title: t("mcp.removeConfirmTitle"),
      tone: "danger",
    }).then((ok) => {
      if (!ok) return;
      void removeServer
        .mutateAsync(name)
        .then(() => back())
        .catch(() => {
          // 失败:error 行显示在 rmnote 下方,可重试。
        });
    });
  };

  if (isDesktop) {
    // 桌面 = 单滚动列（限宽 720 居中）：市场态（meta/描述/配置/CTA）或已装态（配置/范围/
    // 启停/移除）。频次分组同桌面技能详情：身份/动作高频在前，长配置次之。
    return (
      <div className="flex h-full min-h-0 flex-col" ref={setSwipeBackNode}>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[720px] px-5 pt-3 pb-8">
            {installedResolving ? (
              <LoadingBlock className="py-4" label={t("mcp.loading")} />
            ) : marketMode ? (
              renderMarketBody(true)
            ) : (
              <>
                {/* 身份卡：mono 名 + 状态章 + 注入范围 meta（同桌面技能详情头部卡形制）。 */}
                <div className="rounded-card border border-sep bg-elevated px-4 py-3">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate font-mono text-subhead font-semibold text-ink-1">
                      {name}
                    </span>
                    {entry ? (
                      <span
                        className={cn(
                          "dchip",
                          entry.disabled
                            ? "bg-tint-orange text-warning-text"
                            : "bg-tint-green text-success-text",
                        )}
                      >
                        {entry.disabled ? t("plugins.disabledChip") : t("plugins.enabledToggle")}
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-1.5 text-footnote text-ink-2">{scopeLabel}</div>
                </div>

                <SectionTitle className="px-0">{t("mcp.detailConfig")}</SectionTitle>
                {listPending ? (
                  <LoadingBlock className="py-4" label={t("mcp.loading")} />
                ) : listFailed ? (
                  <p className="rounded-input bg-error/10 px-3 py-2 text-footnote text-error">
                    {t("api.mcpListFailed")}
                  </p>
                ) : entry ? (
                  <div className="cfg mx-0">{installedConfigRows}</div>
                ) : (
                  <p className="text-caption text-ink-2">{t("mcp.empty")}</p>
                )}

                {entry ? (
                  <>
                    <ListGroup className="mx-0" variant="grouped">
                      <button
                        aria-checked={!entry.disabled}
                        className="setrow w-full cursor-pointer text-left disabled:cursor-default disabled:opacity-60"
                        disabled={setMcpDisabled.isPending}
                        onClick={() => setMcpDisabled.mutate({ name, disabled: !entry.disabled })}
                        role="switch"
                        type="button"
                      >
                        <span className="tx">
                          <span className="tt">{t("plugins.enabledToggle")}</span>
                          <span className="st">{t("plugins.enabledToggleNote")}</span>
                        </span>
                        <span className={toggleSwitchTrackClasses(!entry.disabled)}>
                          <span className={toggleSwitchKnobClasses(!entry.disabled)} />
                        </span>
                      </button>
                    </ListGroup>
                    {setMcpDisabled.error ? (
                      <p className="mt-2 rounded-input bg-error/10 px-3 py-2 text-footnote text-error">
                        {setMcpDisabled.error.message}
                      </p>
                    ) : null}

                    <button
                      className="rm m-0 cursor-pointer"
                      disabled={removeServer.isPending}
                      onClick={removeWithConfirm}
                      type="button"
                    >
                      {t("mcp.remove")}…
                    </button>
                    <div className="rmnote mx-0">{t("mcp.removeNote")}</div>
                    {removeServer.error ? (
                      <p className="mt-2 rounded-input bg-error/10 px-3 py-2 text-footnote text-error">
                        {removeServer.error.message}
                      </p>
                    ) : null}
                  </>
                ) : null}
              </>
            )}
          </div>
        </div>
        {installSheetNode}
        {holder}
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col" ref={setSwipeBackNode}>
      <PluginNav backLabel={t("plugins.title")} mono onBack={back} title={name} />
      <div className="min-h-0 flex-1 overflow-y-auto pb-[max(16px,var(--shell-mobile-bottom-nav-space,0px))]">
        {installedResolving ? (
          <LoadingBlock className="px-4 py-4" label={t("mcp.loading")} />
        ) : marketMode ? (
          renderMarketBody(false)
        ) : (
          <>
            <div className="dsect">
              <span>{t("mcp.detailConfig")}</span>
            </div>
            {listPending ? (
              // 详情层（§6.12o）单源 LoadingBlock，替换「…」残留（桌面 mainPage 复用本组件同愈）。
              <LoadingBlock className="px-4 py-4" label={t("mcp.loading")} />
            ) : listFailed ? (
              // 错误态（批 2 收敛）：原落「暂无服务器」伪空态（深链直达时失败被当成没配置）。
              <p className="mx-4 rounded-input bg-error/10 px-3 py-2 text-footnote text-error">
                {t("api.mcpListFailed")}
              </p>
            ) : entry ? (
              <div className="cfg">{installedConfigRows}</div>
            ) : (
              <p className="px-4 py-2 text-caption text-ink-2">{t("mcp.empty")}</p>
            )}

            <div className="dsect">
              <span>{t("mcp.detailScope")}</span>
            </div>
            <div className="scope">{scopeLabel}</div>

            {/* 已启用 toggle（v1.4 批6，09b）：停用 = CLI remove + stash 保留配置；启用 = 取回重加。
                无条目（深链指向不存在/仅 project 未知的服务器）不渲染动作——mutation 必须有
                真实 entry 支撑（同桌面分支的门控）。 */}
            {entry ? (
              <>
                <button
                  aria-checked={!entry.disabled}
                  className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-input px-4 py-1 text-left transition hover:bg-surface-inset/40 disabled:cursor-default disabled:opacity-60"
                  disabled={setMcpDisabled.isPending}
                  onClick={() => setMcpDisabled.mutate({ name, disabled: !entry.disabled })}
                  role="switch"
                  type="button"
                >
                  <span className="min-w-0">
                    {/* 行主标题 subhead 15 regular（2026-12-02 反馈③：text-sm 14 非 iOS 档 +
                       600 过粗——iOS 列表行标题不加重，层次靠字号与颜色拉开）。 */}
                    <span className="block text-subhead text-ink-1">
                      {t("plugins.enabledToggle")}
                    </span>
                    {/* 行副标题 footnote 13（caption 12 升档贴 Apple 副标题）。 */}
                    <span className="block text-footnote text-ink-2">
                      {t("plugins.enabledToggleNote")}
                    </span>
                  </span>
                  <span className={toggleSwitchTrackClasses(!entry.disabled, "primary")}>
                    <span className={toggleSwitchKnobClasses(!entry.disabled)} />
                  </span>
                </button>

                <button
                  className="rm cursor-pointer"
                  disabled={removeServer.isPending}
                  onClick={removeWithConfirm}
                  type="button"
                >
                  {t("mcp.remove")}…
                </button>
                <div className="rmnote">{t("mcp.removeNote")}</div>
                {removeServer.error ? (
                  <p className="mx-4 mt-2 rounded-input bg-error/10 px-3 py-2 text-footnote text-error">
                    {removeServer.error.message}
                  </p>
                ) : null}
              </>
            ) : null}
          </>
        )}
      </div>
      {installSheetNode}
      {holder}
    </div>
  );
}

/**
 * 14 添加 MCP 服务器（v2 M6，spec §3.5 编号①）：名称 → 传输类型 stabseg（stdio/sse/http
 * 三段，字段随类型切换）→ 命令/参数/环境变量（mono）或 URL → 作用域（只读，随入口 scope）→
 * 取消/添加。
 *
 * 容器按设备分流（2026-12-09 用户裁决：桌面底部 sheet「不太对劲，理应是 dialog」）：
 * 移动端 = glisse Sheet（长表单一屏流程合手）；桌面端 = glisse Modal（表单/面板语义，
 * footer 承载取消/添加，Modal 的 size 会传导内部控件——本表单字段是自绘 `.kfield` 不受影响）。
 * 字段本体双端同一份，提交/关闭/busy 守卫逻辑同源。
 *
 * 能力边界（§6.6 摊牌 + M6-b 记档）：原型主钮「添加并连接 ›」的自动连接与工具列举无后端面
 *（spawn 时 --mcp-config 注入，无独立 connect 生命周期）——按钮 = 「添加」，snote 说明真实
 * 生效时机（新会话加载）。安全面：snote 保留桌面 McpConfirmDialog 的信任警告（外部 MCP 可访问
 * 本机资源并执行命令），表单提交即确认（移动 sheet 一屏流程；桌面原为常驻表单才需二段确认，
 * 本容器按提交即确认对齐）。作用域由 09 入口 scope 决定（§3.5 作用域规则），表单内不切换。
 */
export function AddMcpServerDialog({
  open,
  onOpenChange,
  projectName,
  scope,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** project scope 时为项目名（写 <project>/.mcp.json）；undefined = user scope。 */
  projectName?: string;
  scope: "project" | "user";
}) {
  const { t } = useT();
  const isMobile = useIsMobile();
  const addServer = useAddMcpServer(scope, projectName);
  const [name, setName] = useState("");
  const [type, setType] = useState<McpServerType>("stdio");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [env, setEnv] = useState("");
  const [url, setUrl] = useState("");

  const buildDraft = (): AddMcpServerRequest | null => {
    const trimmedName = name.trim();
    if (!trimmedName) return null;
    if (type === "stdio") {
      const trimmedCommand = command.trim();
      if (!trimmedCommand) return null;
      const argList = args.split(/\s+/).filter(Boolean);
      const envMap = parseEnvLines(env);
      return {
        name: trimmedName,
        type,
        command: trimmedCommand,
        ...(argList.length ? { args: argList } : {}),
        ...(envMap ? { env: envMap } : {}),
      };
    }
    const trimmedUrl = url.trim();
    if (!trimmedUrl) return null;
    return { name: trimmedName, type, url: trimmedUrl };
  };

  const close = () => {
    setName("");
    setType("stdio");
    setCommand("");
    setArgs("");
    setEnv("");
    setUrl("");
    addServer.reset();
    onOpenChange(false);
  };

  const dismiss = (next: boolean) => {
    // busy 守卫：pending 中禁关（scrim/Esc/点外），防迟到 settle 的 error 残留到下次打开。
    if (!next && !addServer.isPending) close();
  };

  const submit = () => {
    const draft = buildDraft();
    if (!draft) return;
    void addServer
      .mutateAsync(draft)
      .then(() => close())
      .catch(() => {
        // 失败保留表单（error 文案显示在字段下方），用户可修正后重试。
      });
  };

  // 字段本体单源：双端容器共用（移动 sheet 的 body 自带内距，桌面 Modal.Body 自带滚动 +
  // 内距，都不在这里补容器级 padding）。
  const fields = (
    <>
      <div className="klabel">{t("mcp.name")}</div>
      <input
        aria-label={t("mcp.name")}
        className="kfield cursor-text"
        onChange={(event) => setName(event.target.value)}
        value={name}
      />

      <div className="klabel">{t("mcp.type")}</div>
      <div className="stabseg">
        {(["stdio", "sse", "http"] as const).map((ty) => (
          <button
            className={`cursor-pointer${type === ty ? " on" : ""}`}
            key={ty}
            onClick={() => setType(ty)}
            type="button"
          >
            {mcpTypeLabel({ type: ty }, t)}
          </button>
        ))}
      </div>

      {type === "stdio" ? (
        <>
          <div className="klabel">{t("mcp.command")}</div>
          <input
            aria-label={t("mcp.command")}
            className="kfield mono cursor-text"
            onChange={(event) => setCommand(event.target.value)}
            value={command}
          />
          <div className="klabel">{t("mcp.args")}</div>
          <input
            aria-label={t("mcp.args")}
            className="kfield mono plain cursor-text"
            onChange={(event) => setArgs(event.target.value)}
            value={args}
          />
          <div className="klabel">{t("mcp.env")}</div>
          <textarea
            aria-label={t("mcp.env")}
            className="kfield mono plain h-auto cursor-text items-start py-2"
            onChange={(event) => setEnv(event.target.value)}
            placeholder="KEY=value"
            rows={2}
            value={env}
          />
        </>
      ) : (
        <>
          <div className="klabel">{t("mcp.url")}</div>
          <input
            aria-label={t("mcp.url")}
            className="kfield mono plain cursor-text"
            onChange={(event) => setUrl(event.target.value)}
            value={url}
          />
        </>
      )}

      <div className="skrow">
        <span>{t("plugins.scopeField")}</span>
        <span className="v">
          {scope === "user"
            ? t("mcp.scopeGlobalValue")
            : t("mcp.scopeProjectValue", { name: projectName ?? "" })}
        </span>
      </div>

      {addServer.error ? (
        <p className="mt-2 rounded-input bg-error/10 px-3 py-2 text-footnote text-error">
          {addServer.error.message}
        </p>
      ) : null}
    </>
  );

  if (isMobile) {
    return (
      <MobileSheet onOpenChange={dismiss} open={open} title={t("mcp.addConfirmTitle")}>
        <div className="pb-2">
          {fields}
          <div className="kbtns">
            <button
              className="c cursor-pointer"
              disabled={addServer.isPending}
              onClick={close}
              type="button"
            >
              {t("cancel")}
            </button>
            <button
              className="p cursor-pointer"
              disabled={addServer.isPending || !buildDraft()}
              onClick={submit}
              type="button"
            >
              {addServer.isPending ? t("mcp.adding") : `${t("mcp.add")} ›`}
            </button>
          </div>
          <div className="snote">{t("mcp.addSheetNote")}</div>
        </div>
      </MobileSheet>
    );
  }

  return (
    <GlisseModal
      closeButton={false}
      footer={
        <>
          <Button onClick={close}>{t("cancel")}</Button>
          <Button
            disabled={addServer.isPending || !buildDraft()}
            onClick={submit}
            tint="var(--primary)"
            variant="filled"
          >
            {addServer.isPending ? t("mcp.adding") : `${t("mcp.add")} ›`}
          </Button>
        </>
      }
      onOpenChange={dismiss}
      open={open}
      title={t("mcp.addConfirmTitle")}
    >
      {fields}
      <div className="snote">{t("mcp.addSheetNote")}</div>
    </GlisseModal>
  );
}
