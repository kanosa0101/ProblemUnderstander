import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

/** Keep the full MCP result on disk; this view is only for model input. */
export function paperMethodResultView(raw: unknown, directory: string, relativeDirectory: string) {
  const bytes = JSON.stringify(raw, null, 2) + "\n";
  const path = `${relativeDirectory}/mcp-result.json`;
  writeFileSync(resolve(directory, "mcp-result.json"), bytes, { flag: "wx" });
  const archive = { path, sha256: createHash("sha256").update(bytes).digest("hex"), sizeBytes: Buffer.byteLength(bytes) };
  if (archive.sizeBytes <= 16_384) return { result: raw, archive };

  const mcp = raw as { structuredContent?: unknown; content?: Array<{ type?: string; text?: string }>; isError?: boolean } | null;
  let value = mcp?.structuredContent;
  if (value === undefined) {
    const text = mcp?.content?.filter(block => block.type === "text").map(block => block.text ?? "").join("\n");
    try { value = JSON.parse(text ?? ""); } catch { value = text ?? raw; }
  }
  function preview(item: unknown, depth = 0): unknown {
    if (typeof item === "string") return item.length > 1_200 ? { preview: item.slice(0, 1_200), characters: item.length, truncated: true } : item;
    if (item === null || typeof item !== "object") return item;
    if (depth >= 5) return { omitted: true, kind: Array.isArray(item) ? "array" : "object", count: Object.keys(item).length };
    if (Array.isArray(item)) return item.length > 10
      ? { count: item.length, preview: item.slice(0, 10).map(x => preview(x, depth + 1)), truncated: true }
      : item.map(x => preview(x, depth + 1));
    const entries = Object.entries(item);
    return Object.fromEntries(entries.slice(0, 40).map(([key, value]) => [key, preview(value, depth + 1)])
      .concat(entries.length > 40 ? [["_omittedKeys", entries.length - 40]] : []));
  }
  let summary = preview(value);
  if (Buffer.byteLength(JSON.stringify(summary)) > 12_000) summary = { omitted: true, reason: "Result exceeds the bounded preview; inspect the archived JSON or output artifacts for requested values." };
  return { archive, result: { modelView: "bounded_preview", isError: mcp?.isError === true,
    summary, fullResult: archive,
    notice: "Preview is incomplete. Read the saved result or scientific output artifacts for any requested counts, ranks or values; absence from this preview is not absence from the result." } };
}
