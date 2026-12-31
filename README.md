# dsh-teammate

A minimal [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) starter plugin.

What it does:

- **Host** (`src/host/index.ts`): prints `hello dsh-teamate` to the host process console on activation (`console.log`, so it reaches the terminal directly).
- **Client** (`src/client/index.ts`): renders `hello dsh-teamate` at the bottom-right of the chat page. It registers into the `conversation.input.overlay` list slot and portals a fixed, non-interactive (`pointer-events: none`) badge to `document.body`.
- **Sidebar entry & page** (`src/client/teamPanel.tsx`): adds a **TeamMate** row to the left sidebar panel list (`sidebar.panellist`, `order: 30`, icon from `icon.svg`) and a matching main page (`main` keyed slot, `key: 'dsh-teammate'`) showing a TeamMate title. The row can be unpinned into the sidebar's **More** menu with the host's built-in pin control; pin choices reset when the plugin reloads.

## Install

In DeepSeek Harness, open **Plugins** → **Add plugin**, type `dsh-teammate`, and click **Install**.

To install from a local checkout instead, open **Plugins** → **Add plugin** and choose this directory.

## Development

Toolchain: Node.js `^22.19.0 || >=24.0.0`, pnpm, and Bun `>=1.5.0` (provisioned via `devEngines.runtime`).

```sh
pnpm install          # installs deps, sets up husky, builds lib/
pnpm run build        # emits minified lib/index.js (Node ESM) and lib/client.js (ModuleLoader factory)
pnpm run watch        # lean incremental rebuilds into lib/
pnpm run web          # restart local `dsh web --no-open` and record its tokenized URL in .tmp/dsh-web-url.txt
pnpm run check        # fmt + lint:fix + typecheck + coverage tests (100% per-file line/function gate)
pnpm test             # bun test with lcov coverage and threshold report
```

When developing inside a local `deepseek-harness` clone, `pnpm run webdev` runs `pnpm dsh web --no-open` from `~/dev/deepseek-harness`.

## Release

- **GitHub Actions (OIDC Trusted Publishing)**: tag `vX.Y.Z` matching `package.json` `version` and push the tag (or create a GitHub release with `gh release create vX.Y.Z` using `.github/release_template.md`). `.github/workflows/release.yml` verifies, builds, tests, and runs `npm publish`. Requires configuring `release.yml` as a Trusted Publisher on npm for `dsh-teammate`.
- **Local token release**: `NPM_TOKEN=<token> [NPM_OTP=<code>] pnpm run release [patch|minor]` runs `scripts/publish.sh`, which builds and publishes with `--access public`.

## License

Apache-2.0
