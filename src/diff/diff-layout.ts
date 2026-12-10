import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { getLanguageFromPath, highlightCode } from "@earendil-works/pi-coding-agent";
import {
  ANSI_SGR_PATTERN,
  expandSgrReset,
  filterSgrSequences,
  readSgrColorSequence,
  sanitizeAnsiForThemedOutput,
  toSgrParams,
} from "../ansi-utils.ts";
import {
  buildCollapsedDiffHintText,
  clampRenderedLineToWidth,
  clampRenderedLinesToWidth,
} from "./line-width-safety.ts";
import type { DiffPresentationMode } from "./diff-presentation.ts";
import { pluralize } from "../render-utils.ts";
import {
  fitToWidth,
  formatLineNumberLabel,
  getCellLineNumber,
  type DiffLineEntry,
  type DiffLineKind,
  type DiffMetaEntry,
  type DiffStats,
  type ParsedDiffEntry,
  type SplitDiffRow,
} from "./diff-parse.ts";
import { mergeSpans, normalizeCodeWhitespace, type DiffSpan } from "./inline-diff.ts";
import { readThemeAnsi, type DiffPalette, type DiffTheme } from "./diff-palette.ts";
import {
  DEFAULT_DIFF_PRESENTATION_CONFIG,
  type DiffIndicatorMode,
  type DiffPresentationConfig,
} from "../types.ts";

export interface RenderedRow {
  text: string;
  hunkIndex: number | null;
}

export interface DiffRenderOptions {
  expanded: boolean;
  filePath?: string;
  previousContent?: string;
  fileExistedBeforeWrite?: boolean;
  headerLabel?: string;
}

const SPLIT_SEPARATOR = " │ ";
const MIN_SPLIT_COLUMN_WIDTH = 24;
const ANSI_BG_RESET = "\x1b[49m";
const DIFF_WIDTH_OPS = {
  measure: visibleWidth,
  truncate: (text: string, maxWidth: number): string => truncateToWidth(text, maxWidth, ""),
};

function clampDiffLineToWidth(text: string, width: number): string {
  return stabilizeBackgroundResets(clampRenderedLineToWidth(text, width, DIFF_WIDTH_OPS));
}

export function clampDiffLinesToWidth(lines: string[], width: number): string[] {
  return clampRenderedLinesToWidth(lines, width, DIFF_WIDTH_OPS).map((line) => stabilizeBackgroundResets(line));
}

export function emphasis(theme: DiffTheme, text: string): string {
  return typeof theme.bold === "function" ? theme.bold(text) : text;
}

function sequenceResetsBackground(params: number[]): boolean {
  let index = 0;
  while (index < params.length) {
    const param = params[index] ?? 0;
    if (param === 0 || param === 49) {
      return true;
    }

    const colorSequence = readSgrColorSequence(params, index);
    index += colorSequence ? colorSequence.length : 1;
  }

  return false;
}

function stripBackgroundResetParams(params: number[]): number[] {
  const filtered: number[] = [];

  for (let i = 0; i < params.length; i++) {
    const param = params[i] ?? 0;

    if (param === 0) {
      filtered.push(...expandSgrReset(param)!);
      continue;
    }

    if (param === 49) {
      continue;
    }

    const colorSequence = readSgrColorSequence(params, i);
    if (colorSequence) {
      filtered.push(...colorSequence);
      i += colorSequence.length - 1;
      continue;
    }

    filtered.push(param);
  }

  return filtered;
}

export function stabilizeBackgroundResets(text: string): string {
  if (!text) {
    return text;
  }
  return filterSgrSequences(text, stripBackgroundResetParams);
}

function applyBackgroundToVisualRow(
  text: string,
  width: number,
  rowBgAnsi: string,
  restoreBgAnsi: string,
): string {
  if (width <= 0) {
    return "";
  }

  const fitted = fitToWidth(text, width);
  const withStableBackground = keepBackgroundAcrossResets(fitted, rowBgAnsi);
  return stabilizeBackgroundResets(`${rowBgAnsi}${withStableBackground}${restoreBgAnsi}`);
}

function applyLineBackgroundToWrappedRows(
  rows: string[],
  width: number,
  rowBgAnsi: string,
  restoreBgAnsi: string,
): string[] {
  if (rows.length === 0) {
    return [applyBackgroundToVisualRow("", width, rowBgAnsi, restoreBgAnsi)];
  }

  return rows.map((row) => applyBackgroundToVisualRow(row, width, rowBgAnsi, restoreBgAnsi));
}

function wrapToWidth(text: string, width: number, wordWrap: boolean): string[] {
  if (width <= 0) {
    return [""];
  }

  if (!wordWrap) {
    return [fitToWidth(text, width)];
  }

  const wrapped = wrapTextWithAnsi(text, width);
  if (wrapped.length === 0) {
    return [fitToWidth("", width)];
  }

  return wrapped.map((line) => fitToWidth(line, width));
}

type CodeLineHighlighter = (line: string) => string;

