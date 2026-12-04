// v2 表单原语单源（设置二级换代 2026-10-11 拍板，2026-10-12 自 settings-dialog 抽出：
// 终端 ⚙ 面板 Apple 换代要复用同一档——类串散写两处必然漂移）。原型缺位部分按 Apple
// Settings 语言 + token 自行设计，消费方：settings-dialog / quick-keys-editor /
// quick-commands-tab。
//
// 圆角严格按语义档走（design_spec §7.8：input 14 / pill 999 按钮），不用数字档
// `rounded-md` 之类——数字档是重映射的中间产物，角色一多就对不上（2026-12-04 真机反馈
// 「保存钮圆角不符合 token」）。

// 输入框：elevated2 内嵌面 + sep-strong 描边 + radius.input（14，表单字段档）。
export const settingsInputClasses =
  "w-full rounded-input border border-sep-strong bg-elevated2 px-3 py-2 text-sm text-ink-1 placeholder:text-ink-2 transition focus:border-primary focus:outline-none";

// 卡内裸输入（2026-12-04 真机反馈：编辑器换「底 + 白卡 + 内容」后拍板透明无边框——
// 白卡即输入面，iOS 添加账户分组表单同款）。字号随行档继承（.setrow 17 / 桌面 13）；
// placeholder 用 ink-3 弱化（输入值 ink-1 区分）；无框无底，focus 指示 = 光标本身。
export const settingsBareInputClasses =
  "w-full bg-transparent p-0 text-ink-1 outline-none placeholder:text-ink-3";

// 主色实心钮（保存）：bg-primary + on-accent 文字 + 按压 scale（移动动效批统一契约）。
export const settingsPrimaryButtonClasses =
  "cursor-pointer rounded-pill bg-primary px-4 py-1.5 text-footnote font-semibold text-on-accent transition-[scale,background-color,opacity] active:scale-[0.98] disabled:cursor-default disabled:opacity-40";

// 全宽主色实心钮（推入页表单主操作，2026-12-04 真机反馈：预设编辑页动作区重排）：
// 44px 触摸行 + text-body，移动/桌面同形；删除等破坏性行动作独占一组放最底。
export const settingsPrimaryBlockButtonClasses =
  "h-11 w-full cursor-pointer rounded-pill bg-primary text-body font-semibold text-on-accent transition-[scale,background-color,opacity] active:scale-[0.98] disabled:cursor-default disabled:opacity-40";

// 次级面钮（测试连接）：elevated2 内嵌面实感，弱于主钮一档。
export const settingsGhostButtonClasses =
  "cursor-pointer rounded-pill border border-sep-strong bg-elevated2 px-3 py-1.5 text-footnote text-ink-1 transition-[scale,background-color] active:scale-[0.98] disabled:cursor-default disabled:opacity-40";

// 文字钮（取消）：无面 muted 文字 + hover 淡底。
export const settingsTextButtonClasses =
  "cursor-pointer rounded-pill px-3 py-1.5 text-footnote text-ink-2 transition-[scale,background-color] hover:bg-ink-1/5 active:scale-[0.98]";

/** 行内副文本（12px ink-2）——值行/开关行/输入行的 hint 与 sgroup 脚注共用档。 */
export const settingsHintClasses = "mt-0.5 block text-caption leading-5 text-ink-2";
