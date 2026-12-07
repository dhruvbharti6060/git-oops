import { git, repo, reflog, inProgress, short, subjectOf, branchExists, isCommit, worktreeMatches, GitError } from "./git.js";

/**
 * A plan is what `git oops` would do, shown to the user before anything runs.
 * @typedef {{ label: string, args: string[] }} Step
 * @typedef {{ what: string, when?: number, title: string, steps: Step[], notes?: string[], backup?: boolean }} Plan
 */

// ------------------------------------------------------------------ describing reflog entries

/** Turn a reflog subject into plain English. */
export function describe(subject) {
  let m;
  if ((m = subject.match(/^commit \(initial\): (.*)$/))) return { kind: "initial", text: `made the first commit "${m[1]}"` };
  if ((m = subject.match(/^commit \(amend\): (.*)$/))) return { kind: "amend", text: `amended the last commit ("${m[1]}")` };
  if ((m = subject.match(/^commit \(merge\): (.*)$/))) return { kind: "merge", text: `finished a merge ("${m[1]}")` };
  if ((m = subject.match(/^commit: (.*)$/))) return { kind: "commit", text: `committed "${m[1]}"` };
  if ((m = subject.match(/^merge (\S+): (.*)$/))) return { kind: "merge", text: `merged ${m[1]}${/Fast-forward/.test(m[2]) ? " (fast-forward)" : ""}` };
  if ((m = subject.match(/^pull( --rebase)?(?: \(finish\))?(?::|\s)/))) return { kind: "pull", text: `pulled${m[1] ? " with rebase" : ""}` };
  if (/^pull\b/.test(subject)) return { kind: "pull", text: "pulled" };
  if ((m = subject.match(/^rebase(?: -i)? \((finish|start|pick|continue|abort|reword|squash|fixup|edit)\)/))) return { kind: "rebase", text: m[1] === "start" ? "started a rebase" : "rebased" };
  if ((m = subject.match(/^reset: moving to (.*)$/))) return { kind: "reset", text: `reset to ${m[1].length === 40 ? short(m[1]) : m[1]}` };
  if ((m = subject.match(/^cherry-pick: (.*)$/))) return { kind: "cherry-pick", text: `cherry-picked "${m[1]}"` };
  if ((m = subject.match(/^revert: (.*)$/))) return { kind: "revert", text: `reverted ("${m[1]}")` };
  if ((m = subject.match(/^checkout: moving from (.+) to (.+)$/))) return { kind: "checkout", text: `switched from ${m[1]} to ${m[2]}`, from: m[1], to: m[2] };
  if ((m = subject.match(/^branch: Created from (.*)$/))) return { kind: "branch-created", text: `created the branch from ${m[1]}` };
  if ((m = subject.match(/^Branch: renamed (.*)$/))) return { kind: "rename", text: `renamed a branch (${m[1]})` };
  return { kind: "other", text: subject || "an unknown change" };
}

export function ago(unix, now = Date.now() / 1000) {
  const s = Math.max(0, Math.round(now - unix));
  if (!unix) return "";
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
  return new Date(unix * 1000).toISOString().slice(0, 10);
}

/** Move the current branch (or detached HEAD) to `target`, as safely as possible. */
function moveTo(target, cwd, { keepStaged = false } = {}) {
  if (keepStaged) {
    return { label: "Move back one step, keeping your changes staged so nothing is lost", args: ["reset", "--soft", target] };
  }
  if (worktreeMatches(target, cwd)) {
    // Files on disk already match the target (e.g. undoing a --soft/--mixed reset): only move the pointer and the index.
    return { label: `Move back to ${short(target)} ("${subjectOf(target, cwd)}"); your files already match it`, args: ["reset", "--mixed", "-q", target] };
  }
  // --keep refuses (instead of destroying work) if a file you've edited would be overwritten.
  return { label: `Move back to ${short(target)} ("${subjectOf(target, cwd)}"), keeping any uncommitted edits`, args: ["reset", "--keep", target] };
}

// ------------------------------------------------------------------ plans