export function resolveLanguageFromPath(rawPath: string | undefined): string | undefined {
  if (!rawPath || !rawPath.trim()) {
    return undefined;
  }
  const normalizedPath = rawPath.replace(/^@/, "").trim();
  if (!normalizedPath) {
    return undefined;
  }
  return getLanguageFromPath(normalizedPath);
}

export function createCodeLineHighlighter(language: string | undefined): CodeLineHighlighter {
  if (!language) {
    return (line) => sanitizeAnsiForThemedOutput(line);
  }

  const cache = new Map<string, string>();
  return (line) => {
    if (!line) {
      return line;
    }
    const cached = cache.get(line);
    if (cached !== undefined) {
      return cached;
    }
    let highlighted = line;
    try {
      highlighted = highlightCode(line, language)[0] ?? line;
    } catch {
      // Fallback when host Pi theme is not initialized (e.g., headless/RPC or tests)
    }
    const sanitized = sanitizeAnsiForThemedOutput(highlighted);
    cache.set(line, sanitized);
    return sanitized;
  };
}

function getCompactLineRenderContent(entry: DiffLineEntry, showHashlineAnchors: boolean): string {
  return showHashlineAnchors && entry.hashlineAnchorContent
    ? entry.hashlineAnchorContent
    : entry.content;
}

function formatMetaEntryRows(entry: DiffMetaEntry, width: number, theme: DiffTheme, wordWrap: boolean): RenderedRow[] {
  const normalized = sanitizeAnsiForThemedOutput(normalizeCodeWhitespace(entry.raw));
  const lines = wordWrap
    ? wrapToWidth(normalized, width, true)
    : [truncateToWidth(normalized, width)];

  const mapColor = (line: string): string => {
    if (entry.kind === "hunk") {
      return stabilizeBackgroundResets(theme.fg("accent", line));
    }
    if (entry.kind === "file") {
      return stabilizeBackgroundResets(theme.fg("muted", line));
    }
    return stabilizeBackgroundResets(theme.fg("toolDiffContext", line));
  };

  return lines.map((line) => ({
    text: mapColor(line),
    hunkIndex: entry.kind === "file" ? null : entry.hunkIndex || null,
  }));
}

function getLineBackground(kind: DiffLineKind, palette: DiffPalette, emphasis: boolean): string | undefined {
  if (kind === "add") {
    return emphasis ? palette.addEmphasisBgAnsi : palette.addRowBgAnsi;
  }
  if (kind === "remove") {
    return emphasis ? palette.removeEmphasisBgAnsi : palette.removeRowBgAnsi;
  }
  return undefined;
}

function applyBackgroundToVisibleRange(
  ansiText: string,
  start: number,
  end: number,
  backgroundAnsi: string,
  restoreBackgroundAnsi: string,
): string {
  if (!ansiText || start >= end || end <= 0) {
    return ansiText;
  }

  const rangeStart = Math.max(0, start);
  const rangeEnd = Math.max(rangeStart, end);
  let output = "";
  let visibleIndex = 0;
  let index = 0;
  let inRange = false;

  while (index < ansiText.length) {
    if (ansiText[index] === "\x1b") {
      const sequenceEnd = ansiText.indexOf("m", index);
      if (sequenceEnd !== -1) {
        output += ansiText.slice(index, sequenceEnd + 1);
        index = sequenceEnd + 1;
        continue;
      }
    }

    if (visibleIndex === rangeStart && !inRange) {
      output += backgroundAnsi;
      inRange = true;
    }
    if (visibleIndex === rangeEnd && inRange) {
      output += restoreBackgroundAnsi;
      inRange = false;
    }

    output += ansiText[index] ?? "";
    visibleIndex++;
    index++;
  }

  if (inRange) {
    output += restoreBackgroundAnsi;
  }

  return output;
}

function applyInlineSpanHighlight(
  plainText: string,
  renderedText: string,
  spans: DiffSpan[],
  emphasisBgAnsi: string | undefined,
  rowBgAnsi: string | undefined,
  fallbackBgAnsi: string | undefined,
): string {
  if (!renderedText || !plainText || spans.length === 0 || !emphasisBgAnsi) {
    return renderedText;
  }

  const sorted = mergeSpans(
    spans
      .map((span) => ({
        start: Math.max(0, Math.min(plainText.length, span.start)),
        end: Math.max(0, Math.min(plainText.length, span.end)),
      }))
      .filter((span) => span.end > span.start),
  );
  if (sorted.length === 0) {
    return renderedText;
  }

  const restoreBackgroundAnsi = rowBgAnsi ?? fallbackBgAnsi ?? ANSI_BG_RESET;
  let highlighted = renderedText;
  for (let index = sorted.length - 1; index >= 0; index--) {
    const span = sorted[index];
    if (!span) {
      continue;
    }
    highlighted = applyBackgroundToVisibleRange(
      highlighted,
      span.start,
      span.end,
      emphasisBgAnsi,
      restoreBackgroundAnsi,
    );
  }

  return highlighted;
}

export function resolveDiffIndicatorMode(config: Partial<Pick<DiffPresentationConfig, "diffIndicatorMode">>): DiffIndicatorMode {
  return config.diffIndicatorMode ?? DEFAULT_DIFF_PRESENTATION_CONFIG.diffIndicatorMode;
}

