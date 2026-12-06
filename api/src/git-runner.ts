// 共享 git 子进程 runner（project-git-diff / project-git-write / checkpoint-service 三处消费）。
// argv 数组直传（无 shell 拼接），cwd 钉在 projectPath。裸 spawn 异常（git 缺失 / E2BIG）
// 统一转 GitRunnerError，由调用方包装成各自的错误码契约（两处 service 的既有行为不变）。
// env 选项合并 process.env（Bun.spawn 显式 env 是全量替换，checkpoint 捕获需要叠加
// GIT_INDEX_FILE / GIT_AUTHOR_* 而不丢父环境）。

export type GitCommandResult = {
  stdout: string;
  stderr: string;
  exitCode: number;
};

export type RunGitOptions = {
  /** 叠加在 process.env 之上的覆盖项（undefined 值会被剔除）。 */
  env?: Record<string, string | undefined>;
  /** 超时后 SIGKILL 并 reject（checkpoint 捕获的 5s 预算用）。 */
  timeoutMs?: number;
  /**
   * 超时杀整个进程组，并在独立会话里 spawn（无 controlling tty）。
   * `git push` 会派生 `git-remote-http(s)` 孙进程且继承管道——只 kill 直属 git 时读取侧
   * 仍被孙进程持有的 fd 阻塞，超时形同虚设、孙进程还变孤儿（security review H1）。
   * detached setsid 同时切断 `/dev/tty`，ssh 口令提示不会挂住（M4）。
   */
  killProcessGroup?: boolean;
};

export class GitRunnerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitRunnerError";
  }
}

export const gitArgv = (projectPath: string, args: string[]): string[] => {
  // `git -C ""` 实测会静默落到进程 cwd——空路径必须在入口拒掉，否则读写可能作用到
  // 意外仓库（checkpoint 的读路径不经过 isProjectWorktree 前置）。
  if (!projectPath) throw new GitRunnerError("git runner requires a project path");
  return ["git", "-C", projectPath, ...args];
};

/** 进程组 kill 的 SIGTERM→SIGKILL 升级宽限（与 cli-process 同值）。 */
const PROCESS_GROUP_KILL_GRACE_MS = 5_000;

/** 杀整个进程组：SIGTERM → 宽限后 SIGKILL；组已退出（ESRCH）静默。 */
function killProcessGroup(pgid: number): void {
  try {
    process.kill(-pgid, "SIGTERM");
  } catch {
    return;
  }
  const t = setTimeout(() => {
    try {
      process.kill(-pgid, "SIGKILL");
    } catch {
      // 组已退出
    }
  }, PROCESS_GROUP_KILL_GRACE_MS);
  t.unref();
}

export async function runGit(
  projectPath: string,
  args: string[],
  options: RunGitOptions = {},
): Promise<GitCommandResult> {
  const env = options.env
    ? Object.fromEntries(
        Object.entries({ ...process.env, ...options.env }).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      )
    : undefined;

  try {
    const proc = Bun.spawn({
      cmd: gitArgv(projectPath, args),
      stderr: "pipe",
      stdout: "pipe",
      // setsid：子进程成为新会话/进程组 leader（pid=pgid），且无 controlling tty。
      ...(options.killProcessGroup === true ? { detached: true } : {}),
      ...(env ? { env } : {}),
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    const readAll = Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]).then(([stdout, stderr, exitCode]) => ({ stdout, stderr, exitCode }));

    try {
      if (options.timeoutMs === undefined) return await readAll;

      // 超时以 race 结算，而不是等读取侧自然返回：进程组路径下孙进程可能仍持有管道 fd，
      // 只靠 SIGKILL 直属 git 时 `Response(proc.stdout).text()` 永不结算。
      const timedOut = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          if (options.killProcessGroup === true) killProcessGroup(proc.pid);
          // SIGKILL 而非默认 SIGTERM：git 的 SIGTERM handler 会走「尽量体面退出」路径，
          // 捕获链路要的是「超时即断」，否则预算形同虚设。
          else proc.kill("SIGKILL");
          reject(new GitRunnerError(`git timed out after ${options.timeoutMs}ms`));
        }, options.timeoutMs);
      });
      return await Promise.race([readAll, timedOut]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  } catch (error) {
    if (error instanceof GitRunnerError) throw error;
    throw new GitRunnerError(error instanceof Error ? error.message : String(error));
  }
}
