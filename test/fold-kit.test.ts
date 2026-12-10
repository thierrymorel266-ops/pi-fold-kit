import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Text } from "@earendil-works/pi-tui";
import {
  isToolExcluded,
  loadFoldKitConfig,
  normalizeFoldKitConfig,
  resolveFoldKitConfigPath,
} from "../src/config.ts";
import {
  FOLD_KIT_API_KEY,
  FOLD_KIT_PENDING_KEY,
  installFoldKitApi,
  uninstallFoldKitApi,
} from "../src/decorate-api.ts";
import {
  assertPromptMetadata,
  isOwnedByOtherExtension,
  registerBuiltInFoldOverrides,
} from "../src/builtin-overrides.ts";
import { resolveModeFor } from "../src/renderers.ts";
import { DEFAULT_FOLD_KIT_CONFIG } from "../src/types.ts";
import { parseDiff } from "../src/diff/diff-parse.ts";
import { renderEditDiffResult } from "../src/diff/edit-render.ts";
import { renderWriteDiffResult } from "../src/diff/write-diff.ts";

const PLAIN_THEME = {
  fg: (_color: string, text: string) => text,
  bg: (_color: string, text: string) => text,
  bold: (text: string) => text,
};

function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
}

function renderLinesText(comp: { render(width: number): readonly string[] }, width: number): string {
  return stripAnsi(comp.render(width).join("\n"));
}