function resolveIndicatorGlyph(kind: DiffLineKind, indicatorMode: DiffIndicatorMode, continuation: boolean): string {
  if (kind === "context") {
    return " ";
  }

  switch (indicatorMode) {
    case "bars":
      return "▌";
    case "classic":
      if (continuation) {
        return " ";
      }
      return kind === "add" ? "+" : "-";
    case "none":
    default:
      return " ";
  }
}

function colorizeSegment(
  theme: DiffTheme,
  color: "dim" | "toolDiffAdded" | "toolDiffRemoved",
  text: string,
  rowBg: string | undefined,
): string {
  const themedText = theme.fg(color, text);

  if (!rowBg) {
    return themedText;
  }

  const stableText = keepBackgroundAcrossResets(themedText, rowBg);
  return `${rowBg}${stableText}${rowBg}`;
}

function keepBackgroundAcrossResets(text: string, rowBg: string): string {
  if (!text) {
    return text;
  }

  return text.replace(ANSI_SGR_PATTERN, (sequence, rawParams: string) => {
    const params = toSgrParams(rawParams);
    if (params.length === 0 || !sequenceResetsBackground(params)) {
      return sequence;
    }
    return `${sequence}${rowBg}`;
  });
}

function renderChangeMarker(
  kind: DiffLineKind,
  theme: DiffTheme,
  rowBg: string | undefined,
  indicatorMode: DiffIndicatorMode,
  continuation = false,
): string {
  const glyph = resolveIndicatorGlyph(kind, indicatorMode, continuation);
  if (glyph === " ") {
    return rowBg ? `${rowBg} ${rowBg}` : " ";
  }
  if (kind === "add") {
    return colorizeSegment(theme, "toolDiffAdded", glyph, rowBg);
  }
  if (kind === "remove") {
    return colorizeSegment(theme, "toolDiffRemoved", glyph, rowBg);
  }
  return colorizeSegment(theme, "dim", glyph, rowBg);
}

function usesHashlineGutter(showHashlineAnchors: boolean): boolean {
  return showHashlineAnchors;
}

function getHashlineGutterMarkerWidth(_indicatorMode: DiffIndicatorMode): number {
  return 0;
}

function getLineDividerPlainWidth(indicatorMode: DiffIndicatorMode, hashlineGutter = false): number {
  if (hashlineGutter) {
    return 2;
  }
  return indicatorMode === "classic" ? 1 : 2;
}

function renderCodeDivider(
  theme: DiffTheme,
  rowBg: string | undefined,
  indicatorMode: DiffIndicatorMode,
  hashlineGutter = false,
): string {
  return colorizeSegment(theme, "dim", hashlineGutter || indicatorMode !== "classic" ? "│ " : "│", rowBg);
}

function getLineNumberColor(kind: DiffLineKind): "dim" | "toolDiffAdded" | "toolDiffRemoved" {
  if (kind === "add") {
    return "toolDiffAdded";
  }
  if (kind === "remove") {
    return "toolDiffRemoved";
  }
  return "dim";
}

function renderLineNumberSegment(
  kind: DiffLineKind,
  lineNumber: string,
  theme: DiffTheme,
  rowBg: string | undefined,
): string {
  return colorizeSegment(theme, getLineNumberColor(kind), lineNumber, rowBg);
}

function getLinePrefixPlainWidth(lineNumberWidth: number, indicatorMode: DiffIndicatorMode, hashlineGutter = false): number {
  if (hashlineGutter) {
    return getHashlineGutterMarkerWidth(indicatorMode) + lineNumberWidth;
  }
  return indicatorMode === "bars"
    ? visibleWidth(`▌ ${" ".repeat(lineNumberWidth)} `)
    : visibleWidth(`${" ".repeat(lineNumberWidth)} `);
}

function getLineContentIndicatorPrefixPlainWidth(indicatorMode: DiffIndicatorMode): number {
  return indicatorMode === "classic" ? 2 : 0;
}

function renderClassicContentPrefix(
  kind: DiffLineKind,
  theme: DiffTheme,
  rowBg: string | undefined,
  continuation = false,
): string {
  if (kind === "context" || continuation) {
    return rowBg ? `${rowBg}  ${rowBg}` : "  ";
  }

  const glyph = kind === "add" ? "+" : "-";
  const glyphColor = kind === "add" ? "toolDiffAdded" : "toolDiffRemoved";
  const spacer = rowBg ? `${rowBg} ` : " ";
  return `${colorizeSegment(theme, glyphColor, glyph, rowBg)}${spacer}`;
}

function renderLinePrefix(
  kind: DiffLineKind,
  lineNumber: string,
  theme: DiffTheme,
  rowBg: string | undefined,
  indicatorMode: DiffIndicatorMode,
  continuation = false,
  hashlineGutter = false,
): string {
  const number = renderLineNumberSegment(kind, lineNumber, theme, rowBg);
  if (hashlineGutter) {
    return number;
  }
  const spacer = rowBg ? `${rowBg} ` : " ";
  if (indicatorMode !== "bars") {
    return `${number}${spacer}`;
  }
  const marker = renderChangeMarker(kind, theme, rowBg, indicatorMode, continuation);
  return `${marker}${spacer}${number}${spacer}`;
}

