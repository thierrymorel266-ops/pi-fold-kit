import type { ToolDefinition } from "@earendil-works/pi-coding-agent";

/**
 * Maps a display-wrapped tool object back to the definition whose renderers
 * represent the complete, uncollapsed presentation.
 */
type CanonicalDefinitionSource =
  | ToolDefinition
  | ((cwd: string) => ToolDefinition);

const canonicalDefinitions = new WeakMap<object, CanonicalDefinitionSource>();

export function rememberCanonicalToolDefinition(
  wrapped: object,
  canonical: CanonicalDefinitionSource,
): void {
  canonicalDefinitions.set(wrapped, canonical);
}

export function getCanonicalToolDefinition(
  definition: ToolDefinition | undefined,
  cwd?: string,
): ToolDefinition | undefined {
  if (!definition || typeof definition !== "object") {
    return definition;
  }
  const canonical = canonicalDefinitions.get(definition as object);
  return typeof canonical === "function"
    ? canonical(cwd ?? process.cwd())
    : (canonical ?? definition);
}

export function snapshotToolDefinition(definition: object): ToolDefinition {
  return { ...(definition as Record<string, unknown>) } as unknown as ToolDefinition;
}
