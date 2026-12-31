# Compatibility

Decisions and declared limitations `dsh-teammate` holds on supported `@deepseek-ai/dsh` releases, with evidence pointers into the dsh source tree (`dsh:` paths). Unlisted behavior is read from the code and manifest, not restated here. Source wins over this page.

Last verified: **2026-12-31** (`dsh-teammate` `0.1.0`, against the local `deepseek-harness` checkout and `dsh-v0.3.0-rc.5` tag).

## 1 · Admission and peer decisions

- Admission builds since `dsh-v0.3.0-rc.5` evaluate `engines.dsh` when present, alone, using `semver.satisfies(runtimeVersion, range, { includePrerelease: true })` and ignore `@deepseek-ai/dsh*` `peerDependencies` (`dsh: packages/boot/app-boot/src/plugin-compatibility.ts`). Keep `@deepseek-ai/dsh*` peers undeclared so `engines.dsh` alone carries the declared supported set.
- Host imports `@deepseek-ai/cordis` for types only, yet keeps the blueprint's `@deepseek-ai/cordis` peer range: DSH profile installs run pnpm with `autoInstallPeers: false` in the profile workspace (`dsh: packages/boot/app-boot/src/profile.ts` `PROFILE_PNPM_WORKSPACE`), so pnpm does not fetch a second Cordis copy into the profile.

## 2 · Host logging decision

- Host logs with `console.log` rather than `ctx.logger.info`. Cordis `Logger._method` dispatches only to registered `LoggerService.exporters`; the built-in default exporter only appends to an in-memory ring `buffer` and never writes to stdout/stderr (`dsh: vendor/cordis/src/logger.ts`), and dsh boot's own exporter only collects warn/error entries into an in-memory startup diagnostics array (`dsh: packages/boot/app-boot/src/index.ts` `boot`). `console.log` writes directly to the host process output stream.

## 3 · Client slot, portal, and style lifecycle decisions

- Slot choice: `conversation.input.overlay` is a `kind: 'list'`, `scope: 'session'` slot with `replaceRisk: none` (`dsh: packages/client/ui-conversation/src/client/contract/slots.ts`). Registering into a list slot adds a sibling entry rather than shadowing shipped UI, unlike the enclosing `conversation.composer.bar` / `conversation.session` `single` slots. `slots.inject` waits for slot declaration and re-attaches across declaration epochs (`dsh: packages/client/ui-renderer/src/client/registry.ts` `inject`), so no hard dependency on load order or `dsh.client.inject` completeness is required beyond Cordis `slots`.
- Portal requirement: composer slot contracts state that fixed overlays must portal to `document.body` because the docked composer establishes containing/overflow contexts (`dsh: packages/client/ui-conversation/src/client/contract/slots.ts` purpose strings, `dsh: packages/client/ui-conversation/src/client/skeleton/InputBar.module.css` `.overlayAnchor`). A `document.body` portal escapes those contexts and inherits global unscoped CSS.
- Disposal composition: `slots.inject` manages an outer controller `ctx.effect` and runs its callback inside a nested `ctx.effect`, which requires the callback to return a synchronous disposer `() => void` or an iterable of disposers (`dsh: packages/client/ui-renderer/src/client/registry.ts` `SlotInjectionEffect`, `inject`). `slots.register` returns `() => void`, and Cordis disposers are idempotent (`dsh: vendor/cordis/src/fiber.ts` `effect` / `_disposables`), so returning `slots.register`'s disposer from the `slots.inject` callback and the `slots.inject` disposer from `ctx.effect` tears down cleanly under plugin unload and HMR.
- Style ownership: modern hosts' `DocumentStyles` creates and removes its own `<style data-plugin data-path>` elements from `meta().stylesheets` (`dsh: packages/client/ui-renderer/src/client/styles/document-styles.ts` `reconcile`/`dispose`), and applies them unscoped unless the module record opts into `isolation.style` (`dsh: packages/client/modules/src/protocol.ts`). When `ctx.get('modules')` lacks the `subscribeModules` + `activeRecords` face, `installFallbackStyles` instead reuses and updates `<style data-plugin-css>` tags by id and intentionally leaves them in `document.head` across fiber dispose (blueprint `styleSheets.ts` HMR contract: style tags survive dispose for the host's style/HMR owner to claim). Declared consequence: on such non-`DocumentStyles` hosts, fallback style tags are not removed on plugin unload and clear on page reload.

## 4 · Declared placement limitations

- Session scope: `InputBar` renders `conversation.input.overlay` only when `sessionId !== undefined` (`dsh: packages/client/ui-conversation/src/client/skeleton/InputBar.tsx`). On a cold-start home view with no session selected (`sessionId === undefined`), the badge does not render until a session exists; it renders for both a blank session's hero composer and an active conversation, and unmounts when leaving a main panel that mounts `InputBar`.
- Viewport-relative corner: the badge is `position: fixed` under `document.body`, so its bottom-right inset is measured against the browser viewport (the chat window's bottom-right). When the right sidebar is open, the badge stays at the window's bottom-right rather than tracking the narrower chat column's right edge.
