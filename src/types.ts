/**
 * Configuration types for pi-fold-kit.
 *
 * Config defaults to `~/.pi/agent/pi-fold-kit/config.json` (or `PI_FOLD_KIT_CONFIG`).
 * All options are display-only; tool descriptions, schemas, and prompt metadata are never altered.
 */

/** How a folded tool result is rendered while collapsed. */
export type FoldOutputMode = "inline" | "summary" | "preview" | "count" | "none";

export type DiffViewMode = "auto" | "split" | "unified";
export type DiffIndicatorMode = "bars" | "classic" | "none";

export interface DiffPresentationConfig {
  diffViewMode: DiffViewMode;
  diffIndicatorMode: DiffIndicatorMode;
  diffSplitMinWidth: number;
  diffCollapsedLines: number;
  diffWordWrap: boolean;
  expandedPreviewMaxLines: number;
}

export const DEFAULT_DIFF_PRESENTATION_CONFIG: DiffPresentationConfig = {
  diffViewMode: "auto",
  diffIndicatorMode: "bars",
  diffSplitMinWidth: 120,
  diffCollapsedLines: 24,
  diffWordWrap: true,
  expandedPreviewMaxLines: 4000,
};

/** Default presentation modes by tool category. */
export interface FoldCategoryConfig {
  read: FoldOutputMode;
  search: FoldOutputMode;
  bash: FoldOutputMode;
  edit: FoldOutputMode;
  custom: FoldOutputMode;
  mcp: FoldOutputMode;
}

/** Per-tool presentation override. Undefined fields inherit from the tool's category. */
export interface FoldToolOverride {
  outputMode?: FoldOutputMode;
  /** Collapse the call header line (default true). */
  foldCall?: boolean;
}

export interface FoldKitConfig extends DiffPresentationConfig {
  enabled: boolean;
  /** Lines of output shown when outputMode is "preview". */
  previewLines: number;
  /** Wrap built-in tools (read/grep/find/ls/bash/edit/write). */
  foldBuiltins: boolean;
  /** Remove extra vertical box padding on tool call blocks (disable if another UI plugin conflicts). */
  compactPadding: boolean;
  /** Show "Ctrl+O to expand" hint when hidden lines exist. */
  showExpandHint: boolean;
  /** Per-tool overrides keyed by canonical or registered tool name. */
  perTool: Record<string, FoldToolOverride>;
  /** Tools left completely untouched by pi-fold-kit. */
  excludedTools: string[];
  /** Optional file path for diagnostic logs. */
  debugLogPath?: string;
  categories: FoldCategoryConfig;
}

export const DEFAULT_FOLD_KIT_CONFIG: FoldKitConfig = {
  enabled: true,
  previewLines: 8,
  foldBuiltins: true,
  compactPadding: true,
  showExpandHint: true,
  ...DEFAULT_DIFF_PRESENTATION_CONFIG,
  perTool: {},
  excludedTools: [],
  categories: {
    read: "summary",
    search: "count",
    bash: "summary",
    edit: "summary",
    custom: "summary",
    mcp: "summary",
  },
};

export const FOLD_OUTPUT_MODES: readonly FoldOutputMode[] = [
  "inline",
  "summary",
  "preview",
  "count",
  "none",
];
