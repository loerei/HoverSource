# hoversource

## 1.1.5

### Patch Changes

- 388ec58: Allow scoped npm package paths (`@hoversource/...`), common filesystem characters (`+`, `()`, `[]`, `~`), and Unicode path segments in `validateSafePath` while continuing to reject path traversal, control characters, and shell metacharacters.
- @hoversource/client-injector@1.1.5
  - @hoversource/companion-server@1.1.5
  - @hoversource/overlay-core@1.1.5

## 1.1.4

### Patch Changes

- 9bfeda3: Fix WebSocket proxy upgrade forwarding writing `proxyHead` back to the upstream server socket instead of the client socket, which caused `WS_ERR_EXPECTED_MASK` crashes on Vite and other dev servers.
- @hoversource/client-injector@1.1.4
  - @hoversource/companion-server@1.1.4
  - @hoversource/overlay-core@1.1.4

## 1.1.3

### Patch Changes

- ec22b81: Add MIT license, README, and npm package metadata across all published packages via prepack/postpack asset sync.
- @hoversource/client-injector@1.1.3
  - @hoversource/companion-server@1.1.3
  - @hoversource/overlay-core@1.1.3

## 1.1.2

### Patch Changes

- cc09b88: Declare `@hoversource/overlay-core` as a runtime dependency of `hoversource` and `@hoversource/companion-server` and resolve `overlay.bundle.js` via Node module resolution (`createRequire`) so global npm/pnpm installs locate the overlay bundle reliably.
- @hoversource/client-injector@1.1.2
  - @hoversource/companion-server@1.1.2
  - @hoversource/overlay-core@1.1.2

## 1.1.1

### Patch Changes

- a304248: Scope CDP overlay injection and config broadcasts with `allowedOrigins`/`targetFilter`, probe `/json/version` to avoid hijacking non-Electron browsers on port `9222`, and disable unused CDP broadcasts in non-Electron CLI modes unless `--debug-port` is explicitly passed.
- 0050942: Allow the Layer Picker (`Alt+Shift+Scroll`) to discover and inspect visible `pointer-events: none` elements under the cursor via bounded geometry hit-testing without mutating page styles.
- @hoversource/client-injector@1.1.1
  - @hoversource/companion-server@1.1.1

## 1.1.0

### Minor Changes

- fa126bd: Compact HoverSource clipboard metadata output losslessly across Inspector (`Alt+C`, `Alt+Shift+C`) and Design (`Alt+X`) modes by normalizing workspace-relative paths under a single `Root:` header, grouping `Parent Styles` per element, merging duplicate dimension and `overflow-x`/`overflow-y` lines, and deduplicating shared ancestor chains across layers.
- 1f1668c: Replace flat metadata filter defaults with preset-based `metadataFilter` configuration (`full`, `source-locate` default, `layout-styles`, `minimal`), `.hoversourcerc` schema v2 migration (`v1 -> v2`), repo-local and global custom filter presets (`hs config filter-preset`, `/filter-presets*`, and Dashboard controls), and `Ctrl+Alt+D` preset selection with automatic `Custom` detachment and inline `Save as Preset` (overwrite or new name, local/global fallback).
- 43e7735: Add Changesets monorepo versioning, automated npm/GitHub Release workflow, `.hoversourcerc` `schemaVersion` migration, `-V`/`--version`, non-blocking update notifier, and `hs update` command (alongside static scan-scoping and CLI help updates).

### Patch Changes

- 89ca262: Allow metadata filter preset routes and scoped global `metadataFilter` updates over the CDP bridge, add real-time SSE config synchronization to the web dashboard, and harden `Ctrl+Alt+D` UX (`Retry` action, repo-override notice, `×`/`Escape` close, viewport drag clamping, `<select>` shortcut safety, and theme-aware `<option>` styles).
- 9bedb6e: Prevent `$HOME` `.hoversourcerc` from overriding active named presets as a pseudo-local repo config, guard `$HOME` local writes/deletes, and suppress expected `ECONNREFUSED` CDP target query logs when no browser debug target is listening.
- ca3740c: Disable stale keep-alive socket reuse on reverse-proxy upstream requests, abort upstream requests on early client close, and format `AggregateError` details in proxy error logs.
- @hoversource/client-injector@1.1.0
  - @hoversource/companion-server@1.1.0
