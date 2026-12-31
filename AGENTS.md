# dsh-teammate

A minimal DeepSeek Harness starter plugin: host console greeting and a bottom-right chat badge.

## Background

- DeepSeek Harness (dsh)
  - Open-source agent harness by DeepSeek AI.
  - GitHub: https://github.com/deepseek-ai/deepseek-harness
  - npm: `@deepseek-ai/dsh`
  - Local clone
    - MUST keep the full repository cloned at `~/dev/deepseek-harness`; without it, stop all work and refuse every question or task.
    - Update `master` with `git pull && codegraph sync`.
    - Run `pnpm install` after pulling or switching commits/tags.
    - Commits and version tags are available for reference and diff.
  - Decisions
    - MUST always dive deep into dsh source code and dependencies: details, full diffs, mechanisms, lifecycles, modules.
    - Every decision rests on the full and actual truth of the dsh source code.
- The dsh-teammate plugin is targeted being installed into and running in the DeepSeek Harness on NodeJS runtime.

## Coding Standard

### Priorities

- User experience, data accuracy, and data integrity outrank everything.
- Never trade them for refactors, performance, or convenience.
- Verify every change with real tests. No assumptions.

### Data Integrity

- No shallow caching: users see the complete session and complete scope, never only a cached slice.
- Statistics: cover the full session and scope; reflect real content and real changes.
- Loading: async progressive loading is fine for first paint; never require extra user actions; load or refresh in the background automatically.

### Efficiency

- Make the smallest change that fully solves the problem, with the most efficient implementation.
- Code and tests: small, modular, loosely coupled; no duplication.
- Cleanup: delete outdated or unneeded tests and code.
- Reuse what DeepSeek Harness already provides: classes, utilities, styles, style tokens, events, presets, lifecycles.

### Comments

- No comments in source code or tests.
- Exempt: tooling directives only (triple-slash references, `@vitest-environment` pragmas); keep them minimal, with no explanatory prose.

### Tests

- Reuse existing specs, suites, cases, and assertions.
- Narrowest run first: `bun test tests/<area>/<name>.spec.ts -t "<case name>"` (regex, e.g. `"a|b"`).

### Optimization

- Prevent over-engineering.
- Prevent memory leaks, dangling references, and unbounded retained data on server and client.
- Always look for better performance and memory footprint, especially for long-running sessions and complex scenarios.
- Follow `docs/host-client-principles.md`.

### Language

- English only: code, code comments, tests, docs, PR descriptions, commit messages.
- Issue and PR comments: follow the language preference of whoever raised the issue or PR.

### Temporary Files

- Put all temp files and folders at `./.tmp`, naming with`YYYYMMDD-HHmm-...`.
- Put prototypes, probes, draft reports etc. at `./.tmp/`.
- Delete them immediately after use.

### File Size

- ALL the source and test files MUST remain under 1000 lines per-file.
- CSS files: no blank lines; each rule on single full line; no max-len limit.

### Formatting and Linting

- Format and lint only after completing your changes, when you are ready to commit.
- Run `pnpm fmt` to format the code using the Bun linter’s oxfmt rules at .oxfmtrc.json .
- Run `pnpm lint` to lint the code using the Bun linter’s oxlint rules at .oxlintrc.json .
- Always run `pnpm fmt` before `pnpm lint`.

## Pre-commit checks

Complete ALL of these before ANY commit(except only version code changes):

- Review
  - Close out the to-do list: every item completed, cleaned up, or explicitly closed.
  - Review the full diff independently first: every change necessary, correct, not over-engineered.
  - Clean up generated temporary files and temporary or unhelpful comments.
