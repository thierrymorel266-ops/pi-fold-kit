/**
 * pi-fold-kit — display-only tool folding and adaptive diff rendering for Pi.
 *
 * - Built-in tools (read/grep/find/ls/bash/edit/write) keep their prompt-safe
 *   Definition bases and execution behavior; only renderCall/renderResult are wrapped.
 * - Third-party extensions can integrate without package coupling via
 *   `Symbol.for("pi-fold-kit.api.v1")` / `Symbol.for("pi-fold-kit.pending.v1")`.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { loadFoldKitConfig, resolveFoldKitConfigPath } from "./src/config.ts";
import { setFoldKitDebugLogPath } from "./src/debug-logger.ts";
import { registerBuiltInFoldOverrides } from "./src/builtin-overrides.ts";
import {
  installFoldKitApi,
  uninstallFoldKitApi,
  type FoldKitApi,
} from "./src/decorate-api.ts";
import { DEFAULT_FOLD_KIT_CONFIG, type FoldKitConfig } from "./src/types.ts";
import { installToolExecutionComponentPatch } from "./src/tool-execution-patch.ts";
import { disposeBashCallRendering } from "./src/bash-call-renderer.ts";

function configsDiffer(a: FoldKitConfig, b: FoldKitConfig): boolean {
  return (
    a.enabled !== b.enabled ||
    a.previewLines !== b.previewLines ||
    a.foldBuiltins !== b.foldBuiltins ||
    a.compactPadding !== b.compactPadding ||
    a.showExpandHint !== b.showExpandHint ||
    a.diffViewMode !== b.diffViewMode ||
    a.diffIndicatorMode !== b.diffIndicatorMode ||
    a.diffSplitMinWidth !== b.diffSplitMinWidth ||
    a.diffCollapsedLines !== b.diffCollapsedLines ||
    a.diffWordWrap !== b.diffWordWrap ||
    a.expandedPreviewMaxLines !== b.expandedPreviewMaxLines ||
    JSON.stringify(a.categories) !== JSON.stringify(b.categories) ||
    JSON.stringify(a.perTool) !== JSON.stringify(b.perTool) ||
    JSON.stringify(a.excludedTools) !== JSON.stringify(b.excludedTools)
  );
}

export function buildStarterConfigJson(): string {
  const starter = {
    enabled: DEFAULT_FOLD_KIT_CONFIG.enabled,
    foldBuiltins: DEFAULT_FOLD_KIT_CONFIG.foldBuiltins,
    compactPadding: DEFAULT_FOLD_KIT_CONFIG.compactPadding,
    showExpandHint: DEFAULT_FOLD_KIT_CONFIG.showExpandHint,
    previewLines: DEFAULT_FOLD_KIT_CONFIG.previewLines,
    diffViewMode: DEFAULT_FOLD_KIT_CONFIG.diffViewMode,
    diffIndicatorMode: DEFAULT_FOLD_KIT_CONFIG.diffIndicatorMode,
    diffSplitMinWidth: DEFAULT_FOLD_KIT_CONFIG.diffSplitMinWidth,
    diffCollapsedLines: DEFAULT_FOLD_KIT_CONFIG.diffCollapsedLines,
    diffWordWrap: DEFAULT_FOLD_KIT_CONFIG.diffWordWrap,
    expandedPreviewMaxLines: DEFAULT_FOLD_KIT_CONFIG.expandedPreviewMaxLines,
    categories: DEFAULT_FOLD_KIT_CONFIG.categories,
    perTool: {},
    excludedTools: [],
  };
  return JSON.stringify(starter, null, 2) + "\n";
}

export default function foldKitExtension(pi: ExtensionAPI): void {
  const initial = loadFoldKitConfig();
  setFoldKitDebugLogPath(initial.config.debugLogPath);

  let config: FoldKitConfig = initial.config;
  let activeConfigPath = initial.path;
  let configExists = initial.exists;
  const getConfig = (): FoldKitConfig => config;

  const syncConfigFromDisk = (): { changed: boolean; error?: string } => {
    const loaded = loadFoldKitConfig();
    activeConfigPath = loaded.path;
    configExists = loaded.exists;
    if (loaded.error) {
      return { changed: false, error: loaded.error };
    }
    if (configsDiffer(config, loaded.config)) {
      config = loaded.config;
      setFoldKitDebugLogPath(config.debugLogPath);
      return { changed: true };
    }
    return { changed: false };
  };

  pi.registerCommand("fold-kit", {
    description: "Inspect or initialize pi-fold-kit display configuration (status | init [--force] | reload)",
    handler: async (rawArgs, ctx) => {
      const parts = rawArgs.trim().split(/\s+/).filter(Boolean);
      const sub = (parts[0] ?? "status").toLowerCase();

      if (sub === "init") {
        const force = parts.includes("--force");
        const target = resolveFoldKitConfigPath();
        if (existsSync(target) && !force) {
          ctx.ui.notify(
            `Config already exists at ${target}\nPass \`/fold-kit init --force\` to overwrite.`,
            "info",
          );
          return;
        }
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, buildStarterConfigJson(), "utf8");
        const res = syncConfigFromDisk();
        ctx.ui.notify(
          `Wrote starter config to ${target}${res.error ? `\n(${res.error})` : ""}`,
          "info",
        );
        return;
      }

      if (sub === "reload") {
        const prevEnabled = config.enabled;
        const prevFoldBuiltins = config.foldBuiltins;
        const res = syncConfigFromDisk();
        if (res.error) {
          ctx.ui.notify(res.error, "error");
          return;
        }
        const needsPiReload =
          prevEnabled !== config.enabled || prevFoldBuiltins !== config.foldBuiltins;
        ctx.ui.notify(
          `Reloaded config from ${activeConfigPath}.${needsPiReload ? " Run /reload to apply enabled/foldBuiltins changes." : ""}`,
          "info",
        );
        return;
      }

      if (sub !== "status") {
        ctx.ui.notify("Usage: /fold-kit [status | init [--force] | reload]", "warning");
        return;
      }

      syncConfigFromDisk();
      const cats = Object.entries(config.categories)
        .map(([k, v]) => `${k}=${v}`)
        .join(", ");
      ctx.ui.notify(
        [
          `pi-fold-kit config: ${activeConfigPath} (${configExists ? "exists" : "using defaults; run /fold-kit init to create"})`,
          `  enabled=${config.enabled} · foldBuiltins=${config.foldBuiltins} · compactPadding=${config.compactPadding} · diffViewMode=${config.diffViewMode}`,
          `  categories: ${cats}`,
          `  excludedTools: ${config.excludedTools.length > 0 ? config.excludedTools.join(", ") : "(none)"}`,
        ].join("\n"),
        "info",
      );
    },
  });

  if (!initial.config.enabled) {
    return;
  }

  let foldApi: FoldKitApi | undefined;
  const uninstallToolExecutionPatch = installToolExecutionComponentPatch(getConfig);
  foldApi = installFoldKitApi(getConfig);

  pi.on("session_start", async (_event, ctx) => {
    syncConfigFromDisk();
    registerBuiltInFoldOverrides(pi, getConfig, ctx?.cwd);
    disposeBashCallRendering();
  });

  pi.on("before_agent_start", async () => {
    syncConfigFromDisk();
  });

  pi.on("session_shutdown", (event: { reason?: string }) => {
    if (event?.reason === "reload") {
      disposeBashCallRendering();
      uninstallToolExecutionPatch();
      if (foldApi) {
        uninstallFoldKitApi(foldApi);
        foldApi = undefined;
      }
    }
  });
}
