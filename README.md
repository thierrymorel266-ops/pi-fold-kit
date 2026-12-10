# pi-fold-kit

Display-only tool folding and adaptive diff rendering for [Pi Coding Agent](https://github.com/earendil-works/pi).

`pi-fold-kit` 是一款专注于**只改显示层、不改模型工具提示词与执行语义**的 Pi 工具折叠与自适应 Diff 渲染扩展。它会在保留工具原有 `promptSnippet`、`promptGuidelines`、参数 Schema 与 `execute` 逻辑的前提下，折叠冗长的工具输出，并在 `Ctrl+O` 展开时还原完整视图。

---

## Features / 核心特性

- **Prompt-Safe Built-in Folding / 提示词安全的内置工具折叠**
  - Wraps `read`, `grep`, `find`, `ls`, `bash`, `edit`, and `write` from Pi's canonical `*ToolDefinition` factories without stripping `promptSnippet` or `promptGuidelines`.
  - Respects first-wins ownership: if another extension already overrides a built-in tool, `pi-fold-kit` skips it automatically.
- **Adaptive Split & Unified Diffs / 自适应分栏与单栏 Diff**
  - Defaults to `diffViewMode: "auto"`: renders side-by-side split diffs when terminal width `>= 120` columns and cleanly falls back to unified diffs on narrower panes, complete with line numbers, inline token highlights, and live pending edit/write previews.
- **5 Display Modes / 5 种折叠模式**
  - `summary` · `count` · `preview` · `inline` (merges status onto the call header line) · `none`, configurable globally by category (`read`, `search`, `bash`, `edit`, `custom`, `mcp`) or per tool (`perTool`).
- **Conflict-Safe & Reload-Safe / 防冲突与热重载安全**
  - Registers only a single management command (`/fold-kit`), zero global keybindings, and restores prototype & tool descriptors cleanly on `/reload`.
  - `compactPadding` (zeroing extra tool-box vertical padding) is guarded and can be disabled in config if another UI plugin styles the same component.
- **Zero-Dependency Extension Protocol / 无耦合全局协议 (`pi-fold-kit.api.v1`)**
  - Other Pi extensions can opt in dynamically via `Symbol.for("pi-fold-kit.api.v1")` regardless of extension load order.

---

## Installation / 安装

> `pi-fold-kit` works out of the box with conservative defaults and never touches your `settings.json` unless you run `pi install`.

```bash
# Install from npm (Pi Package Marketplace)
pi install npm:pi-fold-kit

# Or install directly from GitHub
pi install git:github.com/thierrymorel266-ops/pi-fold-kit

# Or try once without modifying settings.json
pi -e npm:pi-fold-kit
```

---

## Configuration & Conflict Avoidance / 自定义设置与冲突排查

By default, `pi-fold-kit` looks for config at:

```text
~/.pi/agent/pi-fold-kit/config.json
```

(Override with `PI_FOLD_KIT_CONFIG=/path/to/config.json` or `PI_CODING_AGENT_DIR`.)

### Recommended First-Time Setup / 首次使用建议

Run inside Pi:

```text
/fold-kit init     # Generates starter config.json if it does not exist yet
/fold-kit status   # Shows active config path, categories, and excludedTools
/fold-kit reload   # Hot-reloads edited config.json from disk
```

### Configuration Options / 配置项说明

See [`config/config.example.json`](./config/config.example.json) and [`config/config.schema.json`](./config/config.schema.json).

| Key | Default | Description |
|---|---|---|
| `enabled` | `true` | Master toggle (changing from `false` requires Pi `/reload`) |
| `foldBuiltins` | `true` | Wrap built-in tools (`false` if another plugin owns built-in rendering) |
| `compactPadding` | `true` | Remove extra vertical padding on tool blocks (`false` if another TUI plugin conflicts) |
| `diffViewMode` | `"auto"` | `"auto"` (split when `>= diffSplitMinWidth`, else unified) \| `"split"` \| `"unified"` |
| `diffIndicatorMode` | `"bars"` | `"bars"` (`▌`) \| `"classic"` (`+`/`-`) \| `"none"` |
| `diffSplitMinWidth` | `120` | Minimum terminal columns for split diff in `"auto"` mode |
| `diffCollapsedLines` | `24` | Max diff lines rendered when collapsed |
| `diffWordWrap` | `true` | Wrap long lines inside diff blocks |
| `expandedPreviewMaxLines` | `4000` | Safety cap when expanded (`Ctrl+O`) |
| `previewLines` | `8` | Line count shown in `"preview"` mode |
| `showExpandHint` | `true` | Show `• Ctrl+O to expand` when output is truncated |
| `categories` | `search: count`, others `summary` | Mode for `read`, `search`, `bash`, `edit`, `custom`, `mcp` |
| `perTool` | `{}` | Per-tool `{ outputMode, foldCall }` overrides |
| `excludedTools` | `[]` | Array of tool names left completely untouched by `pi-fold-kit` |

> **Tip if you hit a plugin conflict:**
> - Set `"foldBuiltins": false` if you already use another tool-display extension for built-ins.
> - Set `"compactPadding": false` if another TUI theme extension wraps `ToolExecutionComponent`.
> - Add specific conflicting tool names to `"excludedTools": ["tool_name"]`.

---

## Integrating Your Own Extension (`pi-fold-kit.api.v1`) / 第三方扩展接入协议

Extensions can integrate with `pi-fold-kit` without adding it to `dependencies` by using `Symbol.for("pi-fold-kit.api.v1")` and `Symbol.for("pi-fold-kit.pending.v1")`:

```ts
const FOLD_KIT_API_KEY = Symbol.for("pi-fold-kit.api.v1");
const FOLD_KIT_PENDING_KEY = Symbol.for("pi-fold-kit.pending.v1");

export function attachFoldKit<T>(tool: T, adapter: Record<string, unknown>): T {
  const g = globalThis as Record<symbol, any>;
  const api = g[FOLD_KIT_API_KEY];
  if (api?.version === 1 && typeof api.decorateTool === "function") {
    return api.decorateTool(tool, adapter);
  }
  const queue = Array.isArray(g[FOLD_KIT_PENDING_KEY]) ? g[FOLD_KIT_PENDING_KEY] : [];
  queue.push({ tool, adapter });
  g[FOLD_KIT_PENDING_KEY] = queue;
  return tool;
}
```

Supported `adapter` hooks include `kind`, `overrideExistingRenderers`, `resolveCategory(args)`, `resolveToolName(args)`, `formatCallLine(args, theme, context)`, `inlineStatusFormatter(result, options, theme, context)`, and `getEditDiff(args, result, context)`.

---

## Development / 开发与测试

```bash
npm run check   # TypeScript strict typecheck
npm test        # Node built-in test runner
npm run verify  # check + test
```

License: [MIT](./LICENSE)
