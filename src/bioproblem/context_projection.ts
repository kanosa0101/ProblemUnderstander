import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { truncateHead, truncateTail } from "@earendil-works/pi-coding-agent";

const protectedInput = /(?:^|[\s/"'])(?:\.pi|\.agents|\.codex)(?:[/\s"']|$)|(?:AGENTS|SKILL|[\w-]*WORKFLOW[\w-]*|[\w-]*REFERENCE)\.md\b|(?:^|[/\s"'])\.env(?:\b|\.)|(?:auth|models|credentials|secrets)\.json\b|id_(?:rsa|ed25519)\b|\.bioproblem\/workspaces\/[^\s"']*problem\.json\b|\b(?:printenv|set-?item\s+env:|get-childitem\s+env:)\b/i;
const credentialAssignment = /(?:api[_-]?key|authorization|access[_-]?token|password)["']?\s*[=:]/i;
const digest = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");

/** Keep every candidate and locator; read full passages from the exact archive. */
function databaseCandidateIndex(text: string, args: Record<string, unknown>): Record<string, unknown> | undefined {
  if (args.operation !== "europepmc_fulltext_search") return;
  try {
    const result = JSON.parse(text);
    if (result.status !== "ok" || result.operation !== args.operation || typeof result.toolRunId !== "string"
      || !Array.isArray(result.data?.results)) return;
    const results = result.data.results.map((paper: Record<string, unknown>) => {
      if (!Array.isArray(paper.matches)) throw new Error("Unknown candidate shape");
      return { ...paper, matches: paper.matches.map((match: Record<string, unknown>, index: number) => {
        if (typeof match.passage !== "string" || typeof match.locator !== "string") throw new Error("Unknown passage shape");
        const { passage, ...metadata } = match;
        return { ...metadata, passageCharacters: passage.length,
          ...(index === 0 ? { passagePreview: passage.slice(0, 240) } : {}) };
      }) };
    });
    return { ...result, data: { ...result.data, results } };
  } catch { return; }
}

/** Request-only projection. Original results stay in Pi's canonical transcript. */
export function projectLargeToolResults(messages: AgentMessage[], options: { root: string; cwd: string; sessionFile?: string }): AgentMessage[] {
  if (!options.sessionFile) return messages;
  const calls = new Map<string, { type: string; id: string; name: string; arguments: Record<string, unknown> }>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const block of message.content) if (block.type === "toolCall") calls.set(block.id, block);
  }
  // Project once by content, not by age: appending turns must not rewrite the
  // previously sent prefix and invalidate its provider cache.
  return messages.map((message) => {
    if (message.role !== "toolResult" || message.isError
      || !["read", "bash", "powershell", "bio_database_query"].includes(message.toolName)
      || !message.content.length || message.content.some(block => block.type !== "text")) return message;
    const call = calls.get(message.toolCallId);
    if (!call || call.name !== message.toolName) return message;
    const database = message.toolName === "bio_database_query";
    const input = database ? JSON.stringify(call.arguments) : call.arguments[message.toolName === "read" ? "path" : "command"];
    if (typeof input !== "string" || !input.trim() || protectedInput.test(input.replaceAll("\\", "/"))
      || credentialAssignment.test(input)) return message;
    const text = message.content.map(block => block.type === "text" ? block.text : "").join("\n");
    if (Buffer.byteLength(text, "utf8") <= (database ? 8 : 16) * 1024
      || /"(?:contextFacts|inputOrigin)"\s*:/i.test(text) || credentialAssignment.test(text)) return message;
    const candidateIndex = database ? databaseCandidateIndex(text, call.arguments) : undefined;
    if (database && !candidateIndex) return message;
    try {
      const root = realpathSync(options.root);
      const stateDirectory = resolve(root, ".bioproblem");
      mkdirSync(stateDirectory, { recursive: true });
      const stateRelative = relative(root, realpathSync(stateDirectory));
      if (!stateRelative || isAbsolute(stateRelative) || stateRelative === ".." || stateRelative.startsWith(`..${sep}`)) return message;
      const directory = resolve(stateDirectory, "context-output");
      mkdirSync(directory, { recursive: true });
      if (realpathSync(directory) !== directory) return message;
      const payloadSha256 = digest(text);
      const payloadPath = resolve(directory, `${payloadSha256}.txt`);
      if (!existsSync(payloadPath)) writeFileSync(payloadPath, text, { flag: "wx" });
      if (digest(readFileSync(payloadPath)) !== payloadSha256) return message;
      const archive = JSON.stringify({ schemaVersion: 1, sessionFile: options.sessionFile, cwd: options.cwd,
        payloadPath, payloadSha256, call, result: message }, null, 2) + "\n";
      const sha256 = digest(archive);
      const archivePath = resolve(directory, `${sha256}.json`);
      if (!existsSync(archivePath)) writeFileSync(archivePath, archive, { flag: "wx" });
      if (digest(readFileSync(archivePath)) !== sha256) return message;
      if (candidateIndex) {
        const projected = JSON.stringify({ ...candidateIndex, contextView: {
          kind: "candidate_index", fullResultPath: payloadPath, fullResultSha256: payloadSha256,
          archivePath, archiveSha256: sha256,
          instruction: "Every candidate and locator is retained. Passage previews are incomplete search aids. Read the relevant full passages from fullResultPath before evaluating scientific support; the original source still requires review.",
        } });
        if (Buffer.byteLength(projected, "utf8") >= Buffer.byteLength(text, "utf8")) return message;
        return { ...message, content: [{ type: "text", text: projected }] };
      }
      const head = truncateHead(text, { maxLines: 80, maxBytes: 3072 }).content;
      const tail = truncateTail(text, { maxLines: 80, maxBytes: 3072 }).content;
      const location = message.toolName === "read"
        ? `File: ${resolve(options.cwd, input)}; offset=${call.arguments.offset ?? 1}; limit=${call.arguments.limit ?? "native default"}.`
        : `Original command and any native full-output path are preserved in the archive.`;
      const notice = `[Large ${message.toolName} output omitted from model context; canonical transcript unchanged. ${location} Full returned text (any native truncation is preserved): ${payloadPath}; SHA-256 ${payloadSha256}. Exact original result and call metadata: ${archivePath}; SHA-256 ${sha256}. Recover needed text ranges with read offset/limit; do not infer missing content.]`;
      return { ...message, content: [{ type: "text", text: `${head}\n\n${notice}\n\n${tail}` }] };
    } catch {
      // A failed archive must leave the original model-visible result intact.
      return message;
    }
  });
}
