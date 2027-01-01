# dsh-teammate

**TeamMate Atelier** for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): build, train, version, and run reusable AI teammate capability packages. Every teammate is a clean `TEAMMATE.md` package with a resume body, ordered prompt blocks, context files, skills, resources, and tool permissions — growing through Coach-guided training drafts and explicit version acceptance.

- **Host** (`src/host/index.ts`): registers the `/dsh-teammate` RPC channel, HTTP import/export/asset endpoints, SSE change stream, session role injection, permission guard, and the `teammate_run` / `teammate_rate` runtime tools plus Coach draft tools. On activation the host also logs the fixed legacy greeting literal `hello dsh-teamate` once to the host console.
- **Client** (`src/client/index.ts`): registers a **TeamMate** entry in the left sidebar (`sidebar.panellist`, id `dsh-teammate`, order 30), the main workspace page (`main` keyed slot, key `dsh-teammate`), and a per-session mode selector pill in the composer (`conversation.input.right`, id `teammate-mode`, order 50). The starter bottom-right chat overlay badge is no longer mounted.

## Install

### From DeepSeek Harness Plugin Manager

1. Open **Plugins** -> **Add plugin** in the DeepSeek Harness web UI.
2. Type `dsh-teammate` and click **Install**.

### From a local checkout

1. Run `pnpm install` and `pnpm run build` in this repository to produce `lib/index.js` and `lib/client.js`.
2. Open **Plugins** -> **Add plugin** in DeepSeek Harness and choose this directory.

Requirements: Node.js `^22.19.0 || >=24.0.0`, a supported `@deepseek-ai/dsh` release (`>=0.3.0-rc.5` or `>=0.4.0-alpha.1`), and Bun `>=1.5.0` for development builds.

## Workspace & Usage

### Three-pane workspace

The main page adapts from desktop down to narrow mobile widths using a container width observer:

- **Top bar**: brand crumb, mobile back button, Drafts inbox shortcut, Task board shortcut, overview refresh, **New Teammate** split button (quick create, guided template, guided chat interview, import tab, ZIP upload, local folder upload), and a create menu.
- **Navigation column** (left): search box, feature links (**Home**, **Drafts**, **Task board**), live recent sessions filterable by All / Training / Chat, quick session creation (+), and the teammate roster with draft dots and average scores. On narrow screens the navigation column hides while a detail view is open and reappears via the back button.
- **Detail pane** (right): renders Home, Drafts Inbox, Task Board, Member Detail, Member Sessions, or Training Workbench.

### Home, Drafts Inbox, and Task Board

- **Home**: roster stats (teammates, draft batches, tasks, weighted average score with sparkline), quick/guide/import creation buttons, filterable roster cards (All / With drafts / High score), version comparison preview, recent drafts, and top-scored tasks.
- **Drafts Inbox**: review all open training and creation drafts grouped by owner or filtered per member, in **overview**, **focus** (queue review), **flat**, or **stack** layouts. Open the source training session directly from a draft card.
- **Task Board**: cross-member version and score comparison table with deltas and per-member task filtering. Click a member row to open that teammate, or open a task's root session from any task card.

### Creating, importing, and exporting teammates

- **Quick template create**: enter a title and optional summary, hue palette (`mist`, `celadon`, `terracotta`, `iris`, `moss`, `ochre`, `petrol`, `rosewood`), model, and reasoning effort. Creates version `0.1.0` immediately.
- **Guided creation** (`guide` tab or **Guided chat creation** menu action): starts a Coach interview session in a fresh draft workspace. The Coach asks about purpose, tone, skills, and boundaries and writes package units into a draft; publishing happens only when you confirm the draft in the UI.
- **Import**: import from a **ZIP upload**, **uploaded local folder**, or **Host folder** (with directory browser / native directory picker). Choose **Rename** or **Overwrite** on conflicts (overwrite requires explicit confirmation), optionally **restore archive** when importing a full archive. Max ZIP size is 64 MiB.
- **Export / Duplicate / Delete**: from the Member Detail **More actions** menu. Export as a clean **package** or full **archive** ZIP (with optional local resources included) for download, or export to a host folder via API. **Duplicate** copies a package under a new slug; **Delete** removes it with confirmation and can be restored later from Member Sessions.

### Member Detail

- **Hero**: avatar (custom `avatar.svg` or generated mineral squircle), title, version tag, summary, tags, model and reasoning effort badges, and average score. Actions:
  - **Train**: starts a new training session bound to this teammate and opens the Training Workbench.
  - **Communicate**: starts a chat session with this teammate's mode, opens it in the native workspace, and pre-fills a chat prompt draft (shows a notice if prefill is unavailable).
  - **Member sessions** (`member.sessions` view): lists all training and chat sessions bound to this teammate, running state, linked drafts or produced version chips, restore for deleted teammates, and buttons for new training or new chat.
