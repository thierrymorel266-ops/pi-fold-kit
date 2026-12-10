/**
 * Built-in tool folding via prompt-safe definition wrapping.
 *
 * Bases are constructed from `createXxxToolDefinition` so `promptSnippet`,
 * `promptGuidelines`, `description`, `parameters`, `prepareArguments`, and
 * `execute` remain intact. Only `renderCall` and `renderResult` are wrapped.
 */
import {
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  type ExtensionAPI,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { getTextField, toRecord } from "./render-utils.ts";
import type { FoldKitConfig } from "./types.ts";
import { isToolExcluded } from "./config.ts";
import { rememberCanonicalToolDefinition } from "./canonical-tool-definition.ts";
import {
  renderFoldedBashCall,
  stopBashCallRendering,
} from "./bash-call-renderer.ts";
import {
  createEditPresentation,
  createWritePresentation,
} from "./file-tool-presentation.ts";
import {
  buildFoldRenderCall,
  buildFoldRenderResult,
  classifyTool,
  type FoldCategory,
  type FoldRenderCall,
  type FoldRenderResult,
  type ToolRenderContextLike,
  type ToolRenderResultOptions,
} from "./renderers.ts";
import { logFoldKitDebug } from "./debug-logger.ts";

type DefinitionFactory = (...args: never[]) => unknown;

const BUILT_IN_FACTORIES: Record<string, DefinitionFactory> = {
  read: createReadToolDefinition,
  grep: createGrepToolDefinition,
  find: createFindToolDefinition,
  ls: createLsToolDefinition,
  bash: createBashToolDefinition,
  edit: createEditToolDefinition,
  write: createWriteToolDefinition,
};

interface ToolLike {
  name?: unknown;
  description?: unknown;
  parameters?: unknown;
  promptSnippet?: unknown;
  promptGuidelines?: unknown;
  renderCall?: unknown;
  renderResult?: unknown;
  execute?: unknown;
  sourceInfo?: unknown;
  [key: string]: unknown;
}

/** Assert the prompt-metadata invariant on a built-in base before overriding. */
export function assertPromptMetadata(name: string, base: ToolLike): boolean {
  if (
    typeof base.promptSnippet === "string" &&
    base.promptSnippet.trim().length > 0
  ) {
    return true;
  }
  logFoldKitDebug(
    `[pi-fold-kit] ${name}: prompt metadata missing on Definition base — skipping override.`,
  );
  return false;
}

/** Check whether another extension already owns the tool name (first-wins). */
export function isOwnedByOtherExtension(
  allTools: ReadonlyArray<{ name?: unknown; sourceInfo?: unknown }>,
  name: string,
): boolean {
  const current = allTools.find((tool) => getTextField(tool, "name") === name) as ToolLike | undefined;
  if (!current) {
    return false;
  }
  const sourceInfo = current.sourceInfo as Record<string, unknown> | undefined;
  const source = sourceInfo && typeof sourceInfo.source === "string" ? sourceInfo.source : undefined;
  return source !== undefined && source !== "builtin";
}

export function registerBuiltInFoldOverrides(
  pi: ExtensionAPI,
  getConfig: () => FoldKitConfig,
): void {
  const allTools = typeof pi.getAllTools === "function" ? pi.getAllTools() : [];
  for (const [name, factory] of Object.entries(BUILT_IN_FACTORIES)) {
    const config = getConfig();
    if (!config.foldBuiltins || isToolExcluded(config, name)) {
      continue;
    }
    if (isOwnedByOtherExtension(allTools, name)) {
      logFoldKitDebug(`[pi-fold-kit] ${name}: owned by another extension — skipping built-in override.`);
      continue;
    }

    const bootstrap = factory(process.cwd() as never) as unknown as ToolDefinition;
    if (!assertPromptMetadata(name, bootstrap as unknown as ToolLike)) {
      continue;
    }

    const category = classifyTool(name) as FoldCategory;
    const originalRenderCall = bootstrap.renderCall as FoldRenderCall | undefined;
    const originalRenderResult = bootstrap.renderResult as FoldRenderResult | undefined;
    const filePresentation = name === "edit"
      ? createEditPresentation(getConfig)
      : name === "write"
        ? createWritePresentation(getConfig)
        : undefined;
    const canonicalRenderCall = name === "bash"
      ? ((args: unknown, theme: unknown, context?: ToolRenderContextLike) =>
          renderFoldedBashCall(args as never, theme as never, context as never)) as FoldRenderCall
      : filePresentation?.renderCall ?? originalRenderCall;
    const canonicalRenderResult = filePresentation?.renderResult ?? originalRenderResult;
    const canonicalDefinition = name === "bash" || filePresentation
      ? ({
          ...bootstrap,
          renderCall: canonicalRenderCall,
          renderResult: canonicalRenderResult,
          ...(name === "edit" ? { renderShell: "default" } : {}),
        } as unknown as ToolDefinition)
      : bootstrap;

    const foldedDefinition = {
      ...(bootstrap as unknown as Record<string, unknown>),
      ...(name === "edit" ? { renderShell: "default" } : {}),
      renderCall: (args: unknown, theme: unknown, context?: ToolRenderContextLike) => {
        const cfg = getConfig();
        if (name === "bash" && context?.isPartial === false) {
          stopBashCallRendering(context?.toolCallId);
        }
        const useFolded =
          cfg.enabled &&
          cfg.foldBuiltins &&
          !isToolExcluded(cfg, name) &&
          cfg.perTool[name]?.foldCall !== false;
        if (
          filePresentation &&
          canonicalRenderCall &&
          !(context?.isError === true && useFolded && context?.expanded !== true)
        ) {
          return canonicalRenderCall(args as never, theme as never, context as never);
        }
        if (!useFolded && canonicalRenderCall) {
          return canonicalRenderCall(args as never, theme as never, context as never);
        }
        return buildFoldRenderCall(name, category, cfg)(args as never, theme as never, context as never);
      },
      renderResult: (result: unknown, options: unknown, theme: unknown, context?: ToolRenderContextLike) => {
        const cfg = getConfig();
        if (name === "bash" && context?.isPartial === false) {
          stopBashCallRendering(context?.toolCallId);
        }
        const isError = context?.isError === true || toRecord(result).isError === true;
        const opts = options as ToolRenderResultOptions;
        const useFolded =
          cfg.enabled &&
          cfg.foldBuiltins &&
          !isToolExcluded(cfg, name) &&
          cfg.perTool[name]?.foldCall !== false;
        if (
          filePresentation &&
          canonicalRenderResult &&
          !(isError && !opts.expanded && useFolded)
        ) {
          return canonicalRenderResult(
            result as never,
            options as never,
            theme as never,
            context as never,
          );
        }
        if (!useFolded && canonicalRenderResult) {
          return canonicalRenderResult(
            result as never,
            options as never,
            theme as never,
            context as never,
          );
        }
        return buildFoldRenderResult(cfg, name, category, canonicalRenderResult)(
          result as never,
          options as never,
          theme as never,
          context as never,
        );
      },
    } as unknown as ToolDefinition;

    rememberCanonicalToolDefinition(
      foldedDefinition as object,
      canonicalDefinition,
    );
    pi.registerTool(foldedDefinition);

    logFoldKitDebug(`[pi-fold-kit] registered folded built-in tool: ${name}`);
  }
}
