/**
 * Optional diagnostic logger (no-op unless `debugLogPath` is configured).
 */
import { appendFileSync } from "node:fs";

let debugLogPath: string | undefined;

export function setFoldKitDebugLogPath(path: string | undefined): void {
  debugLogPath = path;
}

export function logFoldKitDebug(message: string, ...args: unknown[]): void {
  if (!debugLogPath) {
    return;
  }
  const extra =
    args.length > 0
      ? ` ${args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")}`
      : "";
  try {
    appendFileSync(debugLogPath, `[${new Date().toISOString()}] ${message}${extra}\n`);
  } catch {
    // Ignore debug log write errors so presentation never crashes tool rendering.
  }
}