function renderLineContinuationPrefix(
  kind: DiffLineKind,
  lineNumberWidth: number,
  rowBg: string | undefined,
  theme: DiffTheme,
  indicatorMode: DiffIndicatorMode,
  hashlineGutter = false,
): string {
  const blankLineNumber = " ".repeat(lineNumberWidth);
  return renderLinePrefix(kind, blankLineNumber, theme, rowBg, indicatorMode, true, hashlineGutter);
}

function renderLineContentIndicatorPrefix(
  kind: DiffLineKind,
  theme: DiffTheme,
  rowBg: string | undefined,
  indicatorMode: DiffIndicatorMode,
  continuation = false,
): string {
  return indicatorMode === "classic"
    ? renderClassicContentPrefix(kind, theme, rowBg, continuation)
    : "";
}

function renderCompactLinePrefix(
  kind: DiffLineKind,
  theme: DiffTheme,
  rowBg: string | undefined,
  indicatorMode: DiffIndicatorMode,
  continuation = false,
): string {
  const marker = renderChangeMarker(kind, theme, rowBg, indicatorMode, continuation);
  const spacer = rowBg ? `${rowBg} ` : " ";
  return `${marker}${spacer}`;
}

interface LineCellRenderParams {
  kind: DiffLineKind;
  code: string;
  width: number;
  rowBg: string | undefined;
  restoreBgAnsi: string | undefined;
  theme: DiffTheme;
  wordWrap: boolean;
  indicatorMode: DiffIndicatorMode;
}

function renderWrappedRowsWithOptionalBackground(
  wrappedCodeLines: string[],
  buildRow: (index: number, wrappedCodeLine: string) => string,
  width: number,
  rowBg: string | undefined,
  restoreBgAnsi: string | undefined,
): string[] {
  if (!rowBg) {
    return wrappedCodeLines.map((wrappedCodeLine, index) =>
      stabilizeBackgroundResets(buildRow(index, wrappedCodeLine)),
    );
  }
  const safeRestoreBgAnsi = restoreBgAnsi ?? rowBg ?? ANSI_BG_RESET;
  const visualRows = wrappedCodeLines.map((wrappedCodeLine, index) => buildRow(index, wrappedCodeLine));
  return applyLineBackgroundToWrappedRows(visualRows, width, rowBg, safeRestoreBgAnsi);
}

function computeLineCellCodeWidth(
  width: number,
  lineNumberWidth: number,
  indicatorMode: DiffIndicatorMode,
  hashlineGutter: boolean,
): number {
  const prefixPlainWidth = getLinePrefixPlainWidth(lineNumberWidth, indicatorMode, hashlineGutter);
  const dividerPlainWidth = getLineDividerPlainWidth(indicatorMode, hashlineGutter);
  const contentIndicatorWidth = hashlineGutter ? 0 : getLineContentIndicatorPrefixPlainWidth(indicatorMode);
  return Math.max(0, width - prefixPlainWidth - dividerPlainWidth - contentIndicatorWidth);
}

function buildLineCellParams(
  kind: DiffLineKind,
  code: string,
  width: number,
  rowBg: string | undefined,
  restoreBgAnsi: string | undefined,
  theme: DiffTheme,
  wordWrap: boolean,
  indicatorMode: DiffIndicatorMode,
): LineCellRenderParams {
  return { kind, code, width, rowBg, restoreBgAnsi, theme, wordWrap, indicatorMode };
}

function renderCompactLineCell({ kind, code, width, rowBg, restoreBgAnsi, theme, wordWrap, indicatorMode }: LineCellRenderParams): string[] {
  if (width <= 0) {
    return [""];
  }

  const prefix = renderCompactLinePrefix(kind, theme, undefined, indicatorMode);
  const continuationPrefix = renderCompactLinePrefix(kind, theme, undefined, indicatorMode, true);
  const prefixPlainWidth = 2;
  const codeWidth = Math.max(0, width - prefixPlainWidth);
  const wrappedCodeLines = wrapToWidth(code, codeWidth, wordWrap);
  return renderWrappedRowsWithOptionalBackground(
    wrappedCodeLines,
    (index, line) => `${index === 0 ? prefix : continuationPrefix}${line}`,
    width,
    rowBg,
    restoreBgAnsi,
  );
}