/** `git oops`: undo the most recent thing. */
export function planLast(cwd) {
  const r = repo(cwd);
  const ip = inProgress(r.gitDir);
  if (ip) {
    return {
      what: `you're in the middle of ${ip.label} (probably stuck on conflicts)`,
      title: `Cancel ${ip.label} and go back to exactly how things were before it started`,
      steps: [{ label: `Abort ${ip.op}`, args: ip.abort }],
    };
  }

  const headLog = reflog("HEAD", { cwd, limit: 2 });
  if (!headLog.length) {
    throw new GitError("nothing to undo yet: this repository has no commits. To unstage files, run `git oops add`.");
  }
  const top = headLog[0];
  const d = describe(top.subject);

  if (d.kind === "checkout") {
    const back = d.from;
    const target = isCommit(back, cwd) ? back : null;
    if (!target) throw new GitError(`you switched from "${back}", which no longer exists. Try \`git oops branch\`.`);
    return {
      what: d.text,
      when: top.time,
      title: `Switch back to ${back}`,
      steps: [{ label: `Switch to ${back} (uncommitted edits come with you; git stops if they would conflict)`, args: ["checkout", back, "--"] }],
    };
  }

  if (r.branch) {
    const bl = reflog(`refs/heads/${r.branch}`, { cwd, limit: 2 });
    if (!bl.length) throw new GitError(`no history recorded for ${r.branch} yet.`);
    const act = describe(bl[0].subject);
    if (act.kind === "initial") {
      return {
        what: act.text,
        when: bl[0].time,
        title: "Un-commit the first commit, keeping all your files staged",
        steps: [{ label: `Remove the commit from ${r.branch} (files stay staged)`, args: ["update-ref", "-d", `refs/heads/${r.branch}`] }],
        backup: true,
      };
    }
    if (bl.length < 2) {
      throw new GitError(`${r.branch} hasn't changed since it was created, so there's nothing to undo on it. See \`git oops list\`.`);
    }
    const prev = bl[1].sha;
    const keepStaged = act.kind === "commit" || act.kind === "amend";
    const title = {
      commit: "Un-commit, keeping your changes staged",
      amend: "Restore the commit as it was before the amend, keeping the amended changes staged",
      merge: "Undo the merge",
      pull: "Undo the pull (your branch goes back to where it was before)",
      rebase: "Undo the rebase (your branch goes back to where it was before)",
      reset: "Undo the reset",
      "cherry-pick": "Remove the cherry-picked commit",
      revert: "Remove the revert commit",
    }[act.kind] ?? `Go back to before: ${act.text}`;
    return {
      what: `${act.text} on ${r.branch}`,
      when: bl[0].time,
      title,
      steps: [moveTo(prev, cwd, { keepStaged })],
      backup: true,
      notes: act.kind === "pull" || act.kind === "merge" ? ["Nothing on the remote is changed."] : undefined,
    };
  }

  // Detached HEAD
  if (headLog.length < 2) throw new GitError("nothing to undo.");
  return {
    what: `${d.text} (detached HEAD)`,
    when: top.time,
    title: `Go back to before: ${d.text}`,
    steps: [moveTo(headLog[1].sha, cwd, { keepStaged: d.kind === "commit" || d.kind === "amend" })],
    backup: true,
  };
}

/** `git oops list`: recent actions, newest first. */
export function history(cwd, limit = 15) {
  return reflog("HEAD", { cwd, limit: limit + 1 }).slice(0, limit).map((e) => ({ n: e.index + 1, sha: e.sha, time: e.time, ...describe(e.subject) }));
}

/** `git oops to <n>`: go back to before action n in `git oops list`. */
export function planTo(cwd, n) {
  const r = repo(cwd);
  if (!Number.isInteger(n) || n < 1) throw new GitError("give the number of an action from `git oops list`, e.g. `git oops to 3`.");
  const log = reflog("HEAD", { cwd, limit: n + 1 });
  if (log.length < n + 1) throw new GitError(`there are only ${Math.max(0, log.length - 1)} undoable actions in the history.`);
  const span = log.slice(0, n).map((e) => describe(e.subject));
  if (span.some((x) => x.kind === "checkout")) {
    throw new GitError("that range includes switching branches, so it can't be undone in one go. Undo one step at a time with `git oops`.");
  }
  const target = log[n].sha;
  return {
    what: span.map((x) => x.text).reverse().join(", then "),
    when: log[0].time,
    title: `Undo the last ${n} action${n === 1 ? "" : "s"}${r.branch ? ` on ${r.branch}` : ""}`,
    steps: [moveTo(target, cwd)],
    backup: true,
  };
}

/** `git oops add [paths]`: unstage. */
export function planUnstage(cwd, paths) {
  const r = repo(cwd);
  const staged = git(["diff", "--cached", "--name-only", "--", ...(paths.length ? paths : ["."])], { cwd });
  if (!staged) throw new GitError("nothing is staged" + (paths.length ? " for those paths." : "."));
  const files = staged.split("\n");
  const args = r.head ? ["restore", "--staged", "--", ...(paths.length ? paths : ["."])] : ["rm", "--cached", "-r", "-q", "--", ...(paths.length ? paths : ["."])];
  return {
    what: `staged ${files.length} file${files.length === 1 ? "" : "s"} (${files.slice(0, 3).join(", ")}${files.length > 3 ? ", …" : ""})`,
    title: "Unstage them; your edits stay in the files",
    steps: [{ label: "Unstage", args }],
  };
}

// ------------------------------------------------------------------ recovering things

