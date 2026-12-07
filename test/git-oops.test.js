import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe as describeEntry } from "../src/plans.js";

const BIN = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "git-oops.js");
const ENV = {
  ...process.env,
  NO_COLOR: "1",
  GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@t",
  GIT_CONFIG_GLOBAL: join(tmpdir(), "git-oops-test-gitconfig"), GIT_CONFIG_NOSYSTEM: "1",
};
writeFileSync(ENV.GIT_CONFIG_GLOBAL, "[init]\n\tdefaultBranch = main\n[core]\n\tautocrlf = false\n[advice]\n\tdetachedHead = false\n");

function newRepo() {
  const dir = mkdtempSync(join(tmpdir(), "git-oops-"));
  g(dir, "init", "-q");
  return dir;
}
function g(cwd, ...args) {
  return execFileSync("git", args, { cwd, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}
function oops(cwd, ...args) {
  return spawnSync(process.execPath, [BIN, ...args], { cwd, env: ENV, encoding: "utf8" });
}
function commit(cwd, file, content, msg) {
  writeFileSync(join(cwd, file), content);
  g(cwd, "add", file);
  g(cwd, "commit", "-q", "-m", msg);
  return g(cwd, "rev-parse", "HEAD");
}
const head = (cwd) => g(cwd, "rev-parse", "HEAD");
const status = (cwd) => g(cwd, "status", "--porcelain");
const read = (cwd, f) => readFileSync(join(cwd, f), "utf8");

test("undo a commit keeps the changes staged, and running again redoes it", () => {
  const r = newRepo();
  const c1 = commit(r, "a.txt", "1", "first");
  const c2 = commit(r, "a.txt", "2", "second");
  let res = oops(r, "-y");
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /committed "second"/);
  assert.equal(head(r), c1);
  assert.equal(status(r), "M  a.txt");
  assert.equal(read(r, "a.txt"), "2");
  res = oops(r, "-y");
  assert.equal(res.status, 0, res.stderr);
  assert.equal(head(r), c2, "second oops redoes");
  assert.equal(status(r), "");
});

test("undo an amend restores the original commit", () => {
  const r = newRepo();
  commit(r, "a.txt", "1", "first");
  const orig = commit(r, "a.txt", "2", "second");
  writeFileSync(join(r, "b.txt"), "forgot");
  g(r, "add", "b.txt");
  g(r, "commit", "-q", "--amend", "-m", "second (amended)");
  const res = oops(r, "-y");
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /amended/);
  assert.equal(head(r), orig);
  assert.equal(status(r), "A  b.txt");
});

test("undo a fast-forward merge and a real merge", () => {
  const r = newRepo();
  const base = commit(r, "a.txt", "1", "base");
  g(r, "switch", "-q", "-c", "feat");
  commit(r, "f.txt", "f", "feature");
  g(r, "switch", "-q", "main");
  g(r, "merge", "-q", "feat");
  let res = oops(r, "-y");
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /merged feat \(fast-forward\)/);
  assert.equal(head(r), base);
  assert.ok(!existsSync(join(r, "f.txt")));

  const m2 = commit(r, "m.txt", "m", "main work");
  g(r, "merge", "-q", "--no-edit", "feat");
  res = oops(r, "-y");
  assert.equal(res.status, 0, res.stderr);
  assert.equal(head(r), m2);
  assert.equal(status(r), "");
});

test("undoing a merge keeps unrelated uncommitted edits", () => {
  const r = newRepo();
  commit(r, "a.txt", "1", "base");
  commit(r, "notes.txt", "n", "notes");
  g(r, "switch", "-q", "-c", "feat");
  commit(r, "f.txt", "f", "feature");
  g(r, "switch", "-q", "main");
  g(r, "merge", "-q", "feat");
  writeFileSync(join(r, "notes.txt"), "my unsaved notes");
  const res = oops(r, "-y");
  assert.equal(res.status, 0, res.stderr);
  assert.equal(read(r, "notes.txt"), "my unsaved notes");
});

test("refuses, without changing anything, when an uncommitted edit would be overwritten", () => {
  const r = newRepo();
  commit(r, "a.txt", "1", "base");
  g(r, "switch", "-q", "-c", "feat");
  commit(r, "a.txt", "2", "feature changes a");
  g(r, "switch", "-q", "main");
  g(r, "merge", "-q", "feat");
  writeFileSync(join(r, "a.txt"), "precious edit");
  const before = head(r);
  const res = oops(r, "-y");
  assert.equal(res.status, 1);
  assert.match(res.stderr, /overwritten/);
  assert.equal(head(r), before);
  assert.equal(read(r, "a.txt"), "precious edit");
});