function renderLineCell(
  { kind, code, width, rowBg, restoreBgAnsi, theme, wordWrap, indicatorMode }: LineCellRenderParams,
  lineNumber: string,
  hashlineGutter = false,
): string[] {
  if (width <= 0) {
    return [""];
  }

  const codeWidth = computeLineCellCodeWidth(width, lineNumber.length, indicatorMode, hashlineGutter);
  const prefix = renderLinePrefix(kind, lineNumber, theme, undefined, indicatorMode, false, hashlineGutter);
  const continuationPrefix = renderLineContinuationPrefix(kind, lineNumber.length, undefined, theme, indicatorMode, hashlineGutter);
  const divider = renderCodeDivider(theme, undefined, indicatorMode, hashlineGutter);
  const firstContentPrefix = hashlineGutter ? "" : renderLineContentIndicatorPrefix(kind, theme, undefined, indicatorMode);
  const continuationContentPrefix = hashlineGutter ? "" : renderLineContentIndicatorPrefix(kind, theme, undefined, indicatorMode, true);
  const wrappedCodeLines = wrapToWidth(code, codeWidth, wordWrap);
  return renderWrappedRowsWithOptionalBackground(
    wrappedCodeLines,
    (index, line) => {
      const linePrefix = index === 0 ? prefix : continuationPrefix;
      const contentPrefix = index === 0 ? firstContentPrefix : continuationContentPrefix;
      return `${linePrefix}${divider}${contentPrefix}${line}`;
    },
    width,
    rowBg,
    restoreBgAnsi,
  );
}

function highlightDiffLine(
  codeText: string,
  entry: DiffLineEntry,
  inlineHighlights: WeakMap<DiffLineEntry, DiffSpan[]>,
  palette: DiffPalette,
  highlightLine: CodeLineHighlighter,
  containerBgAnsi: string | undefined,
): { highlighted: string; rowBg: string | undefined } {
  const syntaxHighlighted = highlightLine(codeText);
  const rowBg = getLineBackground(entry.lineKind, palette, false);
  const emphasisBg = getLineBackground(entry.lineKind, palette, true);
  const inlineSpans = inlineHighlights.get(entry) ?? [];
  const highlighted = applyInlineSpanHighlight(codeText, syntaxHighlighted, inlineSpans, emphasisBg, rowBg, containerBgAnsi);
  return { highlighted, rowBg };
}

function pushDiffLineRows(rows: RenderedRow[], lines: string[], entry: DiffLineEntry): void {
  rows.push(
    ...lines.map((text) => ({
      text,
      hunkIndex: entry.hunkIndex || null,
    })),
  );
}

export interface DiffRenderContext {
  width: number;
  theme: DiffTheme;
  inlineHighlights: WeakMap<DiffLineEntry, DiffSpan[]>;
  palette: DiffPalette;
  highlightLine: CodeLineHighlighter;
  containerBgAnsi: string | undefined;
  wordWrap: boolean;
  indicatorMode: DiffIndicatorMode;
  showHashlineAnchors: boolean;
}

function processDiffEntries(
  entries: ParsedDiffEntry[],
  ctx: DiffRenderContext,
  processLine: (entry: DiffLineEntry) => string[],
): RenderedRow[] {
  const { width, theme, wordWrap } = ctx;
  const rows: RenderedRow[] = [];
  for (const entry of entries) {
    if (entry.kind !== "line") {
      rows.push(...formatMetaEntryRows(entry, width, theme, wordWrap));
      continue;
    }
    pushDiffLineRows(rows, processLine(entry), entry);
  }
  return rows;
}

export function renderUnified(
  entries: ParsedDiffEntry[],
  ctx: DiffRenderContext,
  lineNumberWidth: number,
): RenderedRow[] {
  return processDiffEntries(entries, ctx, (entry) => {
    const lineNumber = entry.lineKind === "add"
      ? formatLineNumberLabel(entry, entry.newLineNumber, entry.fallbackLineNumber, lineNumberWidth, ctx.showHashlineAnchors)
      : formatLineNumberLabel(entry, entry.oldLineNumber, entry.fallbackLineNumber, lineNumberWidth, ctx.showHashlineAnchors);
    const codeText = normalizeCodeWhitespace(entry.content);
    const { highlighted, rowBg } = highlightDiffLine(codeText, entry, ctx.inlineHighlights, ctx.palette, ctx.highlightLine, ctx.containerBgAnsi);
    return renderLineCell(
      buildLineCellParams(entry.lineKind, highlighted, ctx.width, rowBg, ctx.containerBgAnsi, ctx.theme, ctx.wordWrap, ctx.indicatorMode),
      lineNumber,
      usesHashlineGutter(ctx.showHashlineAnchors),
    );
  });
}

function toUnifiedFallbackRows(
  rows: SplitDiffRow[],
  ctx: DiffRenderContext,
  lineNumberWidth: number,
): RenderedRow[] {
  const flattened: ParsedDiffEntry[] = [];
  for (const row of rows) {
    if (row.meta) {
      flattened.push(row.meta);
      continue;
    }
    if (row.left) {
      flattened.push(row.left);
    }
    if (row.right && row.right !== row.left) {
      flattened.push(row.right);
    }
  }
  return renderUnified(flattened, ctx, lineNumberWidth);
}

export function renderCompact(
  entries: ParsedDiffEntry[],
  ctx: DiffRenderContext,
): RenderedRow[] {
  return processDiffEntries(entries, ctx, (entry) => {
    const codeText = normalizeCodeWhitespace(getCompactLineRenderContent(entry, ctx.showHashlineAnchors));
    const { highlighted, rowBg } = highlightDiffLine(codeText, entry, ctx.inlineHighlights, ctx.palette, ctx.highlightLine, ctx.containerBgAnsi);
    return renderCompactLineCell(buildLineCellParams(entry.lineKind, highlighted, ctx.width, rowBg, ctx.containerBgAnsi, ctx.theme, ctx.wordWrap, ctx.indicatorMode));
  });
}

