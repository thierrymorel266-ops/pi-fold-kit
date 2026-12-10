/**
 * Fold renderers for pi-fold-kit.
 *
 * Contract:
 * - Display-only: never alter `promptSnippet`, `promptGuidelines`, `description`,
 *   `parameters`, `prepareArguments`, or `execute`.
 * - `renderCall(args, theme, context)` renders a compact single-line or bounded call header.
 * - `renderResult(result, options, theme, context)` renders a folded summary/count/preview/inline
 *   result, and always delegates expanded rendering to the preserved canonical renderer when available.
 */
import { Container, Text, type Component } from "@earendil-works/pi-tui";
import type { FoldKitConfig } from "./types.ts";
import { sanitizeAnsiForThemedOutput } from "./ansi-utils.ts";
import { countEditLines, editSummary, writeSummary } from "./call-line-summary.ts";
import {
  countNonEmptyLines,
  compactOutputLines,
  extractTextOutput,
  formatExpandHint,
  getStringField,
  isLikelyQuietCommand,
  pluralize,
  previewLines,
  shortenPath,
  splitLines,
  textResult,
  toRecord,
  type RenderTheme,
} from "./render-utils.ts";
import { MAX_BASH_COMMAND_DISPLAY_LENGTH, renderFoldedBashCall } from "./bash-call-renderer.ts";

export interface ToolRenderResultOptions {
  expanded: boolean;
  isPartial: boolean;
}

export interface ToolRenderContextLike {
  args?: unknown;
  toolCallId?: string;
  state?: unknown;
  cwd?: string;
  argsComplete?: boolean;
  executionStarted?: boolean;
  showImages?: boolean;
  isError?: boolean;
  isPartial?: boolean;
  expanded?: boolean;
  invalidate?: () => void;
  lastComponent?: Component;
}

export type FoldRenderResult = (
  result: Record<string, unknown>,
  options: ToolRenderResultOptions,
  theme: RenderTheme,
  context?: ToolRenderContextLike,
) => Component;

export type FoldRenderCall = (
  args: unknown,
  theme: RenderTheme,
  context?: ToolRenderContextLike,
) => Component;

export type FoldCategory = "read" | "search" | "bash" | "edit" | "custom" | "mcp";

export type FoldCategoryResolver = FoldCategory | ((args: unknown) => FoldCategory);
export type FoldToolNameResolver = string | ((args: unknown) => string | undefined);
export type FoldCallLineBuilder = (
  args: unknown,
  theme: RenderTheme,
  context?: ToolRenderContextLike,
) => string;
export type FoldInlineStatusFormatter = (
  result: Record<string, unknown>,
  options: ToolRenderResultOptions,
  theme: RenderTheme,
  context?: ToolRenderContextLike,
) => string | undefined;

const BUILT_IN_SEARCH_TOOLS = new Set(["grep", "find", "ls"]);
const BUILT_IN_EDIT_TOOLS = new Set(["edit", "write"]);
const INLINE_CALL_STATE_KEY = "__piFoldKitInlineCall";

interface InlineCallState {
  base: string;
  component: Text;
}

function inlineCallState(context: ToolRenderContextLike | undefined): InlineCallState | undefined {
  const carrier = context?.state;
  if (!carrier || typeof carrier !== "object" || Array.isArray(carrier)) {
    return undefined;
  }
  return (carrier as Record<string, unknown>)[INLINE_CALL_STATE_KEY] as InlineCallState | undefined;
}

function setInlineCallState(
  context: ToolRenderContextLike | undefined,
  state: InlineCallState,
): void {
  const carrier = context?.state;
  if (carrier && typeof carrier === "object" && !Array.isArray(carrier)) {
    (carrier as Record<string, unknown>)[INLINE_CALL_STATE_KEY] = state;
  }
}

export function classifyTool(toolName: string, definition?: unknown): FoldCategory {
  if (toolName === "read") {
    return "read";
  }
  if (BUILT_IN_SEARCH_TOOLS.has(toolName)) {
    return "search";
  }
  if (toolName === "bash") {
    return "bash";
  }
  if (BUILT_IN_EDIT_TOOLS.has(toolName)) {
    return "edit";
  }
  const record = toRecord(definition);
  const label = typeof record.label === "string" ? record.label : "";
  const description = typeof record.description === "string" ? record.description : "";
  const sourceInfo = toRecord(record.sourceInfo);
  const source = typeof sourceInfo.source === "string" ? sourceInfo.source : "";
  if (
    toolName === "mcp" ||
    /\bmcp\b/i.test(label) ||
    /\bmcp\b/i.test(description) ||
    source === "mcp" ||
    /^mcp[_-]/i.test(toolName)
  ) {
    return "mcp";
  }
  return "custom";
}

