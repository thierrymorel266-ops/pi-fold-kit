import { ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import type { FoldKitConfig } from "./types.ts";

const PATCH_STATE_KEY = Symbol.for("pi-fold-kit.patch.v1");

interface ToolExecutionInternals {
  contentBox?: { paddingY?: number; invalidate?: () => void };
}

interface InstalledPatchState {
  uninstall(): void;
}

type GlobalWithPatch = typeof globalThis & {
  [PATCH_STATE_KEY]?: InstalledPatchState;
};

function internals(component: ToolExecutionComponent): ToolExecutionInternals {
  return component as unknown as ToolExecutionInternals;
}

/**
 * Reload-safe, defensive patch of `ToolExecutionComponent.prototype.updateDisplay`.
 * When `compactPadding` is enabled, zeros vertical box padding so tool status
 * backgrounds fit content rows tightly without crashing if Pi internals change.
 */
export function installToolExecutionComponentPatch(
  getConfig: () => Pick<FoldKitConfig, "enabled" | "compactPadding">,
): () => void {
  const globalWithPatch = globalThis as GlobalWithPatch;
  globalWithPatch[PATCH_STATE_KEY]?.uninstall();

  const proto = ToolExecutionComponent?.prototype as unknown as {
    updateDisplay?: (this: ToolExecutionComponent) => void;
  } | undefined;
  const originalUpdateDisplay = proto?.updateDisplay;
  if (!proto || typeof originalUpdateDisplay !== "function") {
    return () => {};
  }

  proto.updateDisplay = function patchedUpdateDisplay(): void {
    originalUpdateDisplay.call(this);
    try {
      const cfg = getConfig();
      if (!cfg.enabled || !cfg.compactPadding) {
        return;
      }
      const box = internals(this)?.contentBox;
      if (box && typeof box === "object" && typeof box.paddingY === "number" && box.paddingY !== 0) {
        box.paddingY = 0;
        if (typeof box.invalidate === "function") {
          box.invalidate();
        }
      }
    } catch {
      // Defensive: never let optional padding compaction disrupt host TUI updates.
    }
  };

  let installed = true;
  const uninstall = (): void => {
    if (!installed) {
      return;
    }
    installed = false;
    proto.updateDisplay = originalUpdateDisplay;
    if (globalWithPatch[PATCH_STATE_KEY]?.uninstall === uninstall) {
      delete globalWithPatch[PATCH_STATE_KEY];
    }
  };

  globalWithPatch[PATCH_STATE_KEY] = { uninstall };
  return uninstall;
}