function renderSplitBlankCell(
  columnWidth: number,
  lineNumberWidth: number,
  theme: DiffTheme,
  indicatorMode: DiffIndicatorMode,
  hashlineGutter = false,
): string {
  const codeWidth = computeLineCellCodeWidth(columnWidth, lineNumberWidth, indicatorMode, hashlineGutter);
  const prefix = renderLinePrefix("context", " ".repeat(lineNumberWidth), theme, undefined, indicatorMode, true, hashlineGutter);
  const divider = renderCodeDivider(theme, undefined, indicatorMode, hashlineGutter);
  const contentPrefix = hashlineGutter ? "" : renderLineContentIndicatorPrefix("context", theme, undefined, indicatorMode, true);
  return stabilizeBackgroundResets(`${prefix}${divider}${contentPrefix}${" ".repeat(codeWidth)}`);
}

function renderSplitCell(
  line: DiffLineEntry | undefined,
  side: "left" | "right",
  columnWidth: number,
  lineNumberWidth: number,
  theme: DiffTheme,
  inlineHighlights: WeakMap<DiffLineEntry, DiffSpan[]>,
  palette: DiffPalette,
  highlightLine: CodeLineHighlighter,
  containerBgAnsi: string | undefined,
  wordWrap: boolean,
  indicatorMode: DiffIndicatorMode,
  showHashlineAnchors: boolean,
): string[] {
  const hashlineGutter = usesHashlineGutter(showHashlineAnchors);
  if (!line) {
    return [renderSplitBlankCell(columnWidth, lineNumberWidth, theme, indicatorMode, hashlineGutter)];
  }

  const lineNumber = formatLineNumberLabel(line, getCellLineNumber(line, side), line.fallbackLineNumber, lineNumberWidth, showHashlineAnchors);
  const codeText = normalizeCodeWhitespace(line.content);
  const { highlighted, rowBg } = highlightDiffLine(codeText, line, inlineHighlights, palette, highlightLine, containerBgAnsi);
  return renderLineCell(
    buildLineCellParams(line.lineKind, highlighted, columnWidth, rowBg, containerBgAnsi, theme, wordWrap, indicatorMode),
    lineNumber,
    hashlineGutter,
  );
}

function renderSplitDivider(
  theme: DiffTheme,
  containerBgAnsi: string | undefined,
  separatorText: string = SPLIT_SEPARATOR,
): string {
  const dimAnsi = readThemeAnsi(theme, "fg", "dim");
  if (!containerBgAnsi) {
    return stabilizeBackgroundResets(theme.fg("dim", separatorText));
  }
  if (!dimAnsi) {
    return stabilizeBackgroundResets(`${containerBgAnsi}${theme.fg("dim", separatorText)}${containerBgAnsi}`);
  }
  return stabilizeBackgroundResets(`${containerBgAnsi}${dimAnsi}${separatorText}\x1b[39m${containerBgAnsi}`);
}

function renderSplitTopBorderCell(
  columnWidth: number,
  lineNumberWidth: number,
  theme: DiffTheme,
  indicatorMode: DiffIndicatorMode,
  hashlineGutter = false,
): string {
  const safeColumnWidth = Math.max(1, columnWidth);
  const chars = "─".repeat(safeColumnWidth).split("");
  const dividerIndex = getLinePrefixPlainWidth(lineNumberWidth, indicatorMode, hashlineGutter);
  if (dividerIndex >= 0 && dividerIndex < chars.length) {
    chars[dividerIndex] = "┬";
  }
  return stabilizeBackgroundResets(theme.fg("dim", chars.join("")));
}

function renderSplitHeaderCell(
  label: string,
  columnWidth: number,
  lineNumberWidth: number,
  theme: DiffTheme,
  indicatorMode: DiffIndicatorMode,
  hashlineGutter = false,
): string {
  const markerPad = hashlineGutter
    ? " ".repeat(getHashlineGutterMarkerWidth(indicatorMode))
    : indicatorMode === "bars" ? "  " : "";
  const lineNumberLabel = fitToWidth(label, lineNumberWidth);
  const lineNumberSpacer = hashlineGutter ? "" : " ";
  const divider = hashlineGutter || indicatorMode !== "classic" ? "│ " : "│";
  const prefix = `${theme.fg("dim", markerPad)}${theme.fg("muted", lineNumberLabel)}${theme.fg("dim", lineNumberSpacer)}${theme.fg("dim", divider)}`;
  const prefixWidth = visibleWidth(`${markerPad}${lineNumberLabel}${lineNumberSpacer}${divider}`);
  const contentIndicatorWidth = hashlineGutter ? 0 : getLineContentIndicatorPrefixPlainWidth(indicatorMode);
  const codeWidth = Math.max(0, columnWidth - prefixWidth - contentIndicatorWidth);
  const contentPad = !hashlineGutter && indicatorMode === "classic" ? "  " : "";
  return stabilizeBackgroundResets(`${prefix}${contentPad}${" ".repeat(codeWidth)}`);
}

