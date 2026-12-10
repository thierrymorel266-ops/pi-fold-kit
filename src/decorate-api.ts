/**
 * Global decoration protocol — pi-fold-kit v1.
 *
 * Published under `Symbol.for("pi-fold-kit.api.v1")` with deferred queue
 * draining via `Symbol.for("pi-fold-kit.pending.v1")` so extension load order
 * never matters and consumers carry zero package dependency on `pi-fold-kit`.
 *
 * Decorations replace ONLY `renderCall` and `renderResult`; prompt snippets,
 * schemas, and `execute` are never modified.
 */
import type { Component } from "@earendil-works/pi-tui";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { FoldKitConfig } from "./types.ts";
import { isToolExcluded } from "./config.ts";
import {
  getCanonicalToolDefinition,
  rememberCanonicalToolDefinition,
  snapshotToolDefinition,
} from "./canonical-tool-definition.ts";
import {
  buildFoldRenderCall,
  buildFoldRenderResult,
  classifyTool,
  resolveModeFor,
  type FoldCallLineBuilder,
  type FoldCategory,
  type FoldCategoryResolver,
  type FoldInlineStatusFormatter,
  type FoldRenderCall,
  type FoldRenderResult,
  type FoldToolNameResolver,
  type ToolRenderContextLike,
  type ToolRenderResultOptions,
} from "./renderers.ts";
import { extractTextOutput, getTextField, toRecord, type RenderTheme } from "./render-utils.ts";
import { renderEditDiffResult } from "./diff/edit-render.ts";
import { renderWriteDiffResult } from "./diff/write-diff.ts";
import type { DiffTheme } from "./diff/diff-palette.ts";
import { logFoldKitDebug } from "./debug-logger.ts";

export const FOLD_KIT_API_KEY = Symbol.for("pi-fold-kit.api.v1");
export const FOLD_KIT_PENDING_KEY = Symbol.for("pi-fold-kit.pending.v1");

export interface EditDiffPayload {
  filePath?: string;
  diff?: string;
  content?: string;
  previousContent?: string;
  fileExistedBeforeWrite?: boolean;
  headerLabel?: string;
}

export interface FoldKitAdapter {
  id?: string;
  toolName?: string;
  kind?: "read" | "edit" | "bash" | "search" | "mcp" | "generic";
  overrideExistingRenderers?: boolean;
  pathFields?: string[];
  getPath?: (args: unknown) => string | undefined;
  getEditLineCount?: (args: unknown) => number;
  resolveCategory?: (args: unknown) => FoldCategory;
  resolveToolName?: (args: unknown) => string | undefined;
  formatCallLine?: FoldCallLineBuilder;
  inlineStatusFormatter?: FoldInlineStatusFormatter;
  getEditDiff?: (
    args: unknown,
    result: unknown,
    context?: ToolRenderContextLike,
  ) => EditDiffPayload | undefined;
  renderCall?: (args: unknown, theme: unknown, context?: ToolRenderContextLike) => Component;
  renderResult?: (
    result: unknown,
    options: ToolRenderResultOptions,
    theme: unknown,
    context?: ToolRenderContextLike,
  ) => Component;
}

export interface FoldKitApi {
  version: 1;
  decorateTool<T>(tool: T, adapter?: FoldKitAdapter): T;
  registerAdapter(adapter: FoldKitAdapter): string;
  unregisterAdapter(id: string): boolean;
  getConfig(): FoldKitConfig;
  renderEditDiff(
    details: { diff: string },
    options: { expanded: boolean; filePath?: string },
    theme: RenderTheme,
    fallbackText?: string,
  ): Component;
  renderWriteDiff(
    content: string | undefined,
    options: {
      expanded: boolean;
      filePath?: string;
      previousContent?: string;
      fileExistedBeforeWrite?: boolean;
      headerLabel?: string;
    },
    theme: RenderTheme,
    fallbackText?: string,
  ): Component;
}

interface PendingFoldKitDecoration {
  tool: unknown;
  adapter?: FoldKitAdapter;
}

interface ToolLike {
  name?: unknown;
  label?: unknown;
  description?: unknown;
  renderCall?: unknown;
  renderResult?: unknown;
}

type GlobalWithFoldKitApi = typeof globalThis & {
  [FOLD_KIT_API_KEY]?: FoldKitApi;
  [FOLD_KIT_PENDING_KEY]?: PendingFoldKitDecoration[];
};

const decoratedDescriptors = new WeakMap<object, Record<string, PropertyDescriptor | undefined>>();
const decoratedObjects = new Set<object>();

function captureDescriptors(tool: object, props: string[]): void {
  if (decoratedDescriptors.has(tool)) {
    return;
  }
  const snapshot: Record<string, PropertyDescriptor | undefined> = {};
  for (const prop of props) {
    snapshot[prop] = Object.getOwnPropertyDescriptor(tool, prop);
  }
  decoratedDescriptors.set(tool, snapshot);
  decoratedObjects.add(tool);
}

