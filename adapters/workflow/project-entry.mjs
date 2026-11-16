import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, openSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { assert, git, inside, readYaml } from "../workstreams/context.mjs";

const begin = "<!-- BEGIN AGT MANAGED PROJECT -->", end = "<!-- END AGT MANAGED PROJECT -->";
const hash = value => createHash("sha256").update(value).digest("hex");
const safeText = value => typeof value === "string" && value.trim() && !/[`\r\n\0]/.test(value);
function merged(existing, block) {
  const starts = existing.split(begin).length - 1, ends = existing.split(end).length - 1;
  assert(starts === ends && starts <= 1, "AGT entry markers are incomplete or duplicated; reconcile the existing instructions first");
  if (!starts) return existing + (existing ? (existing.endsWith("\n") ? "\n" : "\n\n") : "") + block + "\n";
  const start = existing.indexOf(begin), finish = existing.indexOf(end);
  assert(finish > start, "AGT entry markers are reversed");
  return existing.slice(0, start) + block + existing.slice(finish + end.length);
}
function plan(project, framework) {
  const root = realpathSync(git(project, ["rev-parse", "--show-toplevel"]));
  const manifestPath = inside(root, ".planning/agt/project.yaml"), manifestBytes = readFileSync(manifestPath);
  const manifest = readYaml(manifestPath), base = manifest.agt_base ?? manifest.agt;
  assert(base && /^[a-f0-9]{40,64}$/.test(base.git_revision), "Existing framework revision is required; this command does not initialize or upgrade a project");
  const location = base.path ?? (base === manifest.agt_base ? base.repository : null);
  assert(framework || safeText(location), "Supply --framework when the manifest has no local framework path");
  const frameworkRoot = realpathSync(framework ? resolve(framework) : resolve(root, location));
  assert(frameworkRoot !== root, "Framework must be separate from the product repository");
  assert(git(frameworkRoot, ["cat-file", "-e", `${base.git_revision}^{commit}`], true) !== null, "Locked framework revision is unavailable; restore it before installing the entry");
  assert(existsSync(inside(frameworkRoot, "core/role-contract.md")) && existsSync(inside(frameworkRoot, ".agents/skills")), "Framework contracts/skills are missing");
  const repository = manifest.agt?.repository ?? git(frameworkRoot, ["remote", "get-url", "origin"], true);
  const path = relative(root, frameworkRoot);
  assert(safeText(repository) && safeText(path), "A valid framework origin and local path are required");
  const template = readFileSync(resolve(import.meta.dirname, "../../templates/project-agents.md"), "utf8").trim();
  const block = template.replaceAll("{{AGT_REPOSITORY}}", repository).replaceAll("{{AGT_PATH}}", path);
  assert(block.startsWith(begin) && block.endsWith(end) && !block.includes("{{"), "Invalid or unfinished project entry template");
  const file = inside(root, "AGENTS.md"), before = existsSync(file) ? readFileSync(file, "utf8") : "";
  const content = merged(before, block);
  return { project: root, path: file, framework: frameworkRoot, locked_revision: base.git_revision,
    plan_id: hash(JSON.stringify({ root, before, content, manifest: hash(manifestBytes) })),
    changed: content !== before, content, effect: "AGENTS.md managed block only; workflow policy, locks, stages and product artifacts are unchanged" };
}
export function projectEntry(project, { framework, apply = false, expectedPlan } = {}) {
  if (!apply) return { mode: "preview", ...plan(project, framework) };
  const root = git(project, ["rev-parse", "--show-toplevel"]), lock = resolve(root, git(root, ["rev-parse", "--git-dir"]), "agt-project-entry.lock");
  const fd = openSync(lock, "wx");
  let temp;
  try {
    writeFileSync(fd, JSON.stringify({ pid: process.pid }));
    const current = plan(root, framework);
    if (!current.changed) return { ...current, mode: "unchanged" };
    assert(expectedPlan === current.plan_id, "Entry plan changed or --expected-plan is missing; preview again before applying");
    temp = resolve(dirname(current.path), `.agt-entry-${randomUUID()}.tmp`);
    writeFileSync(temp, current.content, { flag: "wx", mode: existsSync(current.path) ? statSync(current.path).mode & 0o777 : 0o644 });
    // Recheck immediately before replacing; external editors do not share our lock.
    assert(plan(root, framework).plan_id === expectedPlan, "Entry inputs changed during installation; preview again");
    renameSync(temp, current.path);
    return { ...current, mode: "applied" };
  } finally {
    if (temp && existsSync(temp)) unlinkSync(temp);
    closeSync(fd); unlinkSync(lock);
  }
}