export function canRenderSplitLayout(width: number): boolean {
  const separatorWidth = visibleWidth(SPLIT_SEPARATOR);
  const minimumSplitWidth = MIN_SPLIT_COLUMN_WIDTH * 2 + separatorWidth;
  return width >= minimumSplitWidth;
}

export function renderSplit(
  rows: SplitDiffRow[],
  ctx: DiffRenderContext,
  lineNumberWidth: number,
): RenderedRow[] {
  const { width, theme, inlineHighlights, palette, highlightLine, containerBgAnsi, wordWrap, indicatorMode, showHashlineAnchors } = ctx;
  if (!canRenderSplitLayout(width)) {
    return toUnifiedFallbackRows(rows, ctx, lineNumberWidth);
  }

  const separatorWidth = visibleWidth(SPLIT_SEPARATOR);
  const leftWidth = Math.max(MIN_SPLIT_COLUMN_WIDTH, Math.floor((width - separatorWidth) / 2));
  const rightWidth = Math.max(MIN_SPLIT_COLUMN_WIDTH, width - separatorWidth - leftWidth);
  const splitLineNumberWidth = Math.max(3, lineNumberWidth);
  const hashlineGutter = usesHashlineGutter(showHashlineAnchors);
  const separator = renderSplitDivider(theme, containerBgAnsi);
  const topSeparator = renderSplitDivider(theme, containerBgAnsi, "─┬─");
  const output: RenderedRow[] = [];

  output.push({
    text: `${renderSplitTopBorderCell(leftWidth, splitLineNumberWidth, theme, indicatorMode, hashlineGutter)}${topSeparator}${renderSplitTopBorderCell(rightWidth, splitLineNumberWidth, theme, indicatorMode, hashlineGutter)}`,
    hunkIndex: null,
  });
  output.push({
    text: `${renderSplitHeaderCell("old", leftWidth, splitLineNumberWidth, theme, indicatorMode, hashlineGutter)}${separator}${renderSplitHeaderCell("new", rightWidth, splitLineNumberWidth, theme, indicatorMode, hashlineGutter)}`,
    hunkIndex: null,
  });

  for (const row of rows) {
    if (row.meta) {
      output.push(...formatMetaEntryRows(row.meta, width, theme, wordWrap));
      continue;
    }

    const leftCells = renderSplitCell(
      row.left,
      "left",
      leftWidth,
      splitLineNumberWidth,
      theme,
      inlineHighlights,
      palette,
      highlightLine,
      containerBgAnsi,
      wordWrap,
      indicatorMode,
      showHashlineAnchors,
    );
    const rightCells = renderSplitCell(
      row.right,
      "right",
      rightWidth,
      splitLineNumberWidth,
      theme,
      inlineHighlights,
      palette,
      highlightLine,
      containerBgAnsi,
      wordWrap,
      indicatorMode,
      showHashlineAnchors,
    );

    const rowCount = Math.max(leftCells.length, rightCells.length);
    for (let index = 0; index < rowCount; index++) {
      const leftCell = leftCells[index] ?? renderSplitBlankCell(leftWidth, splitLineNumberWidth, theme, indicatorMode, hashlineGutter);
      const rightCell = rightCells[index] ?? renderSplitBlankCell(rightWidth, splitLineNumberWidth, theme, indicatorMode, hashlineGutter);
      output.push({ text: `${leftCell}${separator}${rightCell}`, hunkIndex: row.hunkIndex });
    }
  }

  return output;
}

function renderDiffStatBar(stats: DiffStats, width: number, theme: DiffTheme): string | null {
  const totalChanges = stats.added + stats.removed;
  if (totalChanges === 0 || width < 20) {
    return null;
  }

  const barSlots = Math.max(8, Math.min(24, Math.floor(width / 12)));
  let addedSlots = Math.max(0, Math.min(barSlots, Math.round((stats.added / totalChanges) * barSlots)));
  if (stats.added > 0 && addedSlots === 0) {
    addedSlots = 1;
  }
  if (stats.removed > 0 && addedSlots >= barSlots) {
    addedSlots = barSlots - 1;
  }
  const removedSlots = Math.max(0, barSlots - addedSlots);

  const addedBar = addedSlots > 0 ? theme.fg("toolDiffAdded", "━".repeat(addedSlots)) : "";
  const removedBar = removedSlots > 0 ? theme.fg("toolDiffRemoved", "━".repeat(removedSlots)) : "";
  return stabilizeBackgroundResets(`${theme.fg("dim", "[")}${addedBar}${removedBar}${theme.fg("dim", "]")}`);
}

function buildDiffSummaryBasePieces(stats: DiffStats, theme: DiffTheme): string[] {
  return [
    theme.fg("toolOutput", `↳ ${emphasis(theme, "diff")}`),
    theme.fg("toolDiffAdded", `+${stats.added}`),
    theme.fg("toolDiffRemoved", `-${stats.removed}`),
  ];
}

