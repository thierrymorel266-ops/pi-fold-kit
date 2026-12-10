import type { DiffLineEntry, SplitDiffRow } from "./diff-parse.ts";

export interface DiffSpan {
  start: number;
  end: number;
}

export const MAX_INLINE_DIFF_LINE_LENGTH = 700;

export function normalizeCodeWhitespace(text: string): string {
  return text.replace(/\t/g, "    ");
}

function tokenizeInlineDiff(input: string): Array<{ value: string; start: number; end: number }> {
  if (!input) {
    return [];
  }

  const tokens: Array<{ value: string; start: number; end: number }> = [];
  const pattern = /(\s+|[A-Za-z0-9_]+|[^A-Za-z0-9_\s])/g;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(input)) !== null) {
    const value = match[0] ?? "";
    if (!value) {
      continue;
    }
    tokens.push({
      value,
      start: match.index,
      end: match.index + value.length,
    });
  }

  if (tokens.length === 0 && input.length > 0) {
    tokens.push({ value: input, start: 0, end: input.length });
  }

  return tokens;
}

export function mergeSpans(spans: DiffSpan[]): DiffSpan[] {
  if (spans.length <= 1) {
    return spans;
  }

  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const merged: DiffSpan[] = [sorted[0]];

  for (let index = 1; index < sorted.length; index++) {
    const current = sorted[index];
    const previous = merged[merged.length - 1];
    if (!current || !previous) {
      continue;
    }

    if (current.start <= previous.end) {
      previous.end = Math.max(previous.end, current.end);
      continue;
    }

    merged.push({ ...current });
  }

  return merged;
}

function tokensToDiffSpans(
  text: string,
  tokens: Array<{ value: string; start: number; end: number }>,
  changedIndexes: Set<number>,
): DiffSpan[] {
  if (tokens.length === 0 || changedIndexes.size === 0) {
    return [];
  }

  const spans: DiffSpan[] = [];
  let start: number | null = null;
  let end = -1;

  for (let index = 0; index < tokens.length; index++) {
    if (!changedIndexes.has(index)) {
      if (start !== null && end > start) {
        spans.push({ start, end });
        start = null;
        end = -1;
      }
      continue;
    }

    const token = tokens[index];
    if (!token) {
      continue;
    }

    if (start === null) {
      start = token.start;
      end = token.end;
    } else {
      end = token.end;
    }
  }

  if (start !== null && end > start) {
    spans.push({ start, end });
  }

  const trimmed: DiffSpan[] = [];
  for (const span of spans) {
    let spanStart = span.start;
    let spanEnd = span.end;

    while (spanStart < spanEnd && /\s/.test(text[spanStart] ?? "")) {
      spanStart++;
    }
    while (spanEnd > spanStart && /\s/.test(text[spanEnd - 1] ?? "")) {
      spanEnd--;
    }
    if (spanEnd > spanStart) {
      trimmed.push({ start: spanStart, end: spanEnd });
    }
  }

  return mergeSpans(trimmed);
}

function computeInlineDiffSpans(leftLine: string, rightLine: string): { left: DiffSpan[]; right: DiffSpan[] } {
  if (leftLine === rightLine) {
    return { left: [], right: [] };
  }
  if (leftLine.length > MAX_INLINE_DIFF_LINE_LENGTH || rightLine.length > MAX_INLINE_DIFF_LINE_LENGTH) {
    return { left: [], right: [] };
  }

  const leftTokens = tokenizeInlineDiff(leftLine);
  const rightTokens = tokenizeInlineDiff(rightLine);
  const leftCount = leftTokens.length;
  const rightCount = rightTokens.length;

  if (leftCount === 0 || rightCount === 0) {
    return {
      left: leftLine.trim().length > 0 ? [{ start: 0, end: leftLine.length }] : [],
      right: rightLine.trim().length > 0 ? [{ start: 0, end: rightLine.length }] : [],
    };
  }

  const table: number[][] = Array.from({ length: leftCount + 1 }, () => Array<number>(rightCount + 1).fill(0));

  for (let leftIndex = 1; leftIndex <= leftCount; leftIndex++) {
    const leftToken = leftTokens[leftIndex - 1];
    for (let rightIndex = 1; rightIndex <= rightCount; rightIndex++) {
      const rightToken = rightTokens[rightIndex - 1];
      if (leftToken?.value === rightToken?.value) {
        table[leftIndex][rightIndex] = (table[leftIndex - 1]?.[rightIndex - 1] ?? 0) + 1;
      } else {
        const top = table[leftIndex - 1]?.[rightIndex] ?? 0;
        const side = table[leftIndex]?.[rightIndex - 1] ?? 0;
        table[leftIndex][rightIndex] = Math.max(top, side);
      }
    }
  }

  const changedLeft = new Set<number>();
  const changedRight = new Set<number>();
  let leftCursor = leftCount;
  let rightCursor = rightCount;

  while (leftCursor > 0 && rightCursor > 0) {
    const leftToken = leftTokens[leftCursor - 1];
    const rightToken = rightTokens[rightCursor - 1];
    if (leftToken?.value === rightToken?.value) {
      leftCursor--;
      rightCursor--;
      continue;
    }

    const top = table[leftCursor - 1]?.[rightCursor] ?? 0;
    const side = table[leftCursor]?.[rightCursor - 1] ?? 0;
    if (top >= side) {
      changedLeft.add(leftCursor - 1);
      leftCursor--;
    } else {
      changedRight.add(rightCursor - 1);
      rightCursor--;
    }
  }

  while (leftCursor > 0) {
    changedLeft.add(leftCursor - 1);
    leftCursor--;
  }
  while (rightCursor > 0) {
    changedRight.add(rightCursor - 1);
    rightCursor--;
  }

  return {
    left: tokensToDiffSpans(leftLine, leftTokens, changedLeft),
    right: tokensToDiffSpans(rightLine, rightTokens, changedRight),
  };
}

export function buildInlineHighlightMap(rows: SplitDiffRow[]): WeakMap<DiffLineEntry, DiffSpan[]> {
  const highlights = new WeakMap<DiffLineEntry, DiffSpan[]>();

  for (const row of rows) {
    if (!row.left || !row.right) {
      continue;
    }
    if (row.left.lineKind !== "remove" || row.right.lineKind !== "add") {
      continue;
    }

    const leftText = normalizeCodeWhitespace(row.left.content);
    const rightText = normalizeCodeWhitespace(row.right.content);
    const inline = computeInlineDiffSpans(leftText, rightText);
    if (inline.left.length > 0) {
      highlights.set(row.left, inline.left);
    }
    if (inline.right.length > 0) {
      highlights.set(row.right, inline.right);
    }
  }

  return highlights;
}
