// pi-packages-worker.ts — 独立的 pi 扩展包安装/卸载子进程（安全隔离边界）。
//
// **为什么单独一个进程**：pi SDK 的 DefaultPackageManager 用 `process.env` 原样作为
// `npm install` 的 env（dist/core/package-manager.js `spawnCommand`），且 npm 会执行包的
// lifecycle 脚本。若在 API 主进程里直接调用，第三方包的 postinstall 能读到
// APP_PASSWORD / provider key / token（security review P1）。父进程用 piSpawnEnv() 白名单
// 起本 worker → npm 及其子进程只见基础运行面（PATH/HOME/代理/locale），看不到任何密钥。
//
// 协议：argv = [kind, source]，kind ∈ install | remove；结果以一行
// `__PI_PKG_RESULT__ {"ok":true|false}` 写 stdout（成功/未配置；失败走非 0 退出码 +
// stderr）。npm 自身的输出（stdio inherit → 本进程 stdout）可能与 SDK 日志混入 stdout，
// 所以父进程按 marker 取最后一行解析。

import { homedir } from "node:os";
import { join } from "node:path";
import { DefaultPackageManager, SettingsManager } from "@earendil-works/pi-coding-agent";

const RESULT_MARKER = "__PI_PKG_RESULT__";

const finish = async (ok: boolean): Promise<never> => {
  await Bun.write(Bun.stdout, `${RESULT_MARKER} ${JSON.stringify({ ok })}\n`);
  process.exit(0);
};

const [kind, source] = process.argv.slice(2);
if (!source) {
  console.error("missing source argument");
  process.exit(64);
}

const agentDir =
  process.env.PI_CODING_AGENT_DIR ??
  process.env.AGENTS_REMOTE_PI_AGENT_DIR ??
  join(homedir(), ".pi", "agent");
const settingsManager = SettingsManager.create(agentDir, agentDir);
const manager = new DefaultPackageManager({ cwd: agentDir, agentDir, settingsManager });

try {
  if (kind === "install") {
    await manager.installAndPersist(source);
    await finish(true);
  } else if (kind === "remove") {
    // removeAndPersist 返回 false = 配置里没有该包（不 spawn npm）。
    await finish(await manager.removeAndPersist(source));
  } else {
    console.error(`unknown operation: ${kind}`);
    process.exit(64);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