export function renderHeaderRows(stats: DiffStats, mode: Exclude<DiffPresentationMode, "summary">, width: number, theme: DiffTheme): RenderedRow[] {
  if (mode === "compact") {
    const summary = buildDiffSummaryBasePieces(stats, theme).join(" ");
    return [{ text: stabilizeBackgroundResets(truncateToWidth(summary, width)), hunkIndex: null }];
  }

  const summaryPieces = mode === "split"
    ? [
      ...buildDiffSummaryBasePieces(stats, theme),
      theme.fg("muted", mode),
    ]
    : [
      ...buildDiffSummaryBasePieces(stats, theme),
      theme.fg("muted", `${stats.hunks} ${pluralize(stats.hunks, "hunk")}`),
      theme.fg("muted", `${stats.files} ${pluralize(stats.files, "file")}`),
      theme.fg("muted", mode),
    ];

  const summary = summaryPieces.join(mode === "split" ? " " : theme.fg("muted", " • "));
  const meter = renderDiffStatBar(stats, width, theme);
  if (!meter) {
    return [{ text: stabilizeBackgroundResets(truncateToWidth(summary, width)), hunkIndex: null }];
  }

  const meterSeparator = " ";
  const meterWidth = visibleWidth(meterSeparator) + visibleWidth(meter);
  if (meterWidth >= width) {
    return [{ text: stabilizeBackgroundResets(truncateToWidth(summary, width)), hunkIndex: null }];
  }

  const summaryWidth = Math.max(0, width - meterWidth);
  const fittedSummary = truncateToWidth(summary, summaryWidth);
  return [{ text: stabilizeBackgroundResets(`${fittedSummary}${meterSeparator}${meter}`), hunkIndex: null }];
}

export function renderDiffFrameLine(width: number, theme: DiffTheme): string {
  const frameWidth = Math.max(0, width);
  if (frameWidth === 0) {
    return "";
  }
  return stabilizeBackgroundResets(theme.fg("dim", "─".repeat(frameWidth)));
}

function renderDiffSpacerLine(width: number): string {
  const safeWidth = Math.max(0, width);
  return safeWidth > 0 ? " ".repeat(safeWidth) : "";
}

export function applyLineLimit(
  rows: RenderedRow[],
  width: number,
  expanded: boolean,
  maxCollapsedLines: number,
  maxExpandedLines: number,
  totalHunks: number,
  theme: DiffTheme,
): string[] {
  const expandedLimit = Number.isFinite(maxExpandedLines)
    ? maxExpandedLines
    : DEFAULT_DIFF_PRESENTATION_CONFIG.expandedPreviewMaxLines;
  const collapsedLimit = Number.isFinite(maxCollapsedLines)
    ? maxCollapsedLines
    : DEFAULT_DIFF_PRESENTATION_CONFIG.diffCollapsedLines;
  const limit = expanded ? Math.max(0, expandedLimit) : Math.max(1, collapsedLimit);
  if (limit === 0 || rows.length <= limit) {
    return rows.map((row) => clampDiffLineToWidth(row.text, width));
  }

  const shown = rows.slice(0, limit);
  const remaining = rows.length - shown.length;
  const visibleHunks = new Set(
    shown
      .map((row) => row.hunkIndex)
      .filter((hunkIndex): hunkIndex is number => typeof hunkIndex === "number" && hunkIndex > 0),
  );
  const hiddenHunks = Math.max(0, totalHunks - visibleHunks.size);
  const hintText = buildCollapsedDiffHintText(
    {
      remainingLines: remaining,
      hiddenHunks,
    },
    width,
    DIFF_WIDTH_OPS,
  );

  return [
    ...shown.map((row) => clampDiffLineToWidth(row.text, width)),
    renderDiffSpacerLine(width),
    clampDiffLineToWidth(theme.fg(expanded ? "warning" : "muted", hintText), width),
  ];
}

export function renderSingleDiffRow(text: string, color: string, width: number, theme: DiffTheme): string[] {
  if (width <= 0) {
    return [""];
  }
  return [clampDiffLineToWidth(stabilizeBackgroundResets(theme.fg(color, text)), width)];
}

export function createDiffRenderCache() {
  let cachedWidth: number | undefined;
  let cachedExpanded: boolean | undefined;
  let cachedMode: DiffPresentationMode | undefined;
  let cachedLines: string[] | undefined;

  return {
    get(width: number, expanded: boolean, mode: DiffPresentationMode): string[] | undefined {
      if (cachedLines && cachedWidth === width && cachedExpanded === expanded && cachedMode === mode) {
        return cachedLines;
      }
      return undefined;
    },
    set(width: number, expanded: boolean, mode: DiffPresentationMode, lines: string[]): string[] {
      cachedWidth = width;
      cachedExpanded = expanded;
      cachedMode = mode;
      cachedLines = lines;
      return lines;
    },
    invalidate(): void {
      cachedWidth = undefined;
      cachedExpanded = undefined;
      cachedMode = undefined;
      cachedLines = undefined;
    },
  };
}