- **Resume tab**: renders the `TEAMMATE.md` resume body (with bundled package image resolution) beside three rail cards:
  - **Base info**: version, package name, model, reasoning effort, hue, tags, and copyable package path.
  - **Composition**: expandable prompt blocks (ordered by `NN-`), context files, and skills.
  - **Resources & permissions**: resource entries with kind icon, target, usage, preload/on-demand mode, and missing-resource badges, plus tool **allow** and **deny** lists.
- **Training tab**: open draft cards for review, version history timeline with **compare with current** diffs, and rollback to an earlier version with confirmation. When no drafts are open, **Train** starts a new training session.
- **Tasks tab**: average score, rated/total counts, score sparkline, version filter pills, and task cards with metrics, comments, star rating (1-10 with optional comment), and session jump.

### Training Workbench & Coach safety

Training and guided-create sessions run a **Coach** role. The Coach is instructed to propose changes **only** through draft tools (`teammate_draft_write`, `teammate_draft_delete`, `teammate_draft_list`, `teammate_draft_read`) and never edit live package files directly. Only your explicit confirmation in the UI publishes changes:

- Left pane shows the live transcript (auto-loaded on SSE updates, paginated older history, thinking indicator, composer with draft-action jump cards).
- Right pane shows the active draft with **semantic** or **file** diff view, change-kind filter, overlap warning banner, and select-all and only-changes controls. Workbench cards are read-only for selection; per-item checkboxes live in the shared **Accept** modal (and on DraftCards in the Training Records / Drafts Inbox views).
- **Accept** opens a confirmation dialog pre-filled with a suggested semver version and optional note; partial selections publish only the checked change units. **Discard** requires confirmation.

### Composer mode dropdown

In chat sessions, the **TeamMate mode pill** appears in the composer's right toolbar (`conversation.input.right`):

- **Auto** (`auto`): the host prompt instructs the main agent to delegate matching work to suitable teammates from the live roster via `teammate_run`, follow up with `send_message`, and score finished deliverables with `teammate_rate` (1-10, decimals allowed).
- **Off** (`off`): disables teammate delegation for that session.
- **Specific teammate** (teammate slug): sets the session's mode to that teammate's slug and injects a delegation policy line plus teammate summary card into the root session. Delegated work runs via `teammate_run` in a child agent that receives the teammate's full role prompt, skills, context, and permission guards from the pinned version snapshot. Menu items show each teammate's avatar, summary, and current version.
- **Search**: when the roster has 4 or more teammates, a search input filters the dropdown by title, slug, or tags.
- **Locked states**: training sessions show a non-interactive **training locked** shield pill bound to Coach mode, and guided-create interview sessions show **guided creation locked** until published.

## TEAMMATE.md Package Spec

A teammate package is a directory tree with only relative, non-hidden paths:

```text
<package>/
├── TEAMMATE.md
├── avatar.svg                 # optional custom squircle avatar
├── resources.yaml             # optional resource catalog (version 1)
├── permissions.yaml           # optional tool allow/deny lists (version 1)
├── prompts/
│   └── 10-identity.md         # NN-slug.md prompt blocks (1-3 digit order prefix)
├── context/
│   └── style-guide.md         # kebab-case slug .md context files
├── skills/
│   └── code-review/
│       └── SKILL.md           # front matter + skill instructions
└── resources/                 # bundled resource files referenced by resources.yaml
```

### `TEAMMATE.md` front matter and body

```markdown
---
name: code-reviewer
title: Code Reviewer
summary: Careful senior reviewer for TypeScript changes and architecture trade-offs
version: 1.0.0
hue: celadon
tags: [typescript, review]
model: deepseek-chat
reasoningEffort: high
---

# Code Reviewer

Resume / profile body in Markdown...
```

| Field             | Required   | Rule                                                                                            |
| ----------------- | ---------- | ----------------------------------------------------------------------------------------------- |
| `name`            | yes        | Kebab-case slug, at most 48 chars                                                               |
| `title`           | yes        | String, 1-60 chars                                                                              |
| `summary`         | yes        | String, 1-200 chars (used for routing in `auto` mode)                                           |
| `version`         | yes        | Numeric semver `X.Y.Z`                                                                          |
| `hue`             | normalized | One of `mist` (default), `celadon`, `terracotta`, `iris`, `moss`, `ochre`, `petrol`, `rosewood` |
| `tags`            | optional   | Up to 12 strings of 1-24 chars (default `[]`)                                                   |
| `model`           | optional   | Model identifier string                                                                         |
| `reasoningEffort` | optional   | Matches `/^[a-z0-9-]{1,24}$/` (e.g. `low`, `medium`, `high`)                                    |

