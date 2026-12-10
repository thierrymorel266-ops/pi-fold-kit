import { Text } from "@earendil-works/pi-tui";
import type { RenderTheme } from "./render-utils.ts";

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;
const SPINNER_INTERVAL_MS = 200;
const SPINNER_STATE_KEY = "__piFoldKitBashSpinner";
const SYNTHETIC_ID_KEY = "__piFoldKitBashSpinnerId";
const CONTINUATION_INDENT = "  ";

/** Truncation limit for single-line bash call headers when collapsed. */
export const MAX_BASH_COMMAND_DISPLAY_LENGTH = 96;

interface BashCallArgs {
  command?: string;
  commandPrefix?: string;
  shellPath?: string;
  timeout?: number;
}

interface SpinnerState {
  frameIndex: number;
  startedAt?: number;
  timer?: ReturnType<typeof setInterval>;
}

interface SpinnerCarrier {
  [SPINNER_STATE_KEY]?: SpinnerState;
  [SYNTHETIC_ID_KEY]?: string;
}

export interface BashCallRenderContextLike {
  executionStarted?: boolean;
  isPartial?: boolean;
  expanded?: boolean;
  invalidate?: () => void;
  lastComponent?: unknown;
  state?: unknown;
  toolCallId?: string;
}

const statesByToolCallId = new Map<string, SpinnerState>();
let nextSyntheticId = 0;

function toCarrier(value: unknown): SpinnerCarrier | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as SpinnerCarrier
    : undefined;
}

function resolveToolCallId(context: BashCallRenderContextLike): string | undefined {
  if (typeof context.toolCallId === "string" && context.toolCallId.trim().length > 0) {
    return context.toolCallId;
  }
  const carrier = toCarrier(context.state);
  if (!carrier) {
    return undefined;
  }
  carrier[SYNTHETIC_ID_KEY] ??= `state:${++nextSyntheticId}`;
  return carrier[SYNTHETIC_ID_KEY];
}

function getOrCreateState(
  toolCallId: string | undefined,
  carrier: SpinnerCarrier | undefined,
): SpinnerState | undefined {
  if (!toolCallId) {
    return undefined;
  }
  let state = statesByToolCallId.get(toolCallId);
  if (!state) {
    state = { frameIndex: 0 };
    statesByToolCallId.set(toolCallId, state);
  }
  if (carrier) {
    carrier[SPINNER_STATE_KEY] = state;
  }
  return state;
}

function stopSpinner(toolCallId: string | undefined, state: SpinnerState | undefined): void {
  if (!state) {
    return;
  }
  if (state.timer) {
    clearInterval(state.timer);
    state.timer = undefined;
  }
  state.frameIndex = 0;
  state.startedAt = undefined;
  if (toolCallId) {
    statesByToolCallId.delete(toolCallId);
  }
}

export function disposeBashCallRendering(): void {
  for (const [toolCallId, state] of statesByToolCallId) {
    stopSpinner(toolCallId, state);
  }
  statesByToolCallId.clear();
}

export function stopBashCallRendering(toolCallId: string | undefined): void {
  if (!toolCallId) {
    return;
  }
  stopSpinner(toolCallId, statesByToolCallId.get(toolCallId));
}

function formatElapsed(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
  if (totalSeconds < 60) {
    return `${totalSeconds}s`;
  }
  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (totalMinutes < 60) {
    return `${totalMinutes}m ${seconds}s`;
  }
  return `${Math.floor(totalMinutes / 60)}h ${totalMinutes % 60}m`;
}

function isDefaultShellPath(shellPath: string): boolean {
  const normalized = shellPath.trim().replace(/\\/g, "/").toLowerCase();
  const basename = normalized.split("/").pop() || normalized;
  return basename === "bash" || basename === "cmd.exe";
}

function commandDisplay(args: BashCallArgs): string {
  const command =
    typeof args.command === "string" && args.command.trim().length > 0
      ? args.command
      : "...";
  const prefix =
    typeof args.commandPrefix === "string" && args.commandPrefix.trim().length > 0
      ? args.commandPrefix.trim()
      : "";
  return prefix ? `${prefix} ${command}` : command;
}