test("undo a rebase", () => {
  const r = newRepo();
  commit(r, "a.txt", "1", "base");
  g(r, "switch", "-q", "-c", "feat");
  commit(r, "f1.txt", "1", "f1");
  const featTip = commit(r, "f2.txt", "2", "f2");
  g(r, "switch", "-q", "main");
  commit(r, "m.txt", "m", "main moves");
  g(r, "switch", "-q", "feat");
  g(r, "rebase", "-q", "main");
  assert.notEqual(head(r), featTip);
  const res = oops(r, "-y");
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /rebased on feat/);
  assert.equal(head(r), featTip);
  assert.equal(status(r), "");
});

test("undo a hard reset and a mixed reset", () => {
  const r = newRepo();
  commit(r, "a.txt", "1", "one");
  commit(r, "a.txt", "2", "two");
  const tip = commit(r, "a.txt", "3", "three");
  g(r, "reset", "-q", "--hard", "HEAD~2");
  let res = oops(r, "-y");
  assert.equal(res.status, 0, res.stderr);
  assert.equal(head(r), tip);
  assert.equal(read(r, "a.txt"), "3");
  assert.equal(status(r), "");

  g(r, "reset", "-q", "HEAD~1");
  assert.equal(status(r), "M a.txt");
  res = oops(r, "-y");
  assert.equal(res.status, 0, res.stderr);
  assert.equal(head(r), tip);
  assert.equal(status(r), "", "mixed reset undone cleanly");
});

test("undo switching branches", () => {
  const r = newRepo();
  commit(r, "a.txt", "1", "base");
  g(r, "switch", "-q", "-c", "experiment");
  const res = oops(r, "-y");
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /switched from main to experiment/);
  assert.equal(g(r, "branch", "--show-current"), "main");
});

test("abort a merge stuck on conflicts", () => {
  const r = newRepo();
  commit(r, "a.txt", "base", "base");
  g(r, "switch", "-q", "-c", "feat");
  commit(r, "a.txt", "theirs", "theirs");
  g(r, "switch", "-q", "main");
  const mine = commit(r, "a.txt", "mine", "mine");
  spawnSync("git", ["merge", "feat"], { cwd: r, env: ENV });
  assert.ok(existsSync(join(r, ".git", "MERGE_HEAD")));
  const res = oops(r, "-y");
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /middle of a merge/);
  assert.ok(!existsSync(join(r, ".git", "MERGE_HEAD")));
  assert.equal(head(r), mine);
  assert.equal(read(r, "a.txt"), "mine");
});

test("abort a rebase stuck on conflicts", () => {
  const r = newRepo();
  commit(r, "a.txt", "base", "base");
  g(r, "switch", "-q", "-c", "feat");
  const tip = commit(r, "a.txt", "feat", "feat");
  g(r, "switch", "-q", "main");
  commit(r, "a.txt", "main", "main");
  g(r, "switch", "-q", "feat");
  spawnSync("git", ["rebase", "main"], { cwd: r, env: ENV });
  const res = oops(r, "-y");
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /middle of a rebase/);
  assert.equal(head(r), tip);
  assert.equal(g(r, "branch", "--show-current"), "feat");
});

test("undo the very first commit", () => {
  const r = newRepo();
  commit(r, "a.txt", "1", "initial");
  const res = oops(r, "-y");
  assert.equal(res.status, 0, res.stderr);
  assert.equal(spawnSync("git", ["rev-parse", "-q", "--verify", "HEAD"], { cwd: r, env: ENV }).status, 1);
  assert.equal(status(r), "A  a.txt");
});

test("list and `to <n>`", () => {
  const r = newRepo();
  const c1 = commit(r, "a.txt", "1", "one");
  commit(r, "a.txt", "2", "two");
  commit(r, "a.txt", "3", "three");
  const list = oops(r, "list");
  assert.equal(list.status, 0);
  assert.match(list.stdout, /1 .*committed "three"/);
  assert.match(list.stdout, /2 .*committed "two"/);
  const res = oops(r, "to", "2", "-y");
  assert.equal(res.status, 0, res.stderr);
  assert.equal(head(r), c1);
  assert.equal(status(r), "", "files go back with --keep when clean");
  assert.equal(oops(r, "to", "99", "-y").status, 1);
});

test("`to` refuses ranges that switch branches", () => {
  const r = newRepo();
  commit(r, "a.txt", "1", "one");
  g(r, "switch", "-q", "-c", "x");
  commit(r, "b.txt", "1", "on x");
  const res = oops(r, "to", "2", "-y");
  assert.equal(res.status, 1);
  assert.match(res.stderr, /switching branches/);
});

test("unstage (with and without commits)", () => {
  const r = newRepo();
  writeFileSync(join(r, "a.txt"), "1");
  writeFileSync(join(r, "b.txt"), "1");
  g(r, "add", ".");
  let res = oops(r, "add", "a.txt", "-y");
  assert.equal(res.status, 0, res.stderr);
  assert.equal(status(r), "A  b.txt\n?? a.txt");
  g(r, "commit", "-q", "-m", "b");
  writeFileSync(join(r, "b.txt"), "2");
  g(r, "add", ".");
  res = oops(r, "add", "-y");
  assert.equal(res.status, 0, res.stderr);
  assert.equal(status(r), "M b.txt\n?? a.txt");
  assert.equal(oops(r, "add", "-y").status, 1, "nothing staged");
});