function renderReadCallLine(args: Record<string, unknown>, theme: RenderTheme): string {
  const path = shortenPath(getStringField(args, "file_path") ?? getStringField(args, "path"));
  const offsetRaw = args.offset;
  const limitRaw = args.limit;
  const offset =
    typeof offsetRaw === "number" && Number.isFinite(offsetRaw) ? offsetRaw : undefined;
  const limit =
    typeof limitRaw === "number" && Number.isFinite(limitRaw) ? limitRaw : undefined;
  let suffix = "";
  if (offset !== undefined || limit !== undefined) {
    const from = offset ?? 1;
    const to = limit !== undefined ? from + limit - 1 : undefined;
    suffix = to !== undefined ? `:${from}-${to}` : `:${from}`;
  }
  return `${theme.fg("toolTitle", theme.bold("read"))} ${theme.fg("accent", path)}${theme.fg("warning", suffix)}`;
}

function renderBashCallLine(args: Record<string, unknown>, theme: RenderTheme): string {
  const command = getStringField(args, "command");
  const display =
    command !== undefined && command.trim().length > 0
      ? command.replace(/\s+/g, " ").trim()
      : "";
  const truncated = display.length > MAX_BASH_COMMAND_DISPLAY_LENGTH
    ? `${display.slice(0, MAX_BASH_COMMAND_DISPLAY_LENGTH - 1)}…`
    : display;
  return `${theme.fg("toolTitle", theme.bold("bash"))} ${theme.fg("accent", `$ ${truncated}`)}`;
}

function renderSearchCallLine(
  toolName: string,
  args: Record<string, unknown>,
  theme: RenderTheme,
): string {
  const scope = shortenPath(getStringField(args, "path") ?? ".");
  const pattern = getStringField(args, "pattern");
  const limitSuffix = args.limit !== undefined ? ` (limit ${args.limit})` : "";
  if (toolName === "grep" && pattern !== undefined) {
    return `${theme.fg("toolTitle", theme.bold("grep"))} ${theme.fg("accent", `/${pattern}/`)} ${theme.fg("muted", `in ${scope}${limitSuffix}`)}`;
  }
  if (toolName === "find") {
    return `${theme.fg("toolTitle", theme.bold("find"))} ${theme.fg("accent", pattern ?? "…")} ${theme.fg("muted", `in ${scope}${limitSuffix}`)}`;
  }
  return `${theme.fg("toolTitle", theme.bold("ls"))} ${theme.fg("accent", scope)}${theme.fg("muted", limitSuffix)}`;
}

function renderGenericCallLine(toolName: string, args: Record<string, unknown>, theme: RenderTheme): string {
  const argCount = Object.keys(args).length;
  const suffix = argCount === 0 ? " (no args)" : ` (${argCount} ${pluralize(argCount, "arg")})`;
  return `${theme.fg("toolTitle", theme.bold(toolName))}${theme.fg("muted", suffix)}`;
}

function renderMcpCallLine(toolName: string, args: Record<string, unknown>, theme: RenderTheme): string {
  const tool = getStringField(args, "tool");
  const server = getStringField(args, "server");
  const connect = getStringField(args, "connect");
  const describe = getStringField(args, "describe");
  const search = getStringField(args, "search");
  const target = tool
    ? server ? `call ${server}:${tool}` : `call ${tool}`
    : connect
      ? `connect ${connect}`
      : describe
        ? server ? `describe ${describe} @${server}` : `describe ${describe}`
        : search
          ? server ? `search "${search}" @${server}` : `search "${search}"`
          : server
            ? `tools ${server}`
            : toolName;
  const argCount = Object.keys(args).length;
  const suffix = argCount === 0 ? " (no args)" : ` (${argCount} ${pluralize(argCount, "arg")})`;
  return `${theme.fg("toolTitle", theme.bold("MCP"))} ${theme.fg("accent", target)}${theme.fg("muted", suffix)}`;
}

export function buildCallLine(
  toolName: string,
  category: FoldCategory,
  args: Record<string, unknown>,
  theme: RenderTheme,
): string {
  switch (category) {
    case "read":
      return renderReadCallLine(args, theme);
    case "edit":
      return toolName === "write" ? writeSummary(args, theme) : editSummary(args, theme);
    case "bash":
      return renderBashCallLine(args, theme);
    case "search":
      return renderSearchCallLine(toolName, args, theme);
    case "mcp":
      return renderMcpCallLine(toolName, args, theme);
    default:
      return renderGenericCallLine(toolName, args, theme);
  }
}

