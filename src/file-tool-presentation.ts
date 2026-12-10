import { Container, Text, type Component } from "@earendil-works/pi-tui";
import {
  buildPendingEditPreviewData,
  buildPendingWritePreviewData,
  type PendingDiffPreviewData,
} from "./pending-diff-preview.ts";
import { renderEditDiffResult } from "./diff/edit-render.ts";
import { renderWriteDiffResult } from "./diff/write-diff.ts";
import {
  countEditLines,
  editSummary,
  writeSummary,
} from "./call-line-summary.ts";
import {
  extractTextOutput,
  formatExpandHint,
  getStringField,
  pluralize,
  textResult,
  toRecord,
  type RenderTheme,
} from "./render-utils.ts";
import { countWriteContentLines } from "./write-display-utils.ts";
import type {
  FoldRenderCall,
  FoldRenderResult,
  ToolRenderContextLike,
  ToolRenderResultOptions,
} from "./renderers.ts";
import type { FoldKitConfig } from "./types.ts";

const EDIT_PREVIEW_STATE_KEY = "__piFoldKitEditPreview";
const WRITE_PREVIEW_STATE_KEY = "__piFoldKitWritePreview";

interface PreviewState {
  key?: string;
  data?: PendingDiffPreviewData;
}

function stateRecord(context: ToolRenderContextLike | undefined): Record<string, unknown> | undefined {
  return context?.state && typeof context.state === "object" && !Array.isArray(context.state)
    ? context.state as Record<string, unknown>
    : undefined;
}

function resolvePreview(
  context: ToolRenderContextLike | undefined,
  stateKey: string,
  key: string,
  compute: () => PendingDiffPreviewData | undefined,
): PendingDiffPreviewData | undefined {
  const carrier = stateRecord(context);
  if (!carrier) {
    return compute();
  }
  const current = carrier[stateKey];
  const state = current && typeof current === "object" && !Array.isArray(current)
    ? current as PreviewState
    : {};
  carrier[stateKey] = state;
  if (state.key !== key) {
    state.key = key;
    state.data = compute();
  }
  return state.data;
}

function filePath(args: unknown): string | undefined {
  return getStringField(args, "file_path") ?? getStringField(args, "path");
}

function buildPendingCall(
  summary: string,
  preview: PendingDiffPreviewData | undefined,
  context: ToolRenderContextLike | undefined,
  config: FoldKitConfig,
  theme: RenderTheme,
): Component {
  const container = new Container();
  container.addChild(new Text(summary, 0, 0));
  if (!preview || !context?.argsComplete || context.isPartial !== true) {
    return container;
  }
  if (preview.notice) {
    container.addChild(new Text(theme.fg("warning", `↳ ${preview.notice}`), 0, 0));
    return container;
  }
  container.addChild(
    renderWriteDiffResult(
      preview.nextContent,
      {
        expanded: context.expanded === true,
        filePath: preview.filePath,
        previousContent: preview.previousContent,
        fileExistedBeforeWrite: preview.fileExistedBeforeWrite,
        headerLabel: preview.headerLabel,
      },
      config,
      theme,
      "",
    ),
  );
  return container;
}

function renderError(
  result: Record<string, unknown>,
  options: ToolRenderResultOptions,
  context: ToolRenderContextLike | undefined,
  theme: RenderTheme,
  label: string,
): Component | undefined {
  if (context?.isError !== true && result.isError !== true) {
    return undefined;
  }
  const detail = extractTextOutput(result);
  if (options.expanded) {
    return textResult(theme.fg("error", detail || label));
  }
  return textResult(
    theme.fg("error", `↳ ${label}`) + formatExpandHint(theme, detail.length > 0),
  );
}

export function createEditPresentation(
  getConfig: () => FoldKitConfig,
): { renderCall: FoldRenderCall; renderResult: FoldRenderResult } {
  return {
    renderCall(args, theme, context) {
      const summary = editSummary(args, theme);
      if (!context?.argsComplete || context.isPartial !== true) {
        return textResult(summary);
      }
      const key = JSON.stringify({ path: filePath(args), edits: toRecord(args).edits ?? null });
      const preview = resolvePreview(
        context,
        EDIT_PREVIEW_STATE_KEY,
        key,
        () => buildPendingEditPreviewData(args, context.cwd ?? process.cwd()),
      );
      return buildPendingCall(summary, preview, context, getConfig(), theme);
    },
    renderResult(result, options, theme, context) {
      if (options.isPartial) {
        const count = countEditLines(context?.args);
        return textResult(theme.fg("warning", `editing...${count > 0 ? ` (${count} ${pluralize(count, "line")})` : ""}`));
      }
      const error = renderError(result, options, context, theme, "Edit failed.");
      if (error) {
        return error;
      }
      return renderEditDiffResult(
        result.details,
        { expanded: options.expanded, filePath: filePath(context?.args) },
        getConfig(),
        theme,
        extractTextOutput(result),
      );
    },
  };
}

export function createWritePresentation(
  getConfig: () => FoldKitConfig,
): { renderCall: FoldRenderCall; renderResult: FoldRenderResult } {
  return {
    renderCall(args, theme, context) {
      const summary = writeSummary(args, theme);
      const content = getStringField(args, "content");
      if (!context?.argsComplete || context.isPartial !== true || content === undefined) {
        return textResult(summary);
      }
      const key = JSON.stringify({ path: filePath(args), content });
      const preview = resolvePreview(
        context,
        WRITE_PREVIEW_STATE_KEY,
        key,
        () => buildPendingWritePreviewData(args, context.cwd ?? process.cwd()),
      );
      return buildPendingCall(summary, preview, context, getConfig(), theme);
    },
    renderResult(result, options, theme, context) {
      if (options.isPartial) {
        const count = countWriteContentLines(getStringField(context?.args, "content"));
        return textResult(theme.fg("warning", `writing...${count > 0 ? ` (${count} ${pluralize(count, "line")})` : ""}`));
      }
      const error = renderError(result, options, context, theme, "Write failed.");
      if (error) {
        return error;
      }
      const previewState = stateRecord(context)?.[WRITE_PREVIEW_STATE_KEY] as PreviewState | undefined;
      const preview = previewState?.data;
      return renderWriteDiffResult(
        getStringField(context?.args, "content"),
        {
          expanded: options.expanded,
          filePath: filePath(context?.args),
          previousContent: preview?.previousContent,
          fileExistedBeforeWrite: preview?.fileExistedBeforeWrite ?? false,
        },
        getConfig(),
        theme,
        extractTextOutput(result),
      );
    },
  };
}
