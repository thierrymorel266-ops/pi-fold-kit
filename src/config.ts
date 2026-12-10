/**
 * Config loading and normalization for pi-fold-kit.
 *
 * Reads `~/.pi/agent/pi-fold-kit/config.json` (or `PI_FOLD_KIT_CONFIG`),
 * picking up edits on `session_start`, `before_agent_start`, or `/fold-kit reload`.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { resolvePiAgentDir } from "./agent-dir.ts";
import {
  DEFAULT_FOLD_KIT_CONFIG,
  FOLD_OUTPUT_MODES,
  type FoldKitConfig,
  type FoldOutputMode,
  type FoldToolOverride,
} from "./types.ts";

export interface LoadedFoldKitConfig {
  config: FoldKitConfig;
  path: string;
  exists: boolean;
  error?: string;
}

export function resolveFoldKitConfigPath(): string {
  const override = process.env.PI_FOLD_KIT_CONFIG?.trim();
  if (override) return override;
  return join(resolvePiAgentDir(), "pi-fold-kit", "config.json");
}

function normalizeOutputMode(value: unknown, fallback: FoldOutputMode): FoldOutputMode {
  if (typeof value === "string" && (FOLD_OUTPUT_MODES as readonly string[]).includes(value)) {
    return value as FoldOutputMode;
  }
  return fallback;
}

function normalizeToolOverride(value: unknown): FoldToolOverride | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const outputMode =
    record.outputMode !== undefined
      ? normalizeOutputMode(record.outputMode, "summary")
      : undefined;
  const foldCall = typeof record.foldCall === "boolean" ? record.foldCall : undefined;
  if (outputMode === undefined && foldCall === undefined) {
    return undefined;
  }
  return { outputMode, foldCall };
}

function normalizeNonNegativeInteger(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : fallback;
}

function normalizeDiffViewMode(
  value: unknown,
  fallback: FoldKitConfig["diffViewMode"],
): FoldKitConfig["diffViewMode"] {
  return value === "auto" || value === "split" || value === "unified" ? value : fallback;
}

function normalizeDiffIndicatorMode(
  value: unknown,
  fallback: FoldKitConfig["diffIndicatorMode"],
): FoldKitConfig["diffIndicatorMode"] {
  return value === "bars" || value === "classic" || value === "none" ? value : fallback;
}

export function normalizeFoldKitConfig(raw: unknown): FoldKitConfig {
  const base = DEFAULT_FOLD_KIT_CONFIG;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return base;
  }
  const record = raw as Record<string, unknown>;
  const categoriesRaw = record.categories as Record<string, unknown> | undefined;

  const perTool: Record<string, FoldToolOverride> = {};
  const perToolRaw = record.perTool;
  if (perToolRaw && typeof perToolRaw === "object" && !Array.isArray(perToolRaw)) {
    for (const [name, value] of Object.entries(perToolRaw as Record<string, unknown>)) {
      const normalized = normalizeToolOverride(value);
      if (normalized) {
        perTool[name] = normalized;
      }
    }
  }

  const excludedTools = Array.isArray(record.excludedTools)
    ? (record.excludedTools as unknown[]).filter(
        (entry): entry is string => typeof entry === "string" && entry.trim().length > 0,
      )
    : [];

  const debugLogPath =
    typeof record.debugLogPath === "string" && record.debugLogPath.trim().length > 0
      ? record.debugLogPath.trim()
      : undefined;

  return {
    enabled: typeof record.enabled === "boolean" ? record.enabled : base.enabled,
    previewLines: normalizeNonNegativeInteger(record.previewLines, base.previewLines),
    foldBuiltins: typeof record.foldBuiltins === "boolean" ? record.foldBuiltins : base.foldBuiltins,
    compactPadding:
      typeof record.compactPadding === "boolean" ? record.compactPadding : base.compactPadding,
    showExpandHint:
      typeof record.showExpandHint === "boolean" ? record.showExpandHint : base.showExpandHint,
    diffViewMode: normalizeDiffViewMode(record.diffViewMode, base.diffViewMode),
    diffIndicatorMode: normalizeDiffIndicatorMode(
      record.diffIndicatorMode,
      base.diffIndicatorMode,
    ),
    diffSplitMinWidth: normalizeNonNegativeInteger(
      record.diffSplitMinWidth,
      base.diffSplitMinWidth,
    ),
    diffCollapsedLines: normalizeNonNegativeInteger(
      record.diffCollapsedLines,
      base.diffCollapsedLines,
    ),
    diffWordWrap:
      typeof record.diffWordWrap === "boolean" ? record.diffWordWrap : base.diffWordWrap,
    expandedPreviewMaxLines: normalizeNonNegativeInteger(
      record.expandedPreviewMaxLines,
      base.expandedPreviewMaxLines,
    ),
    perTool,
    excludedTools,
    debugLogPath,
    categories: {
      read: normalizeOutputMode(categoriesRaw?.read, base.categories.read),
      search: normalizeOutputMode(categoriesRaw?.search, base.categories.search),
      bash: normalizeOutputMode(categoriesRaw?.bash, base.categories.bash),
      edit: normalizeOutputMode(categoriesRaw?.edit, base.categories.edit),
      custom: normalizeOutputMode(categoriesRaw?.custom, base.categories.custom),
      mcp: normalizeOutputMode(categoriesRaw?.mcp, base.categories.mcp),
    },
  };
}

export function isToolExcluded(config: FoldKitConfig, toolName: string): boolean {
  return config.excludedTools.includes(toolName);
}

export function loadFoldKitConfig(configPath = resolveFoldKitConfigPath()): LoadedFoldKitConfig {
  try {
    if (!existsSync(configPath)) {
      return { config: DEFAULT_FOLD_KIT_CONFIG, path: configPath, exists: false };
    }
    const raw = JSON.parse(readFileSync(configPath, "utf-8")) as unknown;
    return { config: normalizeFoldKitConfig(raw), path: configPath, exists: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      config: DEFAULT_FOLD_KIT_CONFIG,
      path: configPath,
      exists: existsSync(configPath),
      error: `[pi-fold-kit] failed to read config (${configPath}): ${message}`,
    };
  }
}
