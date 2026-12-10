/**
 * Shared edit/write call-line summaries used by both the fold renderers and
 * the file-tool presentation. Edit line counts count `edits[].newText` lines
 * only.
 */
import {
  formatSize,
  getStringField,
  pluralize,
  shortenPath,
  splitLines,
  toRecord,
  type RenderTheme,
} from "./render-utils.ts";
import { countWriteContentLines, getWriteContentSizeBytes } from "./write-display-utils.ts";

function filePath(args: unknown): string | undefined {
  return getStringField(args, "file_path") ?? getStringField(args, "path");
}

export function countEditLines(args: unknown): number {
  const record = toRecord(args);
  const edits = Array.isArray(record.edits) ? record.edits : [];
  if (edits.length > 0) {
    return edits.reduce<number>((total, value) => {
      const edit = toRecord(value);
      return total + splitLines(String(edit.newText ?? "")).length;
    }, 0);
  }
  return splitLines(String(record.newText ?? "")).length;
}

export function editSummary(args: unknown, theme: RenderTheme): string {
  const count = countEditLines(args);
  const suffix = count > 0 ? ` (${count} ${pluralize(count, "line")})` : "";
  return `${theme.fg("toolTitle", theme.bold("edit"))} ${theme.fg("accent", shortenPath(filePath(args)))}${theme.fg("muted", suffix)}`;
}

export function writeSummary(args: unknown, theme: RenderTheme): string {
  const content = getStringField(args, "content");
  const lineCount = countWriteContentLines(content);
  const size = getWriteContentSizeBytes(content);
  const suffix = content === undefined
    ? ""
    : ` (${lineCount} ${pluralize(lineCount, "line")}, ${formatSize(size)})`;
  return `${theme.fg("toolTitle", theme.bold("write"))} ${theme.fg("accent", shortenPath(filePath(args)))}${theme.fg("muted", suffix)}`;
}
