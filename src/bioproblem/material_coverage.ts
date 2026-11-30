import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

export function inspectMaterialCoverage(sourceDirectory: string, resourceDirectory: string, names: string[]) {
  const roots = [realpathSync(sourceDirectory), realpathSync(resourceDirectory)];
  const inspect = (root: string, name: string) => {
    const path = resolve(root, ...name.split("/"));
    if (!existsSync(path)) return undefined;
    const actual = realpathSync(path), rel = relative(root, actual);
    if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) || !statSync(actual).isFile()) throw new Error("Material must be a regular file inside its declared directory.");
    return { path: actual, sha256: createHash("sha256").update(readFileSync(actual)).digest("hex") };
  };
  return names.map((name) => {
    if (isAbsolute(name) || name.includes("\\") || name.split("/").some((part) => !part || part === "." || part === "..")) throw new Error("Material names must be safe relative paths.");
    const source = inspect(roots[0], name), resource = inspect(roots[1], name);
    const status = !source ? "source_missing" : !resource ? "resource_missing" : source.sha256 !== resource.sha256 ? "resource_stale" : "available";
    return { name, status, source, resource, nextAction: status === "source_missing" ? "Retrieve the missing source or record a bounded source blocker."
      : status === "available" ? "Use the reviewed material with its actual condition and locator."
      : "Expand the resource from available source, review its contents and register the updated version before using new evidence." };
  });
}