function buildBashCallText(
  args: BashCallArgs,
  theme: RenderTheme,
  spinnerFrame?: string,
  elapsedMs?: number,
  expanded = false,
): string {
  const commandLines = commandDisplay(args).split("\n");
  const shellSuffix =
    typeof args.shellPath === "string" &&
    args.shellPath.trim().length > 0 &&
    !isDefaultShellPath(args.shellPath)
      ? theme.fg("muted", ` [shell: ${args.shellPath}]`)
      : "";
  const timeoutSuffix = args.timeout
    ? theme.fg("muted", ` (timeout ${args.timeout}s)`)
    : "";
  const spinnerPrefix = spinnerFrame ? theme.fg("warning", `${spinnerFrame} `) : "";
  const elapsedSuffix =
    spinnerFrame && elapsedMs !== undefined
      ? theme.fg("muted", ` · ${formatElapsed(elapsedMs)}`)
      : "";
  const firstPrefix = `${spinnerPrefix}${theme.fg("toolTitle", theme.bold("$"))} `;
  const firstSuffix = `${shellSuffix}${timeoutSuffix}${elapsedSuffix}`;
  const renderLine = (line: string, index: number): string =>
    index === 0
      ? `${firstPrefix}${theme.fg("accent", line)}${firstSuffix}`
      : `${CONTINUATION_INDENT}${theme.fg("accent", line)}`;

  if (expanded) {
    return commandLines.map(renderLine).join("\n");
  }
  if (commandLines.length <= 3) {
    return commandLines
      .map((line, index) => {
        const stableLine =
          index === 0 && line.length > MAX_BASH_COMMAND_DISPLAY_LENGTH
            ? `${line.slice(0, MAX_BASH_COMMAND_DISPLAY_LENGTH - 1)}…`
            : line;
        return renderLine(stableLine, index);
      })
      .join("\n");
  }
  const shown = commandLines.slice(0, 2).map((line, index) => {
    const stableLine =
      index === 0 && line.length > MAX_BASH_COMMAND_DISPLAY_LENGTH
        ? `${line.slice(0, MAX_BASH_COMMAND_DISPLAY_LENGTH - 1)}…`
        : line;
    return renderLine(stableLine, index);
  });
  const remaining = commandLines.length - shown.length;
  shown.push(
    theme.fg("muted", `${CONTINUATION_INDENT}… +${remaining} more lines • Ctrl+O to expand`),
  );
  return shown.join("\n");
}

export function renderFoldedBashCall(
  args: BashCallArgs,
  theme: RenderTheme,
  context: BashCallRenderContextLike = {},
): Text {
  const text = context.lastComponent instanceof Text
    ? context.lastComponent
    : new Text("", 0, 0);
  const carrier = toCarrier(context.state);
  const toolCallId = resolveToolCallId(context);
  const spinnerState = getOrCreateState(toolCallId, carrier);
  const shouldSpin = context.executionStarted === true && context.isPartial === true;
  const expanded = context.expanded === true;

  if (!shouldSpin) {
    stopSpinner(toolCallId, spinnerState);
    text.setText(buildBashCallText(args, theme, undefined, undefined, expanded));
    return text;
  }

  if (spinnerState) {
    spinnerState.startedAt ??= Date.now();
    if (!spinnerState.timer && context.invalidate) {
      spinnerState.timer = setInterval(() => {
        spinnerState.frameIndex = (spinnerState.frameIndex + 1) % SPINNER_FRAMES.length;
        text.setText(
          buildBashCallText(
            args,
            theme,
            SPINNER_FRAMES[spinnerState.frameIndex],
            Date.now() - (spinnerState.startedAt ?? Date.now()),
            expanded,
          ),
        );
        context.invalidate?.();
      }, SPINNER_INTERVAL_MS);
      spinnerState.timer.unref?.();
    }
  }

  const frame = spinnerState ? SPINNER_FRAMES[spinnerState.frameIndex] : undefined;
  const elapsed = spinnerState?.startedAt === undefined
    ? undefined
    : Date.now() - spinnerState.startedAt;
  text.setText(buildBashCallText(args, theme, frame, elapsed, expanded));
  return text;
}
