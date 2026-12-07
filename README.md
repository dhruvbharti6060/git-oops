<div align="center">

# git oops

**`Ctrl+Z` for git.**
Made a mistake? Type `git oops`. It works out what you just did and undoes it, safely.

[![CI](https://github.com/dhruvbharti6060/git-oops/actions/workflows/ci.yml/badge.svg)](https://github.com/dhruvbharti6060/git-oops/actions/workflows/ci.yml)
![Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)
![Platforms](https://img.shields.io/badge/macOS%20%7C%20Linux%20%7C%20Windows-supported-blue)
[![License: MIT](https://img.shields.io/badge/license-MIT-yellow.svg)](LICENSE)

</div>

---

```console
$ git oops
You committed "WIP: debug prints everywhere" on main (just now)

Undo: Un-commit, keeping your changes staged
  • Move back one step, keeping your changes staged so nothing is lost
    $ git reset --soft 33e4a36

Do it? [y/N] y

✓ Done.
  Changed your mind? Run `git oops` again to redo.
```

Every developer has typed *"how to undo git commit"* into a search engine. The answer is always a different command (`reset --soft HEAD~1`, `reset --hard ORIG_HEAD`, `reflog` + `reset --keep HEAD@{2}`, `rebase --abort`…), and the wrong one deletes your work.

`git oops` reads git's own history (the reflog), recognises what your last action was, shows you exactly what it will run, and only then does it.

## Install

```bash
npm install -g github:dhruvbharti6060/git-oops
```

That's it. Git picks up any `git-<name>` command on your PATH, so it now works as `git oops`. (If your shell doesn't find it that way, `git-oops` with a hyphen always works.) Node 18+, zero dependencies, macOS / Linux / Windows.

## What it can undo

| You just… | `git oops` will… |
|---|---|
| `git commit` | Un-commit, **keeping your changes staged** |
| `git commit --amend` | Restore the commit as it was before the amend |
| `git merge` (fast-forward or merge commit) | Put the branch back where it was |
| `git pull` (merge or rebase) | Put the branch back where it was before the pull |
| `git rebase` | Restore the branch exactly as it was before the rebase |
| `git reset` (`--soft`, `--mixed` **or `--hard`**) | Bring back the commits you reset away |
| `git cherry-pick` / `git revert` | Remove the new commit |
| `git checkout` / `git switch` | Switch back to where you were |
| Got stuck in a **merge / rebase / cherry-pick conflict** | Abort it and go back to before it started |
| The very first commit | Un-commit it, keeping files staged |
| `git oops` | **Undo the undo.** Every undo is reversible |

### And recover things you thought were gone

```bash
git oops branch               # list branches you deleted
git oops branch feature/login # bring one back

git oops stash                # list stashes you dropped
git oops stash 1              # put it back in `git stash list`

git oops lost                 # commits no branch points to any more
git oops lost 3 --branch rescued
```

### More

```bash
git oops list           # recent actions, numbered, in plain English
git oops to 3           # undo the last 3 actions in one go
git oops add [files]    # unstage (undo `git add`)
git oops push           # how to undo your last push (shows commands, never pushes)
git oops --dry-run      # show the plan, change nothing
git oops -y             # don't ask
```

```console
$ git oops list
  1  2 min ago   60fcd67  switched from feature/payments to main
  2  5 min ago   a0ce2bd  committed "payments"
  3  9 min ago   60fcd67  switched from main to feature/payments
  4  1 h ago     60fcd67  committed "WIP: debug prints everywhere"
  5  1 h ago     33e4a36  made the first commit "add login form"
```

## Safe by design

- **It never runs `reset --hard`.** It uses `reset --keep`, which *refuses* to touch a file you've edited, or `--soft`, which never touches files. If an undo would overwrite uncommitted work, nothing changes and you're told why.
- **Plan first, then confirm.** You see the exact git commands before anything runs. `--dry-run` shows them without running anything.
- **Backups.** Before moving a branch it saves the old position under `refs/oops/…`, and the undo is itself recorded in the reflog, so `git oops` again restores it.
- **It never touches remotes.** `git oops push` prints the safe `revert` route and a `--force-with-lease` command that refuses if a teammate pushed since. Running them is your call.
- **Tested against real repositories.** The test suite builds throwaway repos and runs every scenario above, including the refusals, on macOS, Linux and Windows with Node 20, 22 and 24.

## How it works

Git already records every move of every branch in the **reflog**. `git oops`:

1. Checks whether git is paused mid-operation (`MERGE_HEAD`, `rebase-merge/`, `CHERRY_PICK_HEAD`…). If so, the undo is to abort it.
2. Otherwise reads the newest reflog entry for HEAD and for your branch, and classifies it: `commit (amend)`, `pull --rebase (finish)`, `checkout: moving from A to B`, `reset: moving to HEAD~2`…
3. Picks the right target (the branch's previous position) and the safest command for that situation.
4. Shows the plan, asks, saves a backup ref, runs it.

Deleted branches are found from `checkout: moving from <branch>` entries. Dropped stashes and lost commits come from `git fsck --unreachable`.

## Limits

- Uncommitted changes that were never staged or stashed and then got discarded can't be recovered by any tool. Git never saved them.
- Reflog entries expire (90 days by default), and `git gc` eventually deletes unreachable commits.
- Undoing a push to a shared branch is a team decision, so `git oops push` advises and doesn't act.

## Contributing

Bug reports with the output of `git reflog -n 5` are gold. To work on it: `npm test` (needs git). See [AGENTS.md](AGENTS.md) for the layout.

## License

[MIT](LICENSE)
