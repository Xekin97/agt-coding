import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { git } from "../adapters/workstreams/context.mjs";
import { projectEntry } from "../adapters/workflow/project-entry.mjs";

const begin = "<!-- BEGIN AGT MANAGED PROJECT -->", end = "<!-- END AGT MANAGED PROJECT -->";
function fixture(t, modern = false) {
  const dir = mkdtempSync(join(tmpdir(), "agt-entry-")), framework = join(dir, "framework"), root = join(dir, "product");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const path of [framework, root]) { mkdirSync(path); git(path, ["init", "-q", "-b", "main"]); }
  git(framework, ["config", "user.name", "Fixture"]); git(framework, ["config", "user.email", "fixture@example.invalid"]);
  git(framework, ["config", "commit.gpgsign", "false"]); git(framework, ["remote", "add", "origin", "https://example.invalid/agt.git"]);
  mkdirSync(join(framework, "core")); mkdirSync(join(framework, ".agents/skills"), { recursive: true });
  writeFileSync(join(framework, "core/role-contract.md"), "fixture"); git(framework, ["add", "core"]); git(framework, ["commit", "-qm", "fixture"]);
  const revision = git(framework, ["rev-parse", "HEAD"]);
  mkdirSync(join(root, ".planning/agt"), { recursive: true }); mkdirSync(join(root, "src"));
  const manifest = join(root, ".planning/agt/project.yaml");
  const content = modern ? { agt: { repository: "https://example.invalid/agt.git", path: "../framework", git_revision: revision } }
    : { agt_base: { repository: "../framework", git_revision: revision } };
  writeFileSync(manifest, JSON.stringify(content));
  return { root, framework, manifest, content, revision, file: join(root, "AGENTS.md") };
}
test("legacy entry preview and idempotent apply preserve the project lock and do not adopt workflow policy", t => {
  const f = fixture(t), manifest = readFileSync(f.manifest, "utf8");
  const p = projectEntry(join(f.root, "src"));
  assert.equal(p.mode, "preview"); assert.equal(p.changed, true); assert.equal(existsSync(f.file), false);
  assert.equal(p.locked_revision, f.revision); assert.ok(p.content.includes("https://example.invalid/agt.git"));
  projectEntry(f.root, { apply: true, expectedPlan: p.plan_id });
  assert.equal(readFileSync(f.file, "utf8"), p.content);
  assert.equal(projectEntry(f.root, { apply: true, expectedPlan: p.plan_id }).mode, "unchanged");
  assert.equal(readFileSync(f.manifest, "utf8"), manifest);
  assert.equal(existsSync(join(f.root, ".planning/agt/procedure.json")), false);
});
test("modern manifest replaces only one managed block and preserves project-owned instructions", t => {
  const f = fixture(t, true), before = "# Product instructions\nKeep shared APIs stable.\n\n", after = "\n\n# Review\nUse existing acceptance cases.\n";
  writeFileSync(f.file, `${before}${begin}\nOld block\n${end}${after}`);
  const p = projectEntry(f.root);
  projectEntry(f.root, { apply: true, expectedPlan: p.plan_id });
  const result = readFileSync(f.file, "utf8");
  assert.ok(result.startsWith(before)); assert.ok(result.endsWith(after));
  assert.equal(result.split(begin).length, 2); assert.ok(!result.includes("Old block"));
});
test("changed instructions or manifest invalidate a reviewed entry plan", t => {
  const f = fixture(t), p = projectEntry(f.root);
  writeFileSync(f.file, "Concurrent instructions\n");
  assert.throws(() => projectEntry(f.root, { apply: true, expectedPlan: p.plan_id }), /plan changed/);
  assert.equal(readFileSync(f.file, "utf8"), "Concurrent instructions\n");
  const next = projectEntry(f.root);
  writeFileSync(f.manifest, JSON.stringify({ ...f.content, new_policy: "Retain this policy" }));
  assert.throws(() => projectEntry(f.root, { apply: true, expectedPlan: next.plan_id }), /plan changed/);
  assert.equal(readFileSync(f.file, "utf8"), "Concurrent instructions\n");
});
test("ambiguous markers are rejected without rewriting user instructions", t => {
  const f = fixture(t);
  for (const value of [begin, `${end}\n${begin}`, `${begin}${end}\n${begin}${end}`]) {
    writeFileSync(f.file, value);
    assert.throws(() => projectEntry(f.root), /markers/);
    assert.equal(readFileSync(f.file, "utf8"), value);
  }
});
test("missing locked revision and unknown upstream are not replaced by defaults", t => {
  const f = fixture(t);
  git(f.framework, ["remote", "remove", "origin"]);
  assert.throws(() => projectEntry(f.root), /origin/);
  f.content.agt_base.git_revision = "a".repeat(40); writeFileSync(f.manifest, JSON.stringify(f.content));
  assert.throws(() => projectEntry(f.root), /revision is unavailable/);
  assert.equal(existsSync(f.file), false);
});
test("a symlinked instruction file cannot overwrite an external file", t => {
  const f = fixture(t), external = join(f.framework, "external.md");
  writeFileSync(external, "Keep external instructions"); symlinkSync(external, f.file);
  assert.throws(() => projectEntry(f.root, { apply: true }), /Symlink/);
  assert.equal(readFileSync(external, "utf8"), "Keep external instructions");
});
test("entry CLI previews and applies only an explicitly supplied matching plan", t => {
  const f = fixture(t), cli = resolve(import.meta.dirname, "../adapters/workflow/agt-workflow.mjs");
  const run = args => spawnSync(process.execPath, [cli, "entry", "--project", f.root, ...args], { encoding: "utf8" });
  const p = run([]); assert.equal(p.status, 0, p.stderr);
  const missing = run(["--apply"]); assert.equal(missing.status, 1); assert.equal(existsSync(f.file), false);
  const applied = run(["--apply", "--expected-plan", JSON.parse(p.stdout).plan_id]);
  assert.equal(applied.status, 0, applied.stderr); assert.equal(JSON.parse(applied.stdout).mode, "applied");
});
