/**
 * Rendering helpers shared by pi-fold-kit renderers: text extraction,
 * line normalization, previews, path shortening, and theme wrappers.
 */
import type { Component } from "@earendil-works/pi-tui";
import { Text } from "@earendil-works/pi-tui";

export interface RenderTheme {
  fg(color: string, text: string): string;
  bg?(color: string, text: string): string;
  bold(text: string): string;
}

export function toRecord(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

export function getStringField(value: unknown, field: string): string | undefined {
  const raw = toRecord(value)[field];
  return typeof raw === "string" ? raw : undefined;
}

export function getTextField(value: unknown, field: string): string | undefined {
  const raw = getStringField(value, field);
  return raw && raw.trim().length > 0 ? raw.trim() : undefined;
}

/** Extract the concatenated text payload of a tool result. */
export function extractTextOutput(result: unknown): string {
  const content = toRecord(result).content;
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .filter((block): block is { type: string; text?: string } => {
      const record = toRecord(block);
      return record.type === "text" && typeof record.text === "string";
    })
    .map((block) => block.text ?? "")
    .join("\n");
}

export function splitLines(text: string): string[] {
  if (text.length === 0) {
    return [];
  }
  return text
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.replace(/\t/g, "    "));
}

export function countNonEmptyLines(lines: string[]): number {
  let count = 0;
  for (const line of lines) {
    if (line.trim().length > 0) {
      count += 1;
    }
  }
  return count;
}

export interface PreviewResult {
  shown: string[];
  remaining: number;
}

/** Take the first `maxLines` lines and report how many were dropped. */
export function previewLines(lines: string[], maxLines: number): PreviewResult {
  const limit = Math.max(0, Math.floor(maxLines));
  const shown = lines.slice(0, limit);
  return { shown, remaining: Math.max(0, lines.length - shown.length) };
}

/** Collapse consecutive empty lines to at most one. */
export function compactOutputLines(
  lines: string[],
  options: { maxCollapsedConsecutiveEmptyLines?: number } = {},
): string[] {
  const trimmed = [...lines];
  while (trimmed.length > 0 && trimmed[trimmed.length - 1]?.trim().length === 0) {
    trimmed.pop();
  }
  const maxCollapsed = Math.max(0, options.maxCollapsedConsecutiveEmptyLines ?? 1);
  const result: string[] = [];
  let emptyRun = 0;
  for (const line of trimmed) {
    if (line.trim().length === 0) {
      emptyRun += 1;
      if (emptyRun <= maxCollapsed) {
        result.push(line);
      }
      continue;
    }
    emptyRun = 0;
    result.push(line);
  }
  return result;
}

const QUIET_COMMAND_PREFIXES = [
  "cd",
  "mkdir",
  "rmdir",
  "rm",
  "mv",
  "cp",
  "touch",
  "chmod",
  "chown",
  "git add",
  "git checkout",
  "git switch",
  "git restore",
  "git reset",
  "git clean",
  "npm install",
  "pnpm install",
  "yarn install",
  "bun install",
  "pip install",
  "poetry install",
  "cargo fetch",
  "go mod tidy",
  "set-location",
  "new-item",
  "remove-item",
  "move-item",
  "copy-item",
] as const;

export function isLikelyQuietCommand(command: string | undefined): boolean {
  if (!command) {
    return false;
  }
  const primarySegment = command
    .trim()
    .toLowerCase()
    .split(/&&|\|\||;/)
    .map((segment) => segment.trim())
    .find((segment) => segment.length > 0);
  if (!primarySegment) {
    return false;
  }
  return QUIET_COMMAND_PREFIXES.some(
    (prefix) => primarySegment === prefix || primarySegment.startsWith(`${prefix} `),
  );
}

export function pluralize(count: number, singular: string, plural?: string): string {
  return count === 1 ? singular : (plural ?? `${singular}s`);
}

export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes)) {
    return "0B";
  }
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${value}${units[unit]}` : `${value.toFixed(1)}${units[unit]}`;
}

/** Shorten a path for display: keep the tail, clamp length. */
export function shortenPath(path: string | undefined, maxLength = 48): string {
  if (!path || path.trim().length === 0) {
    return "…";
  }
  const normalized = path.replace(/\\/g, "/");
  if (normalized.length <= maxLength) {
    return normalized;
  }
  const tail = normalized.slice(-maxLength);
  return `…${tail.slice(tail.startsWith("/") ? 1 : 0)}`;
}

export function textResult(text: string): Component {
  return new Text(text, 0, 0);
}

export function formatExpandHint(_theme: RenderTheme, show: boolean): string {
  return show ? " • Ctrl+O to expand" : "";
}