export function buildFoldRenderCall(
  toolName: FoldToolNameResolver,
  category: FoldCategoryResolver,
  config?: FoldKitConfig,
  callLineBuilder?: FoldCallLineBuilder,
): FoldRenderCall {
  return (args, theme, context) => {
    const resolvedToolName =
      typeof toolName === "function" ? (toolName(args) ?? "tool") : toolName;
    const resolvedCategory =
      typeof category === "function" ? category(args) : category;
    const resolveLine = (): string =>
      callLineBuilder
        ? callLineBuilder(args, theme, context)
        : buildCallLine(resolvedToolName, resolvedCategory, toRecord(args), theme);

    if (config && resolveModeFor(config, resolvedToolName, resolvedCategory) === "inline") {
      const base = resolveLine().replace(/ \(no args\)$/, "");
      const previous = inlineCallState(context);
      const component = context?.lastComponent instanceof Text
        ? context.lastComponent
        : previous?.component ?? new Text("", 0, 0);
      component.setText(base);
      setInlineCallState(context, { base, component });
      return component;
    }
    if (resolvedCategory === "bash" && !callLineBuilder) {
      return renderFoldedBashCall(
        toRecord(args) as never,
        theme,
        context as never,
      );
    }
    return textResult(resolveLine());
  };
}

function formatBusyLabel(action: string, lineCount: number, theme: RenderTheme): string {
  const suffix = lineCount > 0 ? ` (${lineCount} ${pluralize(lineCount, "line")})` : "";
  return theme.fg("warning", `${action}...`) + suffix;
}

function formatSummary(
  lines: string[],
  toolName: string,
  isError: boolean,
  theme: RenderTheme,
  showExpandHint: boolean,
  command?: string,
): string {
  if (isError) {
    const headline =
      toolName === "bash"
        ? "command failed"
        : toolName === "read"
          ? "read failed"
          : toolName === "edit"
            ? "edit failed"
            : toolName === "write"
              ? "write failed"
              : `${toolName} failed`;
    return theme.fg("error", `↳ ${headline}`) + formatExpandHint(theme, showExpandHint && lines.length > 0);
  }
  const lineCount = lines.length;
  let summary: string;
  switch (toolName) {
    case "read":
      summary = theme.fg("muted", `↳ loaded ${lineCount} ${pluralize(lineCount, "line")}`);
      break;
    case "grep": {
      const count = countNonEmptyLines(lines);
      summary = theme.fg("muted", `↳ ${count} ${pluralize(count, "match", "matches")} returned`);
      break;
    }
    case "find": {
      const count = countNonEmptyLines(lines);
      summary = theme.fg("muted", `↳ ${count} ${pluralize(count, "result")} returned`);
      break;
    }
    case "ls": {
      const count = countNonEmptyLines(lines);
      summary = theme.fg("muted", `↳ ${count} ${pluralize(count, "entry", "entries")} returned`);
      break;
    }
    case "bash": {
      const noOutput =
        lineCount === 0 ||
        (lineCount === 1 && lines[0]?.trim().toLowerCase() === "(no output)");
      summary = noOutput
        ? isLikelyQuietCommand(command)
          ? theme.fg("muted", "↳ command completed (no output)")
          : theme.fg("muted", "↳ (no output)")
        : theme.fg("muted", `↳ ${lineCount} ${pluralize(lineCount, "line")} returned`);
      break;
    }
    default:
      summary = theme.fg("muted", `↳ ${lineCount} ${pluralize(lineCount, "line")} returned`);
      break;
  }
  const hasExpandableContent =
    lines.length > 0 &&
    !(toolName === "bash" && lines.length === 1 && lines[0]?.trim().toLowerCase() === "(no output)");
  return summary + formatExpandHint(theme, showExpandHint && hasExpandableContent);
}