The Markdown body after the closing `---` is the resume body shown in Member Detail and injected into role context.

### Prompts, context, and skills

- **Prompt blocks** in `prompts/` are named `NN-slug.md` (order 1-3 digits, lowercase kebab-case slug up to 48 chars, e.g. `10-identity.md`). The first `# Heading` line becomes the block title (otherwise humanized from the slug). Blocks are concatenated in numeric order.
- **Context files** in `context/` are kebab-case `<slug>.md` files injected as shared context into the teammate's child sessions.
- **Skills** live in `skills/<name>/SKILL.md`. Front matter requires `name` (kebab-case matching the directory name exactly) and non-empty `description`, with optional `whenToUse`. Optional `disable-model-invocation` and `user-invocable` kebab-case booleans control model and human invocation surfaces (defaulting to allowed when omitted, matching DSH). Legacy keys `disableModelInvocation` and `modelInvocable` are rejected in favor of `disable-model-invocation`, and `userInvocable` is rejected in favor of `user-invocable`. Child skills register with `source: 'custom'` and the parsed invocation policy. Attached skill files are supported in drafts.

### `resources.yaml`

```yaml
version: 1
resources:
  - name: style-guide
    kind: file
    target: resources/style-guide.md
    usage: House style rules to apply during review
    mode: preload
    bundled: true
  - name: api-reference
    kind: url
    target: https://example.com/api-spec
    usage: External API reference for endpoint conventions
    mode: on-demand
    bundled: false
```

- `kind`: `file`, `dir`, or `url`. URL resources must use `http:` or `https:` and cannot be bundled.
- `mode`: `on-demand` (default, listed in the on-demand catalog) or `preload` (text content preloaded into context; supported preload extensions are `.md`, `.txt`, `.json`, `.yaml`, `.yml`, `.ts`, `.js`, `.py`, `.sql`, subject to preload size caps).
- `bundled`: bundled entries must point to relative paths inside `resources/` (no backslashes or `..` segments).
- `name`: unique kebab-case identifier (`/^[a-z][a-z0-9-]{0,47}$/`). `usage` is 1-300 chars. Up to 100 resources per package.

### `permissions.yaml`

```yaml
version: 1
tools:
  allow: [read_file, grep]
  deny: [bash]
```

- Tool tokens must match `/^[A-Za-z0-9_:-]{1,64}$/`.
- `run_code` is reserved transport and is rejected by package validation. Transport and team-management tools (`run_code`, `send_message`, `list_agents`, `wait_agent`, `skill`) are exempt from permission deny enforcement so the agent can always coordinate and report.
- `allow` and `deny` lists are sorted and de-duplicated on save. Packages failing spec validation surface validation warnings or import errors rather than silently loading corrupt state.

## Localization

UI dictionaries ship in all 8 supported locales: `zh`, `en` (fallback), `ja`, `es`, `fr`, `de`, `ru`, and `pt`. Plugin Manager metadata translations live in `locale/<locale>.json` with `meta.title`, `meta.description`, and `meta.detail` pointing to `README.md`. The host activation greeting string `hello dsh-teamate` is a fixed literal in every locale.

## Development

Toolchain: Node.js `^22.19.0 || >=24.0.0`, pnpm, and Bun `>=1.5.0` (provisioned via `devEngines.runtime`).

```sh
pnpm install          # installs deps, sets up husky, builds lib/
pnpm run build        # emits minified lib/index.js (Node ESM) and lib/client.js (ModuleLoader factory)
pnpm run watch        # lean incremental rebuilds into lib/
pnpm run web          # restart local dsh web --no-open and record its tokenized URL in .tmp/dsh-web-url.txt
pnpm run check        # fmt + lint:fix + typecheck + coverage tests (100% per-file line/function gate)
pnpm test             # bun test with lcov coverage and threshold report
```

When developing inside a local `deepseek-harness` clone, `pnpm run webdev` runs `pnpm dsh web --no-open` from `~/dev/deepseek-harness`. Keep the repository cloned at `~/dev/deepseek-harness` when following local development conventions.

## Release

- **GitHub Actions (OIDC Trusted Publishing)**: tag `vX.Y.Z` matching `package.json` `version` and push the tag (or create a GitHub release with `gh release create vX.Y.Z` using `.github/release_template.md`). `.github/workflows/release.yml` verifies, builds, tests, and runs `npm publish`. Requires configuring `release.yml` as a Trusted Publisher on npm for `dsh-teammate`.
- **Local token release**: `NPM_TOKEN=<token> [NPM_OTP=<code>] pnpm run release [patch|minor]` runs `scripts/publish.sh`, which builds and publishes with `--access public`.

## License

Apache-2.0
