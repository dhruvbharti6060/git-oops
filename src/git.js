import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

export class GitError extends Error {
  constructor(message, stderr = "") {
    super(message);
    this.name = "GitError";
    this.stderr = stderr;
  }
}

/** Run git and return trimmed stdout. Throws GitError with git's own message on failure. */
export function git(args, { cwd = process.cwd(), allowFail = false, input } = {}) {
  try {
    return execFileSync("git", args, {
      cwd,
      input,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
    }).replace(/\s+$/, "");
  } catch (e) {
    if (allowFail) return null;
    const stderr = String(e.stderr || "").trim();
    throw new GitError(stderr.split("\n").filter(Boolean).pop() || `git ${args[0]} failed`, stderr);
  }
}

/** Basic facts about the repository in `cwd`. */
export function repo(cwd = process.cwd()) {
  const gitDir = git(["rev-parse", "--absolute-git-dir"], { cwd, allowFail: true });
  if (!gitDir) throw new GitError("not inside a git repository");
  const top = git(["rev-parse", "--show-toplevel"], { cwd, allowFail: true }) ?? cwd;
  const branch = git(["symbolic-ref", "--short", "-q", "HEAD"], { cwd, allowFail: true }) || null;
  const head = git(["rev-parse", "-q", "--verify", "HEAD^{commit}"], { cwd, allowFail: true }) || null;
  return { cwd, gitDir, top, branch, head };
}

/**
 * Read a reflog, newest first.
 * @returns {{ sha: string, time: number, subject: string, index: number }[]}
 */
export function reflog(ref, { cwd, limit = 50 } = {}) {
  const out = git(["reflog", "show", "--date=unix", "--format=%H%x1f%gd%x1f%gs", `-n${limit}`, ref, "--"], { cwd, allowFail: true });
  if (!out) return [];
  return out.split("\n").map((line, index) => {
    const [sha, selector, subject] = line.split("\x1f");
    const t = Number((selector.match(/@\{(\d+)\}$/) ?? [])[1]);
    return { sha, time: Number.isFinite(t) ? t : 0, subject: subject ?? "", index };
  });
}

/** Operation that git has paused in the middle of (conflicts etc.), if any. */
export function inProgress(gitDir) {
  const has = (p) => existsSync(join(gitDir, p));
  if (has("rebase-apply/applying")) return { op: "am", label: "applying patches (git am)", abort: ["am", "--abort"] };
  if (has("rebase-merge") || has("rebase-apply")) return { op: "rebase", label: "a rebase", abort: ["rebase", "--abort"] };
  if (has("MERGE_HEAD")) return { op: "merge", label: "a merge", abort: ["merge", "--abort"] };
  if (has("CHERRY_PICK_HEAD")) return { op: "cherry-pick", label: "a cherry-pick", abort: ["cherry-pick", "--abort"] };
  if (has("REVERT_HEAD")) return { op: "revert", label: "a revert", abort: ["revert", "--abort"] };
  if (has("BISECT_LOG")) return { op: "bisect", label: "a bisect", abort: ["bisect", "reset"] };
  return null;
}

export function short(sha) {
  return sha ? sha.slice(0, 7) : "(none)";
}

export function subjectOf(sha, cwd) {
  return git(["log", "-1", "--format=%s", sha], { cwd, allowFail: true }) ?? "";
}

export function branchExists(name, cwd) {
  return git(["show-ref", "--verify", "-q", `refs/heads/${name}`], { cwd, allowFail: true }) !== null;
}

export function isCommit(ref, cwd) {
  return git(["rev-parse", "-q", "--verify", `${ref}^{commit}`], { cwd, allowFail: true }) !== null;
}

/** True when the working tree's tracked files are identical to `sha`. */
export function worktreeMatches(sha, cwd) {
  return git(["diff", "--quiet", sha, "--"], { cwd, allowFail: true }) !== null;
}

export function hasUncommitted(cwd) {
  return git(["status", "--porcelain", "--untracked-files=no"], { cwd }) !== "";
}
