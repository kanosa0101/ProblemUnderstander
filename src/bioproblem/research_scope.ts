import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

// Prevent accidental research-history access through ordinary tool arguments.
// This is not an OS sandbox or an adversarial arbitrary-code security boundary.
const normalize = (text: string) => text.replaceAll("\\", "/")
  .replace(/\/([a-z])\//gi, "$1:/").replace(/\/{2,}/g, "/").toLowerCase();
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === "object") return Object.values(value).flatMap(strings);
  return [];
}
export function createResearchScopeGuard(projectRoot: string) {
  const file = resolve(projectRoot, ".pi/research-scope.json");
  if (!existsSync(file)) return () => undefined;
  const config = JSON.parse(readFileSync(file, "utf8"));
  if (config.version !== 1 || !Array.isArray(config.deniedRoots) || !config.deniedRoots.every((p: unknown) => typeof p === "string" && p.length > 3)) {
    throw new Error("Invalid research scope configuration.");
  }
  const allowed = [projectRoot, ...(config.allowedRoots ?? [])].map(normalize).sort((a, b) => b.length - a.length);
  const denied = config.deniedRoots.map(normalize);
  return (event: { toolName: string; input: unknown }) => {
    // Scientific text may quote a path; only tools that can access files/execute
    // code or delegate such work need this argument-level guard.
    if (event.toolName.startsWith("bioproblem_") || event.toolName === "bio_database_query") return;
    for (const raw of strings(event.input)) {
      let text = normalize(raw);
      if (/(^|[\s"'`(/=])\.\.([/\s"'`);]|$)/.test(text)) {
        return { block: true, reason: "Research scope: parent-directory traversal is disabled. Use an absolute path inside the current project or an explicitly allowed dependency." };
      }
      for (const path of allowed) {
        // Mask only a whole directory boundary, never a similarly prefixed sibling.
        const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        text = text.replace(new RegExp(`${escaped}(?=$|[/\\s\"'\x60;)])`, "g"), "<allowed-project>");
      }
      if (denied.some((path: string) => text.includes(path))) {
        return { block: true, reason: "Research scope: historical/external research storage is not available to this run. Use current-project capability discovery and supplied public inputs; do not search parent projects." };
      }
    }
  };
}