test("bring back a deleted branch", () => {
  const r = newRepo();
  commit(r, "a.txt", "1", "base");
  g(r, "switch", "-q", "-c", "feature/login");
  const tip = commit(r, "login.txt", "x", "login page");
  g(r, "switch", "-q", "main");
  g(r, "branch", "-q", "-D", "feature/login");
  const list = oops(r, "branch");
  assert.match(list.stdout, /feature\/login/);
  const res = oops(r, "branch", "feature/login", "-y");
  assert.equal(res.status, 0, res.stderr);
  assert.equal(g(r, "rev-parse", "feature/login"), tip);
  assert.equal(oops(r, "branch", "nope", "-y").status, 1);
});

test("bring back a dropped stash", () => {
  const r = newRepo();
  commit(r, "a.txt", "1", "base");
  writeFileSync(join(r, "a.txt"), "work in progress");
  g(r, "stash", "push", "-q", "-m", "half-done feature");
  writeFileSync(join(r, "a.txt"), "another");
  g(r, "stash", "push", "-q", "-m", "still in list");
  g(r, "stash", "drop", "-q", "stash@{1}");
  const list = oops(r, "stash");
  assert.match(list.stdout, /half-done feature/);
  assert.doesNotMatch(list.stdout, /still in list/, "stashes still in the list aren't offered");
  const res = oops(r, "stash", "1", "-y");
  assert.equal(res.status, 0, res.stderr);
  g(r, "stash", "pop", "-q", "stash@{0}");
  assert.equal(read(r, "a.txt"), "work in progress");
});

test("find a lost commit and save it on a branch", () => {
  const r = newRepo();
  commit(r, "a.txt", "1", "base");
  const lost = commit(r, "a.txt", "2", "important work");
  g(r, "reset", "-q", "--hard", "HEAD~1");
  const list = oops(r, "lost");
  assert.match(list.stdout, /important work/);
  const res = oops(r, "lost", "1", "--branch", "rescued", "-y");
  assert.equal(res.status, 0, res.stderr);
  assert.equal(g(r, "rev-parse", "rescued"), lost);
});

test("push: explains how to undo, never pushes", () => {
  const remote = mkdtempSync(join(tmpdir(), "git-oops-remote-"));
  g(remote, "init", "-q", "--bare");
  const r = newRepo();
  const before = commit(r, "a.txt", "1", "base");
  g(r, "remote", "add", "origin", remote);
  g(r, "push", "-q", "-u", "origin", "main");
  const after = commit(r, "secret.txt", "oops", "add secret");
  g(r, "push", "-q");
  const res = oops(r, "push");
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /add secret/);
  assert.match(res.stdout, new RegExp(`git revert --no-edit ${before.slice(0, 7)}\\.\\.${after.slice(0, 7)}`));
  assert.match(res.stdout, new RegExp(`--force-with-lease=main:${after} origin ${before}:refs/heads/main`));
  assert.equal(g(remote, "rev-parse", "main"), after, "remote untouched");
});

test("dry run and non-interactive mode change nothing", () => {
  const r = newRepo();
  commit(r, "a.txt", "1", "one");
  const c2 = commit(r, "a.txt", "2", "two");
  let res = oops(r, "--dry-run");
  assert.equal(res.status, 0);
  assert.match(res.stdout, /Dry run/);
  assert.match(res.stdout, /\$ git reset --soft/);
  res = oops(r); // stdin is not a TTY here
  assert.equal(res.status, 0);
  assert.match(res.stdout, /Re-run with --yes/);
  assert.equal(head(r), c2);
});

test("errors are friendly", () => {
  const notRepo = mkdtempSync(join(tmpdir(), "git-oops-none-"));
  let res = oops(notRepo);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /not inside a git repository/);
  res = oops(newRepo());
  assert.equal(res.status, 1);
  assert.match(res.stderr, /no commits/);
  assert.equal(oops(notRepo, "--bogus").status, 1);
  assert.match(oops(notRepo, "--help").stdout, /git oops list/);
});

test("describe() understands reflog subjects", () => {
  assert.equal(describeEntry("commit: fix bug").kind, "commit");
  assert.equal(describeEntry("commit (amend): fix bug").kind, "amend");
  assert.equal(describeEntry("pull --rebase (finish): refs/heads/main onto abc").kind, "pull");
  assert.equal(describeEntry("pull: Fast-forward").kind, "pull");
  assert.equal(describeEntry("rebase -i (finish): returning to refs/heads/x").kind, "rebase");
  assert.equal(describeEntry("merge origin/main: Merge made by the 'ort' strategy.").text, "merged origin/main");
  assert.deepEqual(describeEntry("checkout: moving from main to dev").from, "main");
  assert.equal(describeEntry("something new").kind, "other");
});