export function restoreDecoratedTools(): void {
  for (const tool of decoratedObjects) {
    const snapshot = decoratedDescriptors.get(tool) ?? {};
    for (const [prop, descriptor] of Object.entries(snapshot)) {
      if (descriptor) {
        Object.defineProperty(tool, prop, descriptor);
      } else {
        delete (tool as Record<string, unknown>)[prop];
      }
    }
    decoratedDescriptors.delete(tool);
  }
  decoratedObjects.clear();
}

const DECORATED_PROPERTIES = ["renderCall", "renderResult"] as const;

function classifyToolFromKind(kind: NonNullable<FoldKitAdapter["kind"]>): FoldCategory {
  switch (kind) {
    case "read":
      return "read";
    case "edit":
      return "edit";
    case "bash":
      return "bash";
    case "search":
      return "search";
    case "mcp":
      return "mcp";
    default:
      return "custom";
  }
}

function resolveAdapterKind(toolName: string, adapter?: FoldKitAdapter): FoldCategory {
  if (adapter?.kind) {
    return classifyToolFromKind(adapter.kind);
  }
  return classifyTool(toolName);
}

export function installFoldKitApi(getConfig: () => FoldKitConfig): FoldKitApi {
  const adapters = new Map<string, FoldKitAdapter>();

  const api: FoldKitApi = {
    version: 1,
    decorateTool<T>(tool: T, adapter?: FoldKitAdapter): T {
      const record = toRecord(tool) as unknown as ToolLike;
      const toolName = getTextField(record, "name") ?? "tool";
      const resolvedAdapter = adapter ?? adapters.get(toolName);
      const category = resolveAdapterKind(toolName, resolvedAdapter);
      const config = getConfig();
      if (isToolExcluded(config, toolName)) {
        return tool;
      }

      const sourceDefinition =
        getCanonicalToolDefinition(record as unknown as ToolDefinition)
        ?? (record as unknown as ToolDefinition);
      const canonical = snapshotToolDefinition(sourceDefinition as object) as unknown as Record<string, unknown>;
      const overrideExisting = resolvedAdapter?.overrideExistingRenderers === true;
      const hasCanonicalCall = typeof canonical.renderCall === "function";
      const hasCanonicalResult = typeof canonical.renderResult === "function";

      if (resolvedAdapter?.renderCall && (overrideExisting || !hasCanonicalCall)) {
        canonical.renderCall = resolvedAdapter.renderCall;
      }
      if (resolvedAdapter?.renderResult && (overrideExisting || !hasCanonicalResult)) {
        canonical.renderResult = resolvedAdapter.renderResult;
      }

      const canonicalCall = canonical.renderCall as FoldRenderCall | undefined;
      const canonicalResult = canonical.renderResult as FoldRenderResult | undefined;
      const decorated: Record<string, unknown> = { ...record };

      const resolveEffectiveToolName: FoldToolNameResolver = resolvedAdapter?.resolveToolName
        ? (args: unknown) => resolvedAdapter.resolveToolName?.(args)?.trim() || toolName
        : toolName;
      const resolveEffectiveCategory: FoldCategoryResolver = resolvedAdapter?.resolveCategory
        ? (args: unknown) => resolvedAdapter.resolveCategory!(args)
        : category;

      const evalToolName = (args: unknown): string =>
        typeof resolveEffectiveToolName === "function"
          ? (resolveEffectiveToolName(args) ?? toolName)
          : resolveEffectiveToolName;
      const evalCategory = (args: unknown): FoldCategory =>
        typeof resolveEffectiveCategory === "function"
          ? resolveEffectiveCategory(args)
          : resolveEffectiveCategory;

      const isExcludedFor = (current: FoldKitConfig, effectiveName: string): boolean =>
        isToolExcluded(current, toolName) ||
        (effectiveName !== toolName && isToolExcluded(current, effectiveName));
      const isCallFoldDisabledFor = (current: FoldKitConfig, effectiveName: string): boolean =>
        current.perTool[toolName]?.foldCall === false ||
        (effectiveName !== toolName && current.perTool[effectiveName]?.foldCall === false);

      decorated.renderCall = (
        args: unknown,
        theme: unknown,
        context?: ToolRenderContextLike,
      ) => {
        const current = getConfig();
        const effectiveName = evalToolName(args);
        if (
          (!current.enabled ||
            context?.expanded === true ||
            isCallFoldDisabledFor(current, effectiveName) ||
            isExcludedFor(current, effectiveName)) &&
          canonicalCall
        ) {
          return canonicalCall(args as never, theme as never, context as never);
        }
        return buildFoldRenderCall(
          resolveEffectiveToolName,
          resolveEffectiveCategory,
          current,
          resolvedAdapter?.formatCallLine,
        )(
          args as never,
          theme as never,
          context as never,
        );
      };

      decorated.renderResult = (
        result: unknown,
        options: ToolRenderResultOptions,
        theme: unknown,
        context?: ToolRenderContextLike,
      ) => {
        const current = getConfig();
        const effectiveName = evalToolName(context?.args);
        const effectiveCategory = evalCategory(context?.args);
        if (
          (!current.enabled ||
            isCallFoldDisabledFor(current, effectiveName) ||
            isExcludedFor(current, effectiveName)) &&
          canonicalResult
        ) {
          return canonicalResult(
            result as never,
            options,
            theme as never,
            context as never,
          );
        }
        const isError = context?.isError === true || toRecord(result).isError === true;
        const outputMode = resolveModeFor(current, effectiveName, effectiveCategory);
        if (
          effectiveCategory === "edit" &&
          resolvedAdapter?.getEditDiff &&
          !(isError && !options.expanded) &&
          (options.expanded || (outputMode !== "inline" && outputMode !== "none"))
        ) {
          const diffPayload = resolvedAdapter.getEditDiff(context?.args, result, context);
          if (diffPayload) {
            const fallback = extractTextOutput(result);
            if (typeof diffPayload.diff === "string" && diffPayload.diff.trim().length > 0) {
              return renderEditDiffResult(
                { diff: diffPayload.diff },
                { expanded: options.expanded, filePath: diffPayload.filePath },
                current,
                theme as DiffTheme,
                fallback,
              );
            }
            if (typeof diffPayload.content === "string") {
              return renderWriteDiffResult(
                diffPayload.content,
                {
                  expanded: options.expanded,
                  filePath: diffPayload.filePath,
                  previousContent: diffPayload.previousContent,
                  fileExistedBeforeWrite: diffPayload.fileExistedBeforeWrite,
                  headerLabel: diffPayload.headerLabel,
                },
                current,
                theme as DiffTheme,
                fallback,
              );
            }
          }
        }
        return buildFoldRenderResult(
          current,
          resolveEffectiveToolName,
          resolveEffectiveCategory,
          canonicalResult,
          resolvedAdapter?.inlineStatusFormatter,
        )(
          result as never,
          options,
          theme as never,
          context as never,
        );
      };

      if (tool && typeof tool === "object") {
        captureDescriptors(tool as object, [...DECORATED_PROPERTIES]);
        rememberCanonicalToolDefinition(
          tool as object,
          canonical as unknown as ToolDefinition,
        );
        for (const prop of DECORATED_PROPERTIES) {
          (tool as Record<string, unknown>)[prop] = decorated[prop];
        }
        logFoldKitDebug(`[pi-fold-kit] decorated extension tool in place: ${toolName}`);
      }

      return tool;
    },
    registerAdapter(adapter: FoldKitAdapter): string {
      const id = adapter.id || adapter.toolName || `adapter-${adapters.size + 1}`;
      adapters.set(id, { ...adapter, id });
      if (adapter.toolName) {
        adapters.set(adapter.toolName, { ...adapter, id });
      }
      return id;
    },
    unregisterAdapter(id: string): boolean {
      const adapter = adapters.get(id);
      const removed = adapters.delete(id);
      if (adapter?.toolName) {
        adapters.delete(adapter.toolName);
      }
      return removed;
    },
    getConfig,
    renderEditDiff(
      details: { diff: string },
      options: { expanded: boolean; filePath?: string },
      theme: RenderTheme,
      fallbackText = "",
    ): Component {
      return renderEditDiffResult(details, options, getConfig(), theme as DiffTheme, fallbackText);
    },
    renderWriteDiff(
      content: string | undefined,
      options: {
        expanded: boolean;
        filePath?: string;
        previousContent?: string;
        fileExistedBeforeWrite?: boolean;
        headerLabel?: string;
      },
      theme: RenderTheme,
      fallbackText = "",
    ): Component {
      return renderWriteDiffResult(content, options, getConfig(), theme as DiffTheme, fallbackText);
    },
  };

  const globalWithApi = globalThis as GlobalWithFoldKitApi;
  globalWithApi[FOLD_KIT_API_KEY] = api;

  // Drain any registrations queued by extensions that loaded before pi-fold-kit.
  const queue = globalWithApi[FOLD_KIT_PENDING_KEY];
  if (Array.isArray(queue)) {
    for (const entry of queue.splice(0)) {
      if (entry?.tool && typeof entry.tool === "object") {
        api.decorateTool(entry.tool as never, entry.adapter);
      }
    }
  }

  return api;
}

export function uninstallFoldKitApi(api: FoldKitApi): void {
  const globalWithApi = globalThis as GlobalWithFoldKitApi;
  if (globalWithApi[FOLD_KIT_API_KEY] === api) {
    delete globalWithApi[FOLD_KIT_API_KEY];
  }
  restoreDecoratedTools();
}
