<div align="center">
  <img alt="HoverSource Banner" src="https://raw.githubusercontent.com/loerei/HoverSource/main/docs/assets/banner.svg?v=3" width="650">

  <p><b>Hover any UI element to get its source file, line number, and CSS origin.</b></p>

  [![CI](https://github.com/loerei/HoverSource/actions/workflows/ci.yml/badge.svg)](https://github.com/loerei/HoverSource/actions/workflows/ci.yml)
  [![npm](https://img.shields.io/npm/v/hoversource)](https://www.npmjs.com/package/hoversource)
  [![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
</div>

---

Finding which component and CSS rule rendered a DOM element usually means grepping through a large codebase or guessing from DevTools.

HoverSource attaches an overlay to a running web or Electron app in development mode. Hover an element to see its component name, source file, line/column, and CSS origin. Press `Alt + C` to copy that block to your clipboard for debugging or pasting directly into a coding agent.

## Quickstart

Install globally or run with `npx`:

```bash
npm install -g hoversource
# or
npx hoversource start
```

Run from your project root:

```bash
hs start
```

HoverSource reads `package.json`, starts your dev server, and attaches the overlay. Pass any `package.json` script name as the subcommand:

```bash
hs dev     # runs npm run dev
hs serve   # runs npm run serve
```

If your dev server is already running, attach through the reverse proxy instead:

```bash
hs --target=http://localhost:5173
```

## Capabilities

- **Inspector mode (default):** Hover any element to view its component name, source file path, line/column, CSS origin lines, and layout constraints.
- **Design mode (`Alt + X`):** Drag a crosshair to snap against nearby element edges, measure pixel offsets (`dX`, `dY`), and copy anchor selectors with CSS positioning rules.
- **Clipboard export (`Alt + C` / `Alt + Shift + C`):** Copies file coordinates, computed styles, CSS origins, and parent layout context. `Alt + Shift + C` copies the full ancestor layer stack and the element's HTML structure.
- **Freeze state (`Alt + P`):** Locks hover-triggered dropdowns, tooltips, and popovers in place so you can inspect them.
- **Inline field filters and presets (`Alt + Ctrl + D`):** Toggle which metadata fields are included in clipboard output, and switch global or per-repo shortcut/theme presets from the dashboard or CLI.
- **Cross-platform and strict CSP support:** Runs on Windows, macOS (with `Cmd`/`Option` shortcut support), and Linux, including Electron apps with strict Content Security Policies and Trusted Types.

## Benchmark: Natural Language vs. HoverSource Metadata

An AI coding agent (Gemini 3.5 Flash) ran UI style modification tasks across three prompt setups (logged with [chronicle-mcp](https://github.com/loerei/chronicle-mcp)):
1. **Prompt A:** Natural language description only.
2. **Prompt B:** Manual file path and component name.
3. **Prompt C:** HoverSource clipboard metadata block.

### Cal.com Monorepo (~7,700 source files, 10 tasks)
Full report: [Cal.com Benchmark Report](https://github.com/loerei/HoverSource/blob/main/benchmark-logs/calcom/calcom-benchmark.md)

| Metric | Natural Language (A) | File Path Only (B) | HoverSource Metadata (C) | Delta (C vs A) |
| :--- | :---: | :---: | :---: | :---: |
| **Task Achievement** | 60.0% (6/10) | 100.0% (10/10) | 100.0% (10/10) | **+66.7%** |
| **Avg Agent Steps** | 65.6 | 18.0 | 17.1 | **-73.9%** |
| **Avg Tool Calls** | 30.5 | 6.5 | 5.9 | **-80.7%** |
| **Avg Execution Time** | 142.0s | 44.2s | 16.4s | **-88.5%** (8.7x faster) |
| **Avg Cumulative Input Tokens** | 651,681 | 37,858 | 35,733 | **-94.5%** (18.2x fewer tokens) |
| **Avg Peak Context Window** | 28,257 | 7,372 | 6,486 | **-77.0%** |

![Cal.com Benchmark Chart](https://raw.githubusercontent.com/loerei/HoverSource/main/benchmark-logs/calcom/calcom-benchmark-chart.png)

### YumeShelf Electron App (~200 source files, 5 tasks)
Full report: [YumeShelf Benchmark Report](https://github.com/loerei/HoverSource/blob/main/benchmark-logs/yumeshelf/yumeshelf-benchmark.md)

| Metric | Natural Language (A) | File Path Only (B) | HoverSource Metadata (C) | Delta (C vs A) |
| :--- | :---: | :---: | :---: | :---: |
| **Task Achievement** | 100.0% (5/5) | 100.0% (5/5) | 100.0% (5/5) | - |
| **Avg Agent Steps** | 34.4 | 22.0 | 26.0 | **-24.4%** |
| **Avg Tool Calls** | 15.2 | 8.8 | 11.0 | **-27.6%** |
| **Avg Execution Time** | 34.4s | 38.8s | 24.8s | **-27.9%** (1.4x faster) |
| **Avg Cumulative Input Tokens** | 118,354 | 44,382 | 61,255 | **-48.2%** (1.9x fewer tokens) |
| **Avg Peak Context Window** | 14,140 | 8,589 | 9,984 | **-29.4%** |

![YumeShelf Benchmark Chart](https://raw.githubusercontent.com/loerei/HoverSource/main/benchmark-logs/yumeshelf/yumeshelf-benchmark-chart.png)

## Framework Support

| Metadata Field | React | Vue | Svelte | Angular | SolidJS | Preact | Astro | Vanilla |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Component Name** | Resolved | Resolved | Resolved | Resolved | Resolved | Resolved | Resolved | Fallback (DOM tag) |
| **File Path** | Resolved | Resolved | Resolved | Unresolved / Resolved\* | Resolved | Resolved | Resolved | Resolved\*\* |
| **Line Number** | Resolved | None / Resolved\* | Resolved | None / Resolved\* | Resolved | Resolved | Resolved | Resolved\*\* |
| **Column Number** | Resolved | None / Resolved\* | Resolved | None / Resolved\* | Resolved | Resolved | Resolved | Resolved\*\* |
| **Tag Name & Classes** | Resolved | Resolved | Resolved | Resolved | Resolved | Resolved | Resolved | Resolved |

\* *Vue and Angular require compile-time template source tagging for line and column numbers. Other frameworks resolve out of the box in development mode.*

\*\* *Vanilla JS/TS resolves dynamic elements via V8 stack traces (`document.createElement`, `innerHTML`) and static template elements (`src/index.html`, `index.html`) via in-memory AST mapping.*

### Next.js & React Server Components (RSC)
For Next.js 14+ projects, HoverSource temporarily patches React development runtimes on disk to resolve source locations for SSR and RSC components, then restores patched files on shutdown.

### Vanilla JS/TS
- **Dynamic DOM elements:** Captures V8 call stacks on `document.createElement` and `innerHTML` to map created elements back to script coordinates (e.g. `src/renderer/game-cards.ts:29:18`).
- **Static HTML elements:** Scans template HTML files (`src/index.html`, `index.html`) on startup to match static tags, IDs, classes, and attributes in memory with no network requests.

## Electron Setup

Enable the remote debugging port in your Electron main process before `app.whenReady()`:

```typescript
import { app } from 'electron';

if (!app.isPackaged) {
  let port = '9222';
  const extraArgs = process.env.ELECTRON_EXTRA_LAUNCH_ARGS;
  if (extraArgs) {
    const match = extraArgs.match(/--remote-debugging-port=(\d+)/);
    if (match) port = match[1];
  }
  if (!app.commandLine.hasSwitch('remote-debugging-port')) {
    app.commandLine.appendSwitch('remote-debugging-port', port);
  }
}

app.whenReady().then(() => {
  // ...
});
```

If port `9222` is occupied by another browser (such as Chrome or Brave), HoverSource selects a free port automatically and passes it through `ELECTRON_EXTRA_LAUNCH_ARGS`.

## Configuration (`.hoversourcerc`)

By default, static CSS/HTML lookup ignores dot-directories (`.scratch`, `.next`), `node_modules`, build output folders, and `.gitignore` entries. In monorepos with multiple frontend packages, scope the scan explicitly with a `.hoversourcerc` file at the project root:

```json
{
  "include": ["src", "packages/ui/src"],
  "ignore": ["*.generated.css"],
  "respectGitignore": true
}
```

You can also set keys from the CLI (`hs config set include '["src","packages/ui/src"]'`) or ask a coding agent to generate it from `hs --help`:

```text
Run `hs --help`, inspect the repository layout, and configure `.hoversourcerc` for CSS/HTML lookup (`include` / `ignore` / `respectGitignore`) while preserving existing keys.
```

## Commands & Flags

### Commands

| Command | Description |
| :--- | :--- |
| `hs start` / `hs dev` / `hs serve` | Start a `package.json` script and attach HoverSource (web proxy or Electron CDP) |
| `hs restart` | Restart the running companion server |
| `hs dashboard` / `hs -d` | Open the companion configuration dashboard |
| `hs config [list\|show\|get\|set\|reset\|delete]` | Inspect or update `.hoversourcerc` (`--global`, `--local`, `--merged`, `--json`, `--dry-run`) |
| `hs config preset <list\|save\|use\|delete\|bind>` | Manage named global presets and optional repo preset bindings |
| `hs config filter-preset <list\|save\|use\|delete>` | Manage metadata field filter presets (`--global`, `--local`) |
| `hs update [--dry-run] [--json]` | Check npm for a newer `hoversource` release and update the global install |

### Flags

| Flag | Default | Description |
| :--- | :--- | :--- |
| `-p, --port=N` | `7300+` | Companion server port |
| `-t, --target=URL` | auto | Target dev server URL to proxy (e.g. `http://localhost:5173`) |
| `-e, --exec=CMD` | auto | Command to launch target app (e.g. `"npm run dev"`, `"electron ."`) |
| `-r, --root=PATH` | cwd | Project root directory |
| `--proxy-port=N` | target port + 10000 | Proxy port in web mode |
| `--dev-port=N` | auto | Override detected dev server port |
| `--debug-port=N` | `9222+` | CDP debug port in Electron mode |
| `--auto-resolve` | `false` | Resolve port conflicts automatically (terminate blocking process or shift debug port) |
| `--https` | `false` | Serve web proxy over local HTTPS using HoverSource Root CA |
| `-d, --dashboard` | off | Open config dashboard on start (or standalone) |

## Clipboard Output

### Single Element (`Alt + C`)

```markdown
* **Component**: `ChatThreadView`
* **Element**: `button.persona-card__action-button` ➔ [Source: `workspace.css` (Line: 60, Column: 1)]
* **File Path**: `src/features/chat/ChatThreadView.tsx` (Line: 659, Column: 5)
* **Framework**: React
* **Dimensions**: 1485x1044
* **Key Styles**:
  - Color: `rgb(255, 255, 255)`
  - Background: `rgba(0, 0, 0, 0)`
  - Box Shadow: `none`
  - Margin: `0px` | Padding: `20px 44px 26px`
  - Display: `flex` (direction: column)
* **Parent Styles**:
  - `div.chat-thread__body` ➔ `mask-image: linear-gradient(rgba(0,0,0,0) 0%, rgb(0,0,0) 10px)` ➔ [Source: `workspace.css` (Line: 793, Column: 3)]
  - `div.chat-thread__body` ➔ `overflow-y: hidden`
  - `section.chat-thread` ➔ `overflow-y: hidden`
* **Layout Constraints**:
  - `flex: 1 1 0%`
  - `min-height: 0`
* **Source Comments**:
  - `Renders the scrollable message list for the active chat thread.`
* **Source Attributes**:
  - `data-testid="chat-thread-body"`
```

### Multi-Layer Stack (`Alt + Shift + C`)

```markdown
Found 3 layer(s), ordered from leaf (Layer 1) to root:

#### Layer 1/3: `div` (div)
* **Component**: `div`
* **Element**: `div.game-card.favorited`
* **File Path**: `src/components/GameCard.tsx` (Line: 12, Column: 4)
* **Framework**: React
* **Dimensions**: 213x252
* **Key Styles**:
  - Color: `rgb(255, 255, 255)`
  - Background: `rgb(42, 42, 42)`
  - Box Shadow: `rgba(255, 215, 0, 0.15) 0px 6px 25px 0px`
  - Margin: `0px` | Padding: `20px`
  - Display: `flex` (direction: column)
* **Layout Constraints**:
  - `position: relative`
  - `display: flex`

### Target Element HTML Structure (Layer 1)
```html
<div class="game-card favorited">
  <div class="game-icon">
    <svg></svg>
  </div>
  <div class="game-status"></div>
</div>
```
```

### Design Placement Metadata (`Alt + C` in Design Mode)

```markdown
* **Component**: `Card`
* **Element**: `div#login-card.card`
* **File Path**: `src/components/LoginCard.tsx` (Line: 122, Column: 5)
* **Framework**: React
* **Horizontal Anchor**:
  - Selector: `div#login-card.card`
  - Boundary: `Right-Edge`
  - Crosshair distance: `+123px`
* **Vertical Anchor**:
  - Selector: `div#login-card.card`
  - Boundary: `Top-Edge`
  - Crosshair distance: `+40px`

#### Layout Context
* **Anchor Element**: `div#login-card.card` (display: block)
* **Direct Parent of Anchor**: `div.sandbox-container` (display: flex)
* **USE THIS CSS**:
```css
position: absolute;
left: calc(100% + 123px);
top: 40px;
white-space: nowrap;
```
```

## Screenshots

<p align="center">
  <img src="https://raw.githubusercontent.com/loerei/HoverSource/main/assets/Screenshot%201.png" alt="HoverSource UI Metadata" width="48%">
  <img src="https://raw.githubusercontent.com/loerei/HoverSource/main/assets/Screenshot%204.png" alt="AI Agent Explaining Metadata" width="48%">
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/loerei/HoverSource/main/assets/Screenshot%203.png" alt="HoverSource Inspector Tooltip" width="80%">
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/loerei/HoverSource/main/assets/Screenshot%202.png" alt="HoverSource Configuration Dashboard" width="80%">
</p>

## License

MIT

a star on GitHub would be nice if you find it useful.