/** Branches you were on that no longer exist, with the commit they last pointed to. */
export function deletedBranches(cwd, limit = 2000) {
  const log = reflog("HEAD", { cwd, limit });
  const seen = new Map();
  for (let i = 0; i < log.length; i++) {
    const d = describe(log[i].subject);
    if (d.kind !== "checkout") continue;
    const name = d.from;
    if (seen.has(name) || /^[0-9a-f]{7,40}$/.test(name) || name === "HEAD") continue;
    // The entry below this one is HEAD just before leaving `name`, i.e. the branch tip at that moment.
    const tip = log[i + 1]?.sha;
    if (tip) seen.set(name, { name, sha: tip, time: log[i].time });
  }
  return [...seen.values()].filter((b) => !branchExists(b.name, cwd)).map((b) => ({ ...b, subject: subjectOf(b.sha, cwd) }));
}

export function planRestoreBranch(cwd, name, sha) {
  if (branchExists(name, cwd)) throw new GitError(`a branch called ${name} already exists.`);
  return {
    what: `deleted the branch ${name}`,
    title: `Recreate ${name} at ${short(sha)} ("${subjectOf(sha, cwd)}")`,
    steps: [{ label: `Create branch ${name}`, args: ["branch", name, sha] }],
  };
}

/** Commits no branch, tag or reflog points to any more (lost commits, dropped stashes). */
export function unreachable(cwd) {
  const out = git(["fsck", "--unreachable", "--no-reflogs", "--no-progress"], { cwd, allowFail: true }) ?? "";
  const shas = out.split("\n").map((l) => l.match(/^unreachable commit ([0-9a-f]{40})$/)?.[1]).filter(Boolean);
  const inStashList = new Set((git(["stash", "list", "--format=%H"], { cwd, allowFail: true }) ?? "").split("\n").filter(Boolean));
  shas.splice(0, shas.length, ...shas.filter((s) => !inStashList.has(s)));
  if (!shas.length) return [];
  const info = git(["log", "--no-walk=unsorted", "--date=unix", "--format=%H%x1f%P%x1f%ad%x1f%s", ...shas], { cwd });
  return info
    .split("\n")
    .map((l) => {
      const [sha, parents, time, subject] = l.split("\x1f");
      const p = parents ? parents.split(" ") : [];
      const stash = p.length >= 2 && /^(WIP on |On |index on |untracked files on )/.test(subject);
      return { sha, time: Number(time), subject, stash, parents: p.length };
    })
    .filter((c) => !/^(index on |untracked files on )/.test(c.subject)) // internal parts of a stash
    .sort((a, b) => b.time - a.time);
}

export function planRestoreStash(cwd, c) {
  return {
    what: `dropped a stash ("${c.subject}")`,
    title: "Put it back in your stash list",
    steps: [{ label: "Restore to stash list (then use `git stash apply`)", args: ["stash", "store", "-m", `recovered: ${c.subject}`, c.sha] }],
  };
}

export function planRestoreCommit(cwd, c, branch) {
  if (branchExists(branch, cwd)) throw new GitError(`a branch called ${branch} already exists; pick another name with --branch.`);
  return {
    what: `lost the commit "${c.subject}"`,
    title: `Save it on a new branch ${branch}`,
    steps: [{ label: `Create branch ${branch} at ${short(c.sha)}`, args: ["branch", branch, c.sha] }],
  };
}

/** `git oops push`: explain how to undo the last push (never pushes by itself). */
export function pushAdvice(cwd) {
  const r = repo(cwd);
  if (!r.branch) throw new GitError("you're not on a branch.");
  const upstream = git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"], { cwd, allowFail: true });
  if (!upstream) throw new GitError(`${r.branch} has no upstream branch, so it hasn't been pushed.`);
  const [remote, ...rest] = upstream.split("/");
  const remoteBranch = rest.join("/");
  const log = reflog(`refs/remotes/${upstream}`, { cwd, limit: 20 });
  const pushIdx = log.findIndex((e) => /^update by push/.test(e.subject));
  if (pushIdx === -1 || !log[pushIdx + 1]) {
    throw new GitError(`no push to ${upstream} is recorded in this clone, so I can't tell what it changed.`);
  }
  const after = log[pushIdx].sha;
  const before = log[pushIdx + 1].sha;
  const commits = git(["log", "--format=%h %s", `${before}..${after}`], { cwd, allowFail: true }) ?? "";
  return { upstream, remote, remoteBranch, before, after, commits: commits ? commits.split("\n") : [], when: log[pushIdx].time };
}

/** Run a plan's steps, saving a backup ref first. */
export function execute(plan, cwd) {
  let backup = null;
  if (plan.backup) {
    const head = git(["rev-parse", "-q", "--verify", "HEAD"], { cwd, allowFail: true });
    if (head) {
      backup = `refs/oops/${Math.floor(Date.now() / 1000)}`;
      git(["update-ref", "-m", "git-oops backup", backup, head], { cwd });
    }
  }
  for (const s of plan.steps) git(s.args, { cwd });
  return { backup };
}
