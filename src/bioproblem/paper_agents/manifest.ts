export interface EvidenceResourceCapability {
  path: string;
  status: "source_indexed" | "reviewed" | "reviewed_with_limitations";
  sha256: string;
}

export interface ExecutableMethodCapability {
  dockerImageDigest: `sha256:${string}`;
  sourceRevision: string;
  toolNames: string[];
  validationReportSha256: string;
  externalService?: "alphagenome";
}

interface PaperAgentManifestBase {
  paperAgentId: string;
  paperId: string;
  title: string;
  version: string;
}

export type PaperAgentManifest = PaperAgentManifestBase & (
  | { evidenceResource: EvidenceResourceCapability; executableMethod?: ExecutableMethodCapability }
  | { evidenceResource?: undefined; executableMethod: ExecutableMethodCapability }
);

function objectRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${field} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string, maxLength: number): string {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > maxLength ||
    /[\u0000-\u001f\u007f]/u.test(value)
  ) {
    throw new Error(`${field} must be a nonempty safe string of at most ${maxLength} characters.`);
  }
  return value;
}

function digest(value: unknown, field: string): string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/u.test(value)) {
    throw new Error(`${field} must be a lowercase SHA-256 digest.`);
  }
  return value;
}

function parseEvidenceResource(value: unknown): EvidenceResourceCapability {
  const resource = objectRecord(value, "evidenceResource");
  const path = text(resource.path, "evidenceResource.path", 1024);
  const segments = path.split("/");
  if (
    !path.startsWith(".bioproblem/papers/") ||
    path.includes("\\") ||
    /[<>:"|?*]/u.test(path) ||
    segments.some((segment) => segment === "" || segment === "." || segment === "..")
  ) {
    throw new Error("evidenceResource.path must be a safe project-relative .bioproblem/papers/... path.");
  }

  const status = resource.status;
  if (status !== "source_indexed" && status !== "reviewed" && status !== "reviewed_with_limitations") {
    throw new Error("evidenceResource.status must be source_indexed, reviewed or reviewed_with_limitations.");
  }

  return {
    path,
    status,
    sha256: digest(resource.sha256, "evidenceResource.sha256"),
  };
}

function parseExecutableMethod(value: unknown): ExecutableMethodCapability {
  const method = objectRecord(value, "executableMethod");
  const dockerImageDigest = method.dockerImageDigest;
  if (typeof dockerImageDigest !== "string" || !/^sha256:[a-f0-9]{64}$/u.test(dockerImageDigest)) {
    throw new Error("executableMethod.dockerImageDigest must be sha256:<64 lowercase hexadecimal characters>.");
  }

  const sourceRevision = text(method.sourceRevision, "executableMethod.sourceRevision", 128);
  const isCommitHash = /^[a-f0-9]{7,64}$/u.test(sourceRevision);
  const isSimpleRef =
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(sourceRevision) &&
    !sourceRevision.includes("..") &&
    !sourceRevision.endsWith(".") &&
    !sourceRevision.toLowerCase().endsWith(".lock");
  if (!isCommitHash && !isSimpleRef) {
    throw new Error("executableMethod.sourceRevision must be a commit hash or a safe simple tag/ref.");
  }

  const toolNames = method.toolNames;
  if (
    !Array.isArray(toolNames) ||
    toolNames.length === 0 ||
    toolNames.some((name) => typeof name !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(name)) ||
    new Set(toolNames).size !== toolNames.length
  ) {
    throw new Error("executableMethod.toolNames must contain safe, nonempty, unique identifiers.");
  }

  if (method.externalService !== undefined && method.externalService !== "alphagenome") {
    throw new Error("executableMethod.externalService must be alphagenome when provided.");
  }

  return {
    dockerImageDigest,
    sourceRevision,
    toolNames: [...toolNames],
    validationReportSha256: digest(method.validationReportSha256, "executableMethod.validationReportSha256"),
    ...(method.externalService === "alphagenome" ? { externalService: "alphagenome" as const } : {}),
  };
}

export function parsePaperAgentManifest(value: unknown): PaperAgentManifest {
  const input = objectRecord(value, "Paper Agent manifest");
  const paperAgentId = text(input.paperAgentId, "paperAgentId", 128);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(paperAgentId) || paperAgentId.includes("..")) {
    throw new Error("paperAgentId must be a safe identifier.");
  }

  const paperId = text(input.paperId, "paperId", 256);
  if (
    !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/u.test(paperId) ||
    paperId.includes("\\") ||
    paperId.split(/[/:]/u).some((segment) => segment === ".." || segment === ".")
  ) {
    throw new Error("paperId must be a safe paper identifier.");
  }

  const title = text(input.title, "title", 500);
  const version = text(input.version, "version", 64);
  if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/u.test(version)) {
    throw new Error("version must be a safe version identifier.");
  }

  const hasEvidenceResource = input.evidenceResource !== undefined;
  const hasExecutableMethod = input.executableMethod !== undefined;
  if (!hasEvidenceResource && !hasExecutableMethod) {
    throw new Error("Paper Agent manifest must include at least one capability.");
  }

  const manifest: Record<string, unknown> = { paperAgentId, paperId, title, version };
  if (hasEvidenceResource) manifest.evidenceResource = parseEvidenceResource(input.evidenceResource);
  if (hasExecutableMethod) manifest.executableMethod = parseExecutableMethod(input.executableMethod);
  return manifest as PaperAgentManifest;
}