describe("pi-fold-kit configuration and overrides", () => {
  it("uses conservative defaults, normalizes invalid fields, and respects PI_FOLD_KIT_CONFIG", () => {
    assert.equal(DEFAULT_FOLD_KIT_CONFIG.diffViewMode, "auto");
    assert.equal(DEFAULT_FOLD_KIT_CONFIG.compactPadding, true);
    assert.equal(DEFAULT_FOLD_KIT_CONFIG.foldBuiltins, true);
    assert.deepEqual(DEFAULT_FOLD_KIT_CONFIG.excludedTools, []);

    const normalized = normalizeFoldKitConfig({
      diffViewMode: "bogus",
      diffIndicatorMode: "invalid",
      compactPadding: false,
      previewLines: -5,
      categories: { read: "inline", bash: "unknown" },
      perTool: { my_tool: { outputMode: "preview", foldCall: false } },
      excludedTools: ["noisy_tool", "", 42],
    });
    assert.equal(normalized.diffViewMode, "auto");
    assert.equal(normalized.diffIndicatorMode, "bars");
    assert.equal(normalized.compactPadding, false);
    assert.equal(normalized.previewLines, 8);
    assert.equal(normalized.categories.read, "inline");
    assert.equal(normalized.categories.bash, "summary");
    assert.deepEqual(normalized.perTool.my_tool, { outputMode: "preview", foldCall: false });
    assert.deepEqual(normalized.excludedTools, ["noisy_tool"]);

    const dir = mkdtempSync(join(tmpdir(), "pi-fold-kit-cfg-"));
    const prevEnv = process.env.PI_FOLD_KIT_CONFIG;
    try {
      const cfgPath = join(dir, "config.json");
      writeFileSync(
        cfgPath,
        JSON.stringify({ diffViewMode: "unified", compactPadding: false, excludedTools: ["x"] }),
        "utf8",
      );
      process.env.PI_FOLD_KIT_CONFIG = cfgPath;
      assert.equal(resolveFoldKitConfigPath(), cfgPath);

      const loaded = loadFoldKitConfig();
      assert.equal(loaded.exists, true);
      assert.equal(loaded.error, undefined);
      assert.equal(loaded.config.diffViewMode, "unified");
      assert.equal(loaded.config.compactPadding, false);
      assert.equal(isToolExcluded(loaded.config, "x"), true);
      assert.equal(resolveModeFor(loaded.config, "custom_x", "custom"), "summary");
    } finally {
      if (prevEnv === undefined) delete process.env.PI_FOLD_KIT_CONFIG;
      else process.env.PI_FOLD_KIT_CONFIG = prevEnv;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces built-in prompt-metadata guard and first-wins extension ownership", () => {
    assert.equal(assertPromptMetadata("read", { promptSnippet: "Read file contents" }), true);
    assert.equal(assertPromptMetadata("read", { promptSnippet: "" }), false);

    const tools = [
      { name: "read", sourceInfo: { source: "builtin" } },
      { name: "bash", sourceInfo: { source: "extension" } },
    ];
    assert.equal(isOwnedByOtherExtension(tools, "read"), false);
    assert.equal(isOwnedByOtherExtension(tools, "bash"), true);
    assert.equal(isOwnedByOtherExtension(tools, "grep"), false);
  });

  it("keeps result folding enabled when perTool.foldCall is false", () => {
    const registered = new Map<string, { renderCall?: (...args: unknown[]) => unknown; renderResult?: (...args: unknown[]) => unknown }>();
    const fakePi = {
      getAllTools: () => [{ name: "read", sourceInfo: { source: "builtin" } }],
      registerTool: (def: { name: string; renderCall?: (...args: unknown[]) => unknown; renderResult?: (...args: unknown[]) => unknown }) => {
        registered.set(def.name, def);
      },
    };
    const cfg = {
      ...DEFAULT_FOLD_KIT_CONFIG,
      perTool: { read: { foldCall: false, outputMode: "summary" as const } },
    };
    registerBuiltInFoldOverrides(fakePi as never, () => cfg, process.cwd());
    const readTool = registered.get("read");
    assert.ok(readTool?.renderCall && readTool?.renderResult);

    const callComp = readTool.renderCall({ path: "README.md" }, PLAIN_THEME, { isPartial: false }) as { render(w: number): readonly string[] };
    const callText = renderLinesText(callComp, 80);
    assert.ok(callText.includes("README.md"));

    const resComp = readTool.renderResult(
      { content: [{ type: "text", text: "alpha\nbeta\ngamma" }] },
      { expanded: false, isPartial: false },
      PLAIN_THEME,
      { args: { path: "README.md" }, isError: false },
    ) as { render(w: number): readonly string[] };
    const resText = renderLinesText(resComp, 80);
    assert.ok(resText.includes("3 lines"), `expected summary line count, got: ${resText}`);
  });
});

describe("pi-fold-kit global protocol v1", () => {
  it("drains pending queue, supports dynamic adapters, restores on uninstall, and leaves no legacy symbols", () => {
    const g = globalThis as Record<symbol, unknown>;
    const prevApi = g[FOLD_KIT_API_KEY];
    const prevPending = g[FOLD_KIT_PENDING_KEY];
    delete g[FOLD_KIT_API_KEY];

    const origQueuedCall = () => new Text("orig-queued-call", 0, 0);
    const origQueuedResult = () => new Text("orig-queued-result", 0, 0);
    const queuedTool = {
      name: "queued_demo",
      renderCall: origQueuedCall,
      renderResult: origQueuedResult,
    };

    const origLiveCall = (_args?: unknown, _theme?: unknown, _context?: unknown) =>
      new Text("orig-live-call", 0, 0);
    const origLiveResult = (
      _result?: unknown,
      _options?: unknown,
      _theme?: unknown,
      _context?: unknown,
    ) => new Text("orig-live-result", 0, 0);
    const liveTool: {
      name: string;
      renderCall: (...args: unknown[]) => unknown;
      renderResult: (...args: unknown[]) => unknown;
    } = {
      name: "dynamic_mirror",
      renderCall: origLiveCall,
      renderResult: origLiveResult,
    };

    g[FOLD_KIT_PENDING_KEY] = [
      {
        tool: queuedTool,
        adapter: { kind: "read" as const },
      },
    ];
    const symbolsBefore = new Set(Object.getOwnPropertySymbols(globalThis));

    const api = installFoldKitApi(() => ({
      ...DEFAULT_FOLD_KIT_CONFIG,
      perTool: {
        read: { outputMode: "inline" },
      },
    }));

    try {
      const addedSymbols = Object.getOwnPropertySymbols(globalThis).filter(
        (sym) => !symbolsBefore.has(sym),
      );
      assert.deepEqual(addedSymbols, [FOLD_KIT_API_KEY]);
      assert.equal(g[FOLD_KIT_API_KEY], api);
      assert.equal((g[FOLD_KIT_PENDING_KEY] as unknown[]).length, 0);
      assert.notEqual(queuedTool.renderCall, origQueuedCall);
      assert.notEqual(queuedTool.renderResult, origQueuedResult);

      // Decorate live tool with dynamic category, tool name, call line, inline status, and diff extractor
      api.decorateTool(liveTool, {
        kind: "generic",
        resolveCategory: (args) => {
          const a = args as { kind?: string };
          if (a?.kind === "edit") return "edit";
          return "read";
        },
        resolveToolName: (args) => ((args as { kind?: string })?.kind === "edit" ? "edit" : "read"),
        formatCallLine: (args) => `mirror:${(args as { kind?: string })?.kind ?? "read"}`,
        inlineStatusFormatter: (_res, _opts, theme) => theme.fg("muted", "· ok"),
        getEditDiff: (_args, result) => {
          const details = (result as { details?: { filePath?: string; diff?: string } })?.details;
          return details?.diff ? { filePath: details.filePath, diff: details.diff } : undefined;
        },
      });

      const callState: Record<string, unknown> = {};
      const callComp = liveTool.renderCall({ kind: "read" } as never, PLAIN_THEME as never, {
        state: callState,
      } as never) as unknown as Text;
      assert.ok(renderLinesText(callComp, 80).includes("mirror:read"));

      liveTool.renderResult(
        { content: [{ type: "text", text: "line 1\nline 2" }] } as never,
        { expanded: false, isPartial: false } as never,
        PLAIN_THEME as never,
        { args: { kind: "read" }, state: callState } as never,
      );
      assert.ok(renderLinesText(callComp, 80).includes("· ok"));

      const editDiffComp = liveTool.renderResult(
        {
          content: [{ type: "text", text: "updated" }],
          details: { filePath: "src/app.ts", diff: "@@ -1,1 +1,1 @@\n-const a = 1;\n+const a = 2;" },
        } as never,
        { expanded: false, isPartial: false } as never,
        PLAIN_THEME as never,
        { args: { kind: "edit" } } as never,
      ) as unknown as { render(width: number): readonly string[] };
      const diffRendered = renderLinesText(editDiffComp, 100);
      assert.ok(diffRendered.includes("const a = 2;"));
    } finally {
      uninstallFoldKitApi(api);
      assert.equal(queuedTool.renderCall, origQueuedCall);
      assert.equal(queuedTool.renderResult, origQueuedResult);
      assert.equal(liveTool.renderCall, origLiveCall);
      assert.equal(liveTool.renderResult, origLiveResult);

      if (prevApi === undefined) delete g[FOLD_KIT_API_KEY];
      else g[FOLD_KIT_API_KEY] = prevApi;
      if (prevPending === undefined) delete g[FOLD_KIT_PENDING_KEY];
      else g[FOLD_KIT_PENDING_KEY] = prevPending;
    }
  });
});

describe("pi-fold-kit diff parsing and adaptive layout", () => {
  it("parses unified diffs and renders split vs unified layouts by terminal width", () => {
    const sampleDiff = [
      "@@ -1,3 +1,3 @@",
      " const x = 1;",
      "-const y = 2;",
      "+const y = 3;",
      " export { x, y };",
    ].join("\n");

    const parsed = parseDiff(sampleDiff);
    assert.equal(parsed.stats.added, 1);
    assert.equal(parsed.stats.removed, 1);
    assert.equal(parsed.stats.hunks, 1);

    const editComp = renderEditDiffResult(
      { diff: sampleDiff },
      { expanded: false, filePath: "src/example.ts" },
      DEFAULT_FOLD_KIT_CONFIG,
      PLAIN_THEME,
      sampleDiff,
    );

    const wide = renderLinesText(editComp, 140);
    assert.ok(wide.includes("const y = 2;") && wide.includes("const y = 3;"));
    assert.ok(wide.includes("│"), "wide viewport should render split view divider");

    const narrow = renderLinesText(editComp, 72);
    assert.ok(narrow.includes("const y = 3;"));
    assert.ok(!narrow.includes("│  "), "narrow viewport under auto mode should fall back to unified");

    const writeComp = renderWriteDiffResult(
      "const a = 10;\n",
      {
        expanded: false,
        filePath: "src/new.ts",
        previousContent: "const a = 1;\n",
        fileExistedBeforeWrite: true,
      },
      DEFAULT_FOLD_KIT_CONFIG,
      PLAIN_THEME,
      "ok",
    );
    const writeRendered = renderLinesText(writeComp, 100);
    assert.ok(writeRendered.includes("const a = 10;"));
  });
});
