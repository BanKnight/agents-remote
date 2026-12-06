import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitRunnerError, gitArgv, runGit } from "./git-runner";

// 进程组模式的回归（security review H1）：`git push` 派生的孙进程会继承管道 fd，
// 只 kill 直属 git 时读取侧仍阻塞 → 超时形同虚设。race 结算 + 组杀必须让调用方
// 在预算内拿到错误，而不是被孙进程拖住。

const git = async (dir: string, args: string[]) => {
  const proc = Bun.spawn({ cmd: ["git", "-C", dir, ...args], stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, exitCode };
};

test("gitArgv refuses an empty project path", () => {
  expect(() => gitArgv("", ["status"])).toThrow(GitRunnerError);
});

test("runGit returns stdout/stderr/exitCode for a normal command", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agents-remote-git-runner-"));
  try {
    await git(dir, ["init", "-q"]);
    const result = await runGit(dir, ["rev-parse", "--is-inside-work-tree"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe("true");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("runGit settles at the timeout even when a grandchild holds the pipe", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agents-remote-git-runner-"));
  try {
    await git(dir, ["init", "-q"]);
    await git(dir, [
      "-c",
      "user.email=a@b",
      "-c",
      "user.name=a",
      "commit",
      "-q",
      "--allow-empty",
      "-m",
      "i",
    ]);
    // ext:: 传输：git 派生孙进程 `sleep 30` 并等它——与 git push → git-remote-http 的
    // 「孙进程继承管道、父进程等它」形状同构。
    await git(dir, ["remote", "add", "origin", "ext::sleep 30"]);

    const startedAt = Date.now();
    let error: unknown;
    try {
      await runGit(
        dir,
        ["-c", "protocol.ext.allow=always", "push", "origin", "HEAD:refs/heads/x"],
        {
          timeoutMs: 300,
          killProcessGroup: true,
        },
      );
    } catch (caught) {
      error = caught;
    }
    const elapsed = Date.now() - startedAt;

    expect(error).toBeInstanceOf(GitRunnerError);
    // 300ms 预算 + 调度余量；孙进程持管道时旧实现会挂到 sleep 结束（30s）。
    expect(elapsed).toBeLessThan(5_000);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
