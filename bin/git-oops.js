#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { GitError, short } from "../src/git.js";
import {
  ago,
  deletedBranches,
  execute,
  history,
  planLast,
  planRestoreBranch,
  planRestoreCommit,
  planRestoreStash,
  planTo,
  planUnstage,
  pushAdvice,
  unreachable,
} from "../src/plans.js";

const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

const HELP = `git oops ${VERSION}: undo git mistakes, safely

  git oops                 Undo the last thing you did (commit, amend, merge, pull,
                           rebase, reset, cherry-pick, checkout, or a stuck conflict)
  git oops list            Show recent actions, numbered
  git oops to <n>          Undo everything back to before action <n>
  git oops add [files]     Unstage files (undo git add)
  git oops branch [name]   Bring back a deleted branch
  git oops stash [n]       Bring back a dropped stash
  git oops lost [n]        Find commits that no branch points to any more
  git oops push            Show how to undo your last push (never force-pushes for you)

Options:
  -y, --yes       Don't ask for confirmation
  -n, --dry-run   Only show what would happen
  --branch <name> Branch name for \`git oops lost <n>\`
  -h, --help / -v, --version

Every undo can itself be undone: run \`git oops\` again.`;

const COLOR = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code, s) => (COLOR ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = (s) => c(1, s);
const dim = (s) => c(2, s);
const green = (s) => c(32, s);
const yellow = (s) => c(33, s);
const red = (s) => c(31, s);

function parse(argv) {
  const o = { yes: false, dry: false, positional: [], branch: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-y" || a === "--yes") o.yes = true;
    else if (a === "-n" || a === "--dry-run") o.dry = true;
    else if (a === "-h" || a === "--help") o.help = true;
    else if (a === "-v" || a === "--version") o.version = true;
    else if (a === "--branch") o.branch = argv[++i];
    else if (a === "--") o.positional.push(...argv.slice(i + 1)), (i = argv.length);
    else if (a.startsWith("-") && a.length > 1) throw new GitError(`unknown option ${a}`);
    else o.positional.push(a);
  }
  return o;
}

async function confirm(question, o) {
  if (o.yes) return true;
  if (!process.stdin.isTTY) {
    console.log(dim("\nNot a terminal: nothing was changed. Re-run with --yes to apply."));
    return false;
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ans = (await rl.question(`\n${question} ${dim("[y/N]")} `)).trim().toLowerCase();
  rl.close();
  return ans === "y" || ans === "yes";
}

async function run(plan, o, cwd) {
  console.log(`${dim("You")} ${plan.what}${plan.when ? dim(` (${ago(plan.when)})`) : ""}`);
  console.log(`\n${bold("Undo:")} ${plan.title}`);
  for (const s of plan.steps) console.log(`  ${dim("•")} ${s.label}\n    ${dim("$ git " + s.args.map((a) => (/^[0-9a-f]{40}$/.test(a) ? a.slice(0, 7) : a)).join(" "))}`);
  for (const n of plan.notes ?? []) console.log(`  ${dim("•")} ${n}`);
  if (o.dry) return console.log(dim("\nDry run: nothing was changed."));
  if (!(await confirm("Do it?", o))) {
    if (process.stdin.isTTY && !o.yes) console.log("Cancelled. Nothing was changed.");
    return;
  }
  const { backup } = execute(plan, cwd);
  console.log(green("\n✓ Done."));
  if (backup) console.log(dim(`  Changed your mind? Run \`git oops\` again to redo. (Backup saved at ${backup})`));
}

function pick(list, n, what) {
  const i = Number(n) - 1;
  if (!Number.isInteger(i) || i < 0 || i >= list.length) throw new GitError(`pick a number between 1 and ${list.length} from the ${what} list.`);
  return list[i];
}

async function main() {
  const o = parse(process.argv.slice(2));
  if (o.help) return console.log(HELP);
  if (o.version) return console.log(VERSION);
  const cwd = process.cwd();
  const [cmd, ...args] = o.positional;

  switch (cmd) {
    case undefined:
    case "last":
    case "undo":
      return run(planLast(cwd), o, cwd);

    case "list":
    case "log": {
      const items = history(cwd, Number(args[0]) || 15);
      if (!items.length) return console.log("No actions recorded yet.");
      for (const it of items) console.log(`${String(it.n).padStart(3)}  ${dim(ago(it.time).padEnd(11))} ${short(it.sha)}  ${it.text}`);
      console.log(dim("\nUndo back to before one of these with `git oops to <n>`."));
      return;
    }

    case "to":
      return run(planTo(cwd, Number(args[0])), o, cwd);

    case "add":
    case "unstage":
      return run(planUnstage(cwd, args), o, cwd);

    case "branch": {
      const list = deletedBranches(cwd);
      if (!args.length) {
        if (!list.length) return console.log("No deleted branches found in your history. Try `git oops lost` for lost commits.");
        console.log(bold("Deleted branches you can bring back:\n"));
        for (const b of list) console.log(`  ${b.name.padEnd(28)} ${short(b.sha)}  ${dim(ago(b.time).padEnd(10))} ${b.subject}`);
        console.log(dim("\nRestore one with `git oops branch <name>`."));
        return;
      }
      const b = list.find((x) => x.name === args[0]);
      if (!b) throw new GitError(`no deleted branch called "${args[0]}" found. Run \`git oops branch\` to list them, or \`git oops lost\`.`);
      return run(planRestoreBranch(cwd, b.name, b.sha), o, cwd);
    }

    case "stash": {
      const list = unreachable(cwd).filter((x) => x.stash);
      if (!args.length) {
        if (!list.length) return console.log("No dropped stashes found.");
        console.log(bold("Dropped stashes you can bring back:\n"));
        list.forEach((s, i) => console.log(`${String(i + 1).padStart(3)}  ${short(s.sha)}  ${dim(ago(s.time).padEnd(10))} ${s.subject}`));
        console.log(dim("\nRestore one with `git oops stash <n>`."));
        return;
      }
      return run(planRestoreStash(cwd, pick(list, args[0], "stash")), o, cwd);
    }

    case "lost": {
      const list = unreachable(cwd).filter((x) => !x.stash).slice(0, 30);
      if (!args.length) {
        if (!list.length) return console.log("No lost commits found.");
        console.log(bold("Commits no branch points to (newest first):\n"));
        list.forEach((s, i) => console.log(`${String(i + 1).padStart(3)}  ${short(s.sha)}  ${dim(ago(s.time).padEnd(10))} ${s.subject}`));
        console.log(dim("\nSave one on a new branch with `git oops lost <n> [--branch name]`."));
        return;
      }
      const commit = pick(list, args[0], "lost commits");
      return run(planRestoreCommit(cwd, commit, o.branch || `recovered-${short(commit.sha)}`), o, cwd);
    }

    case "push": {
      const a = pushAdvice(cwd);
      console.log(`Your last push to ${bold(a.upstream)} ${dim(`(${ago(a.when)})`)} moved it from ${short(a.before)} to ${short(a.after)}:`);
      for (const line of a.commits.slice(0, 15)) console.log(`  ${dim("•")} ${line}`);
      if (a.commits.length > 15) console.log(dim(`  … and ${a.commits.length - 15} more`));
      console.log(`\n${bold("Option 1, safe for shared branches")}: add commits that cancel them out`);
      console.log(`  $ git revert --no-edit ${short(a.before)}..${short(a.after)}`);
      console.log(`  $ git push`);
      console.log(`\n${bold("Option 2, rewrite history")} ${yellow("(only if nobody else has pulled it)")}`);
      console.log(`  $ git push --force-with-lease=${a.remoteBranch}:${a.after} ${a.remote} ${a.before}:refs/heads/${a.remoteBranch}`);
      console.log(`  $ git reset --keep ${short(a.before)}   ${dim("# optional: move your local branch back too")}`);
      console.log(dim("\ngit oops never pushes for you. --force-with-lease refuses if someone pushed since you did."));
      return;
    }

    default:
      throw new GitError(`unknown command "${cmd}". Run \`git oops --help\`.`);
  }
}

main().catch((e) => {
  if (e instanceof GitError) {
    console.error(`${red("git oops:")} ${e.message}`);
    if (e.stderr && /would be overwritten|not uptodate|entry .* would be/i.test(e.stderr)) {
      console.error(dim("Your uncommitted edits would have been overwritten, so nothing was changed. Commit or stash them first."));
    }
    process.exit(1);
  }
  console.error(e);
  process.exit(2);
});