function formatPreview(
  lines: string[],
  maxLines: number,
  theme: RenderTheme,
  showExpandHint: boolean,
): string {
  if (lines.length === 0) {
    return theme.fg("muted", "↳ (no output)");
  }
  const { shown, remaining } = previewLines(lines, maxLines);
  let text = shown
    .map((line) => theme.fg("toolOutput", sanitizeAnsiForThemedOutput(line)))
    .join("\n");
  if (remaining > 0) {
    text += `\n${theme.fg("muted", `... (${remaining} more ${pluralize(remaining, "line")}`)}${formatExpandHint(theme, showExpandHint)})`;
  }
  return text;
}

export function resolveModeFor(
  config: FoldKitConfig,
  toolName: string,
  category: FoldCategory,
): "inline" | "summary" | "preview" | "count" | "none" {
  const override = config.perTool[toolName];
  if (override?.outputMode !== undefined) {
    return override.outputMode;
  }
  switch (category) {
    case "read":
      return config.categories.read;
    case "search":
      return config.categories.search;
    case "bash":
      return config.categories.bash;
    case "edit":
      return config.categories.edit;
    case "custom":
      return config.categories.custom;
    case "mcp":
      return config.categories.mcp;
  }
}

function formatInlineStatus(
  lines: string[],
  toolName: string,
  category: FoldCategory,
  isError: boolean,
  isPartial: boolean,
  theme: RenderTheme,
): string {
  if (isPartial) {
    return theme.fg("warning", "· running");
  }
  if (isError) {
    return theme.fg("error", "· failed");
  }
  if (lines.length === 0 || (toolName === "bash" && lines[0]?.trim().toLowerCase() === "(no output)")) {
    return theme.fg("muted", "· done");
  }
  const count = countNonEmptyLines(lines);
  const label = category === "search" && toolName === "grep"
    ? pluralize(count, "match", "matches")
    : toolName === "ls"
      ? pluralize(count, "entry", "entries")
      : category === "search"
        ? pluralize(count, "result")
        : pluralize(count, "line");
  return theme.fg("muted", `· ${count} ${label}`);
}

function updateInlineCall(
  context: ToolRenderContextLike | undefined,
  suffix: string,
): Component {
  const state = inlineCallState(context);
  if (state) {
    state.component.setText(`${state.base} ${suffix}`);
  }
  return new Container();
}

export function buildFoldRenderResult(
  config: FoldKitConfig,
  toolName: FoldToolNameResolver,
  category: FoldCategoryResolver,
  original: FoldRenderResult | undefined,
  inlineStatusFormatter?: FoldInlineStatusFormatter,
): FoldRenderResult {
  return (result, options, theme, context) => {
    const resolvedToolName =
      typeof toolName === "function" ? (toolName(context?.args) ?? "tool") : toolName;
    const resolvedCategory =
      typeof category === "function" ? category(context?.args) : category;
    const rawOutput = extractTextOutput(result);
    const lines = compactOutputLines(splitLines(rawOutput), {
      maxCollapsedConsecutiveEmptyLines: 1,
    });
    const isError = context?.isError === true || toRecord(result).isError === true;

    // Expanded mode delegates back to the preserved canonical renderer.
    if (options.expanded) {
      if (original) {
        return original(
          result as never,
          { ...options, expanded: true },
          theme,
          context as never,
        );
      }
      return textResult(formatPreview(lines, lines.length, theme, false));
    }

    const outputMode = resolveModeFor(config, resolvedToolName, resolvedCategory);
    if (outputMode === "inline") {
      const customSuffix = inlineStatusFormatter?.(result, options, theme, context);
      const suffix = customSuffix !== undefined
        ? customSuffix
        : formatInlineStatus(
            lines,
            resolvedToolName,
            resolvedCategory,
            isError,
            options.isPartial,
            theme,
          );
      return updateInlineCall(context, suffix);
    }

    if (options.isPartial) {
      const argsRecord = toRecord(context?.args);
      const lineCount =
        resolvedToolName === "edit"
          ? countEditLines(argsRecord)
          : resolvedToolName === "write"
            ? splitLines(String(getStringField(argsRecord, "content") ?? "")).length
            : 0;
      const action =
        resolvedToolName === "bash"
          ? "running"
          : resolvedToolName === "read"
            ? "reading"
            : resolvedToolName === "edit"
              ? "editing"
              : resolvedToolName === "write"
                ? "writing"
                : "running";
      return textResult(formatBusyLabel(action, lineCount, theme));
    }

    if (isError) {
      if (outputMode === "none") {
        return textResult("");
      }
      return textResult(
        formatSummary(
          lines,
          resolvedToolName,
          true,
          theme,
          config.showExpandHint,
          getStringField(context?.args, "command"),
        ),
      );
    }
    if (outputMode === "none") {
      return textResult("");
    }

    let body: string;
    switch (outputMode) {
      case "count": {
        const count = countNonEmptyLines(lines);
        const unit =
          resolvedCategory === "search" && resolvedToolName === "grep"
            ? { one: "match", many: "matches" }
            : { one: "result", many: "results" };
        body =
          theme.fg("muted", `↳ ${count} ${pluralize(count, unit.one, unit.many)} returned`) +
          formatExpandHint(theme, config.showExpandHint && lines.length > 0);
        break;
      }
      case "preview": {
        body = formatPreview(lines, config.previewLines, theme, config.showExpandHint);
        break;
      }
      case "summary":
      default: {
        body = formatSummary(
          lines,
          resolvedToolName,
          isError,
          theme,
          config.showExpandHint,
          getStringField(context?.args, "command"),
        );
        break;
      }
    }

    return textResult(body);
  };
}
