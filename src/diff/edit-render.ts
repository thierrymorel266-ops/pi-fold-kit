import { Text, type Component } from "@earendil-works/pi-tui";
import type { EditToolDetails } from "@earendil-works/pi-coding-agent";
import { buildSplitRows, getLineNumberWidth, parseDiff, type ParsedDiff } from "./diff-parse.ts";
import { buildInlineHighlightMap } from "./inline-diff.ts";
import { resolveContainerBackgroundAnsi, resolveDiffPalette, type DiffTheme } from "./diff-palette.ts";
import {
  applyLineLimit,
  canRenderSplitLayout,
  clampDiffLinesToWidth,
  createCodeLineHighlighter,
  createDiffRenderCache,
  renderCompact,
  renderDiffFrameLine,
  renderHeaderRows,
  renderSingleDiffRow,
  renderSplit,
  renderUnified,
  resolveDiffIndicatorMode,
  resolveLanguageFromPath,
  type DiffRenderContext,
  type DiffRenderOptions,
} from "./diff-layout.ts";
import {
  buildDiffSummaryText,
  normalizeDiffRenderWidth,
  resolveDiffPresentationMode,
} from "./diff-presentation.ts";
import type { DiffPresentationConfig } from "../types.ts";

function safeGetDiff(details: unknown): string {
  if (!details || typeof details !== "object") {
    return "";
  }
  const typed = details as Partial<EditToolDetails>;
  return typeof typed.diff === "string" ? typed.diff : "";
}

export function renderEditDiffResult(
  details: unknown,
  options: DiffRenderOptions,
  config: DiffPresentationConfig,
  theme: DiffTheme,
  fallbackText: string,
): Component {
  const diffText = safeGetDiff(details);
  if (!diffText.trim()) {
    if (!fallbackText.trim()) {
      return new Text(theme.fg("muted", "↳ edit completed (no diff payload)"), 0, 0);
    }
    return new Text(theme.fg("toolOutput", fallbackText), 0, 0);
  }

  const parsed: ParsedDiff = parseDiff(diffText);

  if (parsed.entries.length === 0) {
    return new Text(theme.fg("muted", "↳ no diff data"), 0, 0);
  }

  const splitRows = buildSplitRows(parsed.entries);
  const showHashlineAnchors = options.expanded === true
    && parsed.entries.some((entry) => entry.kind === "line" && !!entry.hashlineAnchorContent);
  const lineNumberWidth = getLineNumberWidth(parsed.entries, showHashlineAnchors);
  const palette = resolveDiffPalette(theme);
  const containerBgAnsi = resolveContainerBackgroundAnsi(theme);
  const language = resolveLanguageFromPath(options.filePath);
  const highlightLine = createCodeLineHighlighter(language);
  const wordWrap = config.diffWordWrap;
  const indicatorMode = resolveDiffIndicatorMode(config);

  const cache = createDiffRenderCache();

  return {
    render(width: number): string[] {
      const safeWidth = normalizeDiffRenderWidth(width);
      const mode = resolveDiffPresentationMode(config, safeWidth, canRenderSplitLayout(safeWidth));
      const cached = cache.get(safeWidth, options.expanded, mode);
      if (cached) {
        return cached;
      }

      if (mode === "summary") {
        return cache.set(safeWidth, options.expanded, mode, clampDiffLinesToWidth(renderSingleDiffRow(buildDiffSummaryText(parsed.stats, safeWidth), "toolOutput", safeWidth, theme), safeWidth));
      }

      const headerRows = renderHeaderRows(parsed.stats, mode, safeWidth, theme);
      const inlineHighlights = buildInlineHighlightMap(splitRows);
      const bodyRows = mode === "split"
        ? renderSplit(
          splitRows,
          { width: safeWidth, theme, inlineHighlights, palette, highlightLine, containerBgAnsi, wordWrap, indicatorMode, showHashlineAnchors },
          lineNumberWidth,
        )
        : mode === "compact"
          ? renderCompact(
            parsed.entries,
            { width: safeWidth, theme, inlineHighlights, palette, highlightLine, containerBgAnsi, wordWrap, indicatorMode, showHashlineAnchors },
          )
          : renderUnified(
            parsed.entries,
            { width: safeWidth, theme, inlineHighlights, palette, highlightLine, containerBgAnsi, wordWrap, indicatorMode, showHashlineAnchors },
            lineNumberWidth,
          );
      const bodyWithLimit = applyLineLimit(
        bodyRows,
        safeWidth,
        options.expanded,
        config.diffCollapsedLines,
        config.expandedPreviewMaxLines,
        parsed.stats.hunks,
        theme,
      );
      const frame = renderDiffFrameLine(safeWidth, theme);
      const renderedLines = mode === "unified"
        ? [...headerRows.map((row) => row.text), frame, ...bodyWithLimit, frame]
        : [...headerRows.map((row) => row.text), ...bodyWithLimit];

      const clampedLines = clampDiffLinesToWidth(renderedLines, safeWidth);
      return cache.set(safeWidth, options.expanded, mode, clampedLines);
    },
    invalidate: cache.invalidate,
  };
}
