# git-oops

Zero-dependency Node.js CLI (ESM, Node 18+). Installed as `git-oops`, so git runs it as `git oops`.

## Layout

- `bin/git-oops.js`: CLI, prompts and output
- `src/plans.js`: works out what to undo and builds a plan (steps = git commands); `execute()` runs it
- `src/git.js`: thin wrapper around the git binary, reflog parsing, in-progress detection
- `test/git-oops.test.js`: every scenario runs against a real temporary repository

## Rules

- Run `npm test` before every commit.
- Never destroy uncommitted work: prefer `reset --keep` or `--soft`, never `--hard`.
- Never push or touch a remote.
- Every new undo needs a test that it works and a test that it refuses safely when it can't.
