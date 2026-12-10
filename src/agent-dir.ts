/**
 * Resolve the Pi agent configuration directory.
 */
import { homedir } from "node:os";
import { join } from "node:path";

export function resolvePiAgentDir(): string {
  const explicit = process.env.PI_CODING_AGENT_DIR?.trim() || process.env.PI_AGENT_DIR?.trim();
  if (explicit) return explicit;
  return join(homedir(), ".pi", "agent");
}