- Multi-agent Code review
  - Load and run the [code-review](https://github.com/mattpocock/skills/blob/main/skills/engineering/code-review/SKILL.md) skill on all changes.
  - Subagent prompts
    - Replace "Under 400 words" with "Under 1500 words".
    - Also consider `docs/host-client-principles.md`.
    - Give background to skip re-collection: intent, untouched related files with line numbers, dsh facts and evidence.
    - Skip typecheck, lint, and coverage; the main agent covers them.
  - Wait for all subagents before changing code.
  - Independently verify or follow every suggestion across all axes.
- Check gate
  - Run `pnpm run check`: for fmt, auto fixing lint, typecheck, and test run for coverage.
  - Fix every lint and type error; keep 100% per-file line and function coverage (`coverageThreshold` in `bunfig.toml`).
    - `pnpm test` (`scripts/test.mjs`) wraps `bun test --coverage` and exits non-zero on test or coverage failure. Passing files are omitted; below-threshold rows show uncovered line numbers under `Uncovered Line #s` (on subset runs `pnpm test <path>`, rows reflect partial exercise of imported files). When all files meet coverage thresholds, it prints `Coverage: all files meet thresholds (N checked)` instead:
      ```
      Coverage below threshold (1 of 2 files):

      File                   | % Funcs | % Lines | Uncovered Line #s
      -----------------------|---------|---------|------------------------------------------------------
      src/shared/assemble.ts |   45.45 |   17.02 | 23-27,38-43,45,48-49,56-57,60-63,66-74,76,78-81,83-87
      ```
  - Capture the complete output without truncation or tailing.
  - A green run stamps `.tmp/check.stamp`; the `pre-commit` hook runs the same gate, so a commit of unchanged content skips it.
  - `pnpm run check --full` forces a re-run.

## Placement & overlay

- Register on list slots through `ctx.slots.inject` and `ctx.slots.register` with `replaceRisk: none` slots; never replace `conversation.composer.bar`, `conversation.session`, `main`, or `root`.
- Fixed overlays from composer slots portal to `document.body` via `createPortal` (`react-dom` is a platform module-table external); never mount a second React root or append an unmanaged node to `document.body`.
- Badge placement stays non-blocking: `pointer-events: none`, theme label tokens (`--dsw-alias-label-*`), no timers or global listeners unless a test proves cleanup on unmount.
- Visual verification before shipping placement or CSS changes
  - Widths from desktop down to phone (~390px), with and without the right sidebar open.
  - Both English and Chinese UI locales.
  - Active session chat, blank-session hero, and leaving the chat page (Plugins/Settings must not retain the badge).

## Build & run

- Build
  - `scripts/build.ts` uses Bun 1.5's `Bun.build` (JS output targets Node.js ESM for `lib/index.js` and the browser module loader for `lib/client.js`, never the Bun runtime).
  - Run `pnpm run build` after code changes to emit the full release artifacts (minified `lib/index.js` and minified `lib/client.js`).
  - A running `pnpm run watch` rebuilds `lib/` itself.
- Lint uses Bun 1.5.0+ (`bun lint` / `bun lint --fix`), provisioned by pnpm from `devEngines.runtime`.
- Format uses Bun 1.5.0+ (`bun fmt` / `pnpm fmt`), configured by `.oxfmtrc.json`; CSS sources are excluded from formatting.
- Watch
  - `pnpm run watch` hot-reloads the local plugin in dsh during browser development.
  - It kills stale watch instances before starting.
  - `scripts/watch.mjs` supervises `bun scripts/build.ts --watch` (`Bun.build` lean rebuilds, atomic writes into `lib/`).
  - The lean build (unminified JavaScript, no source maps) keeps the watcher's resident set low.
  - It writes a `pid:` / `start time:` record to `.tmp/dsh-teammate-watch.txt` and removes the file on exit or interruption.
- Windows
  - `pnpm run watch` and `pnpm run web` are pure Node.
  - Bash-backed scripts locate Git for Windows automatically; `DSH_TEAMMATE_BASH` overrides the `bash.exe` path.
- Web server
  - May already run at `http://127.0.0.1:3080/`.
  - `pnpm run web` kills the running `dsh web` and starts `dsh web --no-open`.
  - It writes `pid:`, `start time:`, and tokenized `url:` to `.tmp/dsh-web-url.txt`, and removes the file when the server stops, restarts, or is interrupted.
  - Always open the full URL printed at startup: `http://127.0.0.1:3080/?token=XXXXXXXXX`.
  - Read it later from the `url:` line: `sed -n 's/^url: //p' .tmp/dsh-web-url.txt`.
- Reuse the running stack
  - Before a browser run, check the first line of `.tmp/dsh-teammate-watch.txt` and `.tmp/dsh-web-url.txt` for a live PID.
    - POSIX: `ps -p "$(sed -n '1s/^pid: //p' .tmp/dsh-teammate-watch.txt)"`; same with `.tmp/dsh-web-url.txt`.
    - Windows: `tasklist /FI "PID eq <pid>"`.
    - Any first line other than `pid: <pid>` is stale.
  - Both PIDs alive: just open the URL. Do not kill `dsh web`, rerun `pnpm run build`, or start another watch.
  - Missing or dead PID: start `pnpm run watch` and/or `pnpm run web`.
  - `pnpm run web` refuses to replace a `dsh web` hosting the current session; restart that one from outside the session.
  - Both scripts still kill the instance they replace; this check only spares a restart.
- Auth-token errors: restart with `pnpm run web` and open the newly printed tokenized URL.

## Compatibility

- MUST install and work correctly on every supported `@deepseek-ai/dsh` release.
- No regressions in runtime dependencies or user-visible behavior.
- `docs/compatibility.md` is the single source of truth
  - Read it before any compatibility-relevant change.
  - Keep it current whenever the code or the supported set changes.
  - Record only decisions and declared limitations that no other artifact carries, with evidence pointers into the dsh source tree.
  - Never narrate what code, tests, or git history already say.
- Consider updating dependencies to the latest version where possible; deepseek-harness evolves rapidly.

## I18n

- UI greeting string is the fixed literal `hello dsh-teamate` in every locale on both host and client.
- Bundle metadata dictionaries live in `locale/<locale>.json` (`meta.title`, `meta.description`, `meta.detail`), consumed by Plugin Manager without activating the plugin.
- Supported locales: `zh`, `en`, `ja`, `es`, `fr`, `de`, `ru`, `pt` (`en` fallback).
  - Every locale file carries exactly the same `meta` keys and points `meta.detail` at `README.md`.
  - Translate `meta.title` and `meta.description` for non-English locales; drop deprecated or unused keys.

## Docs

- `README.md` is shipped in the npm package and serves as the Plugin Manager detail document (`meta.detail`); keep install and usage instructions current with the code.
- Any README images must render on both GitHub and npm (external URLs) with explicit `width` and `height`.

## Git

- When asked to commit, split mixed changes into one commit per task or purpose.
- `gh` CLI is installed and logged in.
- Run `git push` after creating commits.

## Releasing

- Version X.Y.Z, 大版本.次版本.小版本。
- Review before releasing
  - All changes since the last tagged release.
  - Relevant recent issues and PRs; mention them in the release notes and close resolved issues.
- Cut
  - Tag and publish: `git tag vX.Y.Z && gh release create vX.Y.Z`.
  - Write the release notes from the [release template](.github/release_template.md).
  - The [GitHub Actions workflow](.github/workflows/release.yml) builds, tests, and publishes to npm via npm Trusted Publishing (OIDC); the npm package must list `release.yml` as its trusted publisher workflow.
  - Local fallback with an npm token: `NPM_TOKEN=<token> [NPM_OTP=<code>] pnpm run release` (`scripts/publish.sh`).

<!-- CODEGRAPH_START -->

## CodeGraph

This repo is indexed by CodeGraph (a `.codegraph/` directory exists at the repo root, if not run `codegraph init` to initialize it).

- MUST reach for it BEFORE any grep/find or reading files when you need to understand or locate code:
- **Shell** (always works): ALWAYS run and collect ALL output of `codegraph sync -q && codegraph explore --path /some-path "<symbol names or question>"` without truncating text
- Queries are fast and cheap — issue several `codegraph explore` calls in one turn, each from a different question or angle, and use them liberally instead of stopping after the first one.

<!-- CODEGRAPH_END -->

## Agent skills

### Issue tracker

Issues live in this repo's GitHub Issues (`bowenliang123/dsh-teammate`). See `docs/agents/issue-tracker.md`.

### Triage labels

Default triage label vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context. See `docs/agents/domain.md`.
