import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import * as gate from "../adapters/workflow/procedure.mjs";
import { readRun, recordStarted, recordOutcome, reserveRun } from "../adapters/codex/model-execution.mjs";
import { makeLock, normalizeCatalog, readJson } from "../adapters/codex/model-router.mjs";

const framework = resolve(import.meta.dirname, ".."), cli = join(framework, "adapters/codex/agt-models.mjs");
const names = { "product/to-c": "product-maya", "uiux/base": "designer-tony", "dba/base": "dba-diana", "backend-architect/base": "backend-alex", "frontend-architect/base": "frontend-bob", "backend-implementer/base": "backend-ethan", "frontend-implementer/base": "frontend-claire", "quality/base": "qa-quinn" };
const stageRoles = [
  ["product-planning", ["product/to-c"]], ["uiux-design", ["uiux/base"]],
  ["technical-design", ["dba/base", "backend-architect/base", "frontend-architect/base"]],
  ["implementation", ["backend-implementer/base", "frontend-implementer/base"]], ["verification", ["quality/base"]],
];
function fixture(t, { adopt = true, authorize = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "agt-procedure-")); t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (path, value) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), typeof value === "string" ? value : JSON.stringify(value, null, 2)); };
  const git = spawnSync("git", ["init", "-q", "-b", "main", root]); assert.equal(git.status, 0);
  const profile = { id: "fixture", version: "1", workflow: { stages: stageRoles.map(([id, roles], i) => ({ id, allowed_roles: roles, role_sequence: roles, transitions: i < stageRoles.length - 1 ? [stageRoles[i + 1][0]] : [], required_artifacts: [`.planning/milestones/{milestone}/${id}.md`] })) } };
  const profileBytes = JSON.stringify(profile);
  write(".planning/agt/profile.yaml", profileBytes);
  write(".planning/agt/project.yaml", { agt_base: { profile: { id: "fixture", version: "1", snapshot: ".planning/agt/profile.yaml", sha256: createHash("sha256").update(profileBytes).digest("hex") } } });
  const source = quote => ({ path: "user.md", quote });
  write("user.md", ["Adopt the procedure pilot.", "Continue M001 through its defined stages.", "Approve only the D8 design preview.", "Allow explicit serial responsibility for this fixture.", ...stageRoles.map(([id]) => `Accept the whole ${id} stage for M001.`)].join("\n"));
  const state = { profile: "fixture@1", milestone: "M001", stage: "product-planning", status: "active", active_role: "product/to-c", active_agent: "product-maya", pending_user_decisions: [], open_change_requests: [] };
  const scope = { task: "M001", workstream: null };
  const save = () => { write(".planning/workflow/state.yaml", state); write(".planning/agt/agents.yaml", { agents: [{ role: state.active_role, display_name: state.active_agent, status: "active" }] }); };
  const activate = (stage, role = stageRoles.find(([s]) => s === stage)[1][0]) => { Object.assign(state, { stage, active_role: role, active_agent: names[role] }); save(); };
  save();
  for (const [id] of stageRoles) write(`.planning/milestones/M001/${id}.md`, `Current ${id} output`);
  if (adopt) gate.adopt(root, { source: source("Adopt the procedure pilot.") });
  if (adopt && authorize) gate.authorize(root, { id: "CONTINUE", scope: { ...scope, stages: stageRoles.map(([id]) => id) }, source: source("Continue M001 through its defined stages.") });
  const reserve = (id, role = state.active_role) => {
    const packet = { task_id: id, objective: `Work on ${id}`, inputs: ["user.md"], write_scope: [`.planning/milestones/M001/${state.stage}.md`], acceptance: ["Approved behavior"], risk: "normal", risk_reason: "Isolated test" };
    const context = { mode: "stage", id: "M001", role, active_agent: names[role] };
    return reserveRun(root, { packet, context, route: { task: "documentation", stage: state.stage, role, failures: 0, risk: "normal", tier: "economy", model: "gpt-6-luna", effort: "medium" }, lock_hash: "fixture", prompt_hash: "fixture", mode: "native" });
  };
  const pass = (id, runtime = `runtime-${id}`) => {
    recordStarted(root, id, { attempt: 1, runtime_id: runtime });
    return recordOutcome(root, id, { attempt: 1, runtime_id: runtime, outcome: "pass", summary: "Checked current output", evidence: [`.planning/milestones/M001/${state.stage}.md`] });
  };
  const approval = (stage, roles) => ({ id: `ACCEPT-${stage}`, scope: { ...scope, stage }, source: source(`Accept the whole ${stage} stage for M001.`), roles });
  const complete = (stage, options = {}) => {
    const roles = {};
    for (const role of stageRoles.find(([s]) => s === stage)[1]) {
      activate(stage, role); const id = `${stage}-${role.split("/")[0]}`;
      reserve(id); pass(id, options.runtime); roles[role] = { mode: "delegated", tasks: [id] };
    }
    return gate.approve(root, approval(stage, roles));
  };
  return { root, write, state, save, source, scope, activate, reserve, pass, approval, complete };
}

test("legacy context is observational and never claims the gate passed", t => {
  const f = fixture(t, { adopt: false });
  assert.equal(gate.effectiveContext(f.root).ready, null); assert.equal(gate.assertDispatch(f.root), null);
  assert.equal(existsSync(join(f.root, gate.POLICY)), false);
});
test("a delivered terminal scope checks final materials without reconstructing discarded phase receipts", t => {
  const f = fixture(t, { adopt: false });
  const profile = JSON.parse(readFileSync(join(f.root, ".planning/agt/profile.yaml")));
  profile.workflow.stages.at(-1).transitions = ["milestone-complete"];
  profile.workflow.stages.push({ id: "milestone-complete", completion_policy: "terminal", transitions: [], allowed_roles: [], required_artifacts: [] });
  const bytes = JSON.stringify(profile); f.write(".planning/agt/profile.yaml", bytes);
  const manifest = readJson(join(f.root, ".planning/agt/project.yaml")); manifest.agt_base.profile.sha256 = createHash("sha256").update(bytes).digest("hex"); f.write(".planning/agt/project.yaml", manifest);
  Object.assign(f.state, { stage: "milestone-complete", status: "complete", active_role: null, active_agent: null }); f.save();
  f.write(".agt/delivery.json", { main_branch: "main" });
  const materials = stageRoles.map(([stage]) => { const path = `.planning/milestones/M001/${stage}.md`; return { path, disposition: "current", sha256: createHash("sha256").update(readFileSync(join(f.root, path))).digest("hex") }; });
  f.write(".agt/deliveries/M001/summary.json", { schema_version: 2, id: "M001", closed: true, materials });
  f.write(".agt/deliveries/M001/integration.json", { id: "M001", method: "squash" });
  for(const args of [["add", "."], ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "closed fixture"]]) {
    const r = spawnSync("git", args, { cwd: f.root, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr);
  }
  gate.adopt(f.root, { source: f.source("Adopt the procedure pilot.") });
  assert.equal(gate.effectiveContext(f.root, { complete: true }).ready, true);
  assert.equal(gate.effectiveContext(f.root).ready, false);
  assert.equal(existsSync(join(f.root, ".planning/workflow/gates.json")), false);
  f.write(materials[0].path, "unexpected change");
  assert.equal(gate.effectiveContext(f.root, { complete: true }).ready, false);
});
test("explicit historical baseline imports only preceding stages and never invents runtime receipts", t => {
  const f = fixture(t, { adopt: false }); f.activate("uiux-design");
  const baseline = { scope: f.scope, stages: [{ id: "LEGACY-PRODUCT", stage: "product-planning", source: f.source("Accept the whole product-planning stage for M001."), evidence: [".planning/milestones/M001/product-planning.md"] }] };
  assert.throws(() => gate.adopt(f.root, { source: f.source("Adopt the procedure pilot."), baseline: { ...baseline, stages: [...baseline.stages, { ...baseline.stages[0], stage: "uiux-design" }] } }), /exact stages preceding/);
  assert.equal(existsSync(join(f.root, gate.POLICY)), false);
  gate.adopt(f.root, { source: f.source("Adopt the procedure pilot."), baseline });
  gate.authorize(f.root, { id: "DESIGN", scope: { ...f.scope, stages: ["uiux-design"] }, source: f.source("Continue M001 through its defined stages.") });
  assert.equal(gate.assertDispatch(f.root).ready, true);
  assert.deepEqual(gate.effectiveContext(f.root).historical_baseline, ["product-planning"]);
  assert.equal(existsSync(join(f.root, ".planning/agt/model-runs")), false);
  assert.equal(gate.effectiveContext(f.root, { complete: true }).ready, false);
  f.write(".planning/milestones/M001/product-planning.md", "changed");
  assert.throws(() => gate.assertDispatch(f.root), /artifacts changed/);
});
test("completion blockers allow authorized remediation while changed pending items invalidate classification", t => {
  const f = fixture(t);
  const item = { id: "CURRENT-REVIEW", status: "changes_requested", source: "user.md", scope: "Correct the current product draft" };
  f.state.pending_user_decisions = [item]; f.save();
  gate.classify(f.root, { scope: f.scope, items: [{ kind: "decision", id: item.id, expected: item, stages: ["product-planning"], blocks: ["completion"], reason: "Work is authorized; acceptance is still pending", source: f.source("Continue M001 through its defined stages.") }] });
  assert.equal(gate.assertDispatch(f.root).ready, true);
  assert.equal(gate.effectiveContext(f.root, { complete: true }).ready, false);
  assert.throws(() => gate.approve(f.root, f.approval("product-planning", {})), /blocking decisions/);
  f.state.pending_user_decisions[0].scope = "Changed requirement"; f.save();
  assert.throws(() => gate.assertDispatch(f.root), /CURRENT-REVIEW/);
});
test("D8 local permission cannot authorize implementation or skip technical delivery", t => {
  const f = fixture(t, { authorize: false });
  gate.authorize(f.root, { id: "D8", scope: { ...f.scope, stages: ["uiux-design"] }, source: f.source("Approve only the D8 design preview.") });
  f.activate("implementation");
  const result = gate.effectiveContext(f.root);
  assert.equal(result.ready, false); assert.ok(result.problems.some(p => p.includes("execution authorization")));
  assert.ok(result.problems.some(p => p.includes("technical-design")));
  assert.throws(() => f.reserve("skip-stages"), /gate blocked/);
  assert.equal(readRun(f.root, "skip-stages"), null);
});
test("accepted/superseded and later-stage questions do not repeatedly block authorized work", t => {
  const f = fixture(t);
  f.state.pending_user_decisions = [{ id: "accepted", status: "accepted" }, { id: "old", status: "superseded_by_d24" }, { id: "uat", status: "pending", stages: ["verification"] }]; f.save();
  assert.equal(gate.assertDispatch(f.root).ready, true);
  f.state.pending_user_decisions.push({ id: "current", status: "blocking" }); f.save();
  assert.throws(() => gate.assertDispatch(f.root), /current/);
  f.state.pending_user_decisions.at(-1).stages = ["typo-stage"]; f.save();
  assert.throws(() => gate.assertDispatch(f.root), /unknown stage/);
});
test("dispatch reserves work; startup and completion require real execution identity", t => {
  const f = fixture(t); f.reserve("work");
  assert.equal(gate.effectiveContext(f.root).role_obligations[0].action, "start_or_cancel_reserved_agent");
  assert.throws(() => recordOutcome(f.root, "work", { attempt: 1, outcome: "pass", runtime_id: "runtime-work", summary: "Claim", evidence: ["user.md"] }), /actual native start/);
  recordStarted(f.root, "work", { attempt: 1, runtime_id: "runtime-work" });
  recordStarted(f.root, "work", { attempt: 1, runtime_id: "runtime-work" });
  assert.equal(readRun(f.root, "work").attempts.length, 1);
  assert.throws(() => recordStarted(f.root, "work", { attempt: 1, runtime_id: "other" }), /already started/);
  assert.equal(gate.effectiveContext(f.root).role_obligations[0].action, "collect_execution_receipt");
  f.pass("work"); assert.equal(gate.effectiveContext(f.root).role_obligations.length, 0);
});
test("fresh process reconstructs pending execution without conversation history", t => {
  const f = fixture(t); f.reserve("interrupted");
  const result = spawnSync(process.execPath, [join(framework, "adapters/workflow/agt-workflow.mjs"), "context", "--project", f.root], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).role_obligations[0].task_id, "interrupted");
});
test("upstream edits invalidate dispatch and pass; unrelated authorization append does not", t => {
  const f = fixture(t); f.complete("product-planning"); f.activate("uiux-design");
  const before = gate.assertDispatch(f.root).fingerprint;
  f.write("user.md", readFileSync(join(f.root, "user.md"), "utf8") + "\nAn unrelated future request.");
  assert.equal(gate.assertDispatch(f.root).fingerprint, before);
  f.reserve("design"); recordStarted(f.root, "design", { attempt: 1, runtime_id: "designer" });
  f.write(".planning/milestones/M001/product-planning.md", "Changed requirement");
  assert.throws(() => gate.assertDispatch(f.root), /artifacts changed/);
  assert.throws(() => recordOutcome(f.root, "design", { attempt: 1, outcome: "pass", runtime_id: "designer", summary: "Old review", evidence: ["user.md"] }), /artifacts changed/);
  recordOutcome(f.root, "design", { attempt: 1, outcome: "environment_failure", runtime_id: "designer", summary: "Upstream changed; return for revalidation", evidence: ["user.md"] });
});
test("a stage requires all actual role receipts; serial work stays explicitly non-independent", t => {
  const f = fixture(t); f.complete("product-planning"); f.complete("uiux-design"); f.activate("technical-design");
  assert.throws(() => gate.approve(f.root, f.approval("technical-design", {})), /Missing role completion/);
  const roles = Object.fromEntries(stageRoles[2][1].map(role => [role, { mode: "serial", executor: names[role], evidence: [".planning/milestones/M001/technical-design.md"], source: f.source("Allow explicit serial responsibility for this fixture.") }]));
  const receipt = gate.approve(f.root, f.approval("technical-design", roles));
  assert.ok(receipt.roles.every(r => r.independent === false));
  f.complete("implementation"); f.activate("verification");
  assert.throws(() => gate.approve(f.root, f.approval("verification", { "quality/base": { ...roles["dba/base"], mode: "serial" } })), /Independent QA/);
});
test("future stage acceptance and profile drift are rejected", t => {
  const f = fixture(t);
  assert.throws(() => gate.approve(f.root, f.approval("verification", {})), /future stage/);
  f.write(".planning/agt/profile.yaml", "tampered");
  assert.throws(() => gate.assertDispatch(f.root), /snapshot changed/);
});
test("authorization retries preserve precedence and cannot silently change an existing scope", t => {
  const f = fixture(t);
  const narrow = { id: "NARROW", scope: { ...f.scope, stages: ["product-planning"] }, source: f.source("Continue M001 through its defined stages.") };
  gate.authorize(f.root, narrow);
  const before = gate.assertDispatch(f.root).fingerprint;
  gate.authorize(f.root, { id: "CONTINUE", scope: { ...f.scope, stages: stageRoles.map(([id]) => id) }, source: f.source("Continue M001 through its defined stages.") });
  assert.equal(gate.assertDispatch(f.root).fingerprint, before);
  assert.throws(() => gate.authorize(f.root, { ...narrow, scope: { ...f.scope, stages: ["implementation"] } }), /immutable/);
});
test("independent QA cannot reuse an implementation runtime", t => {
  const f = fixture(t);
  for (const stage of ["product-planning", "uiux-design", "technical-design"]) f.complete(stage);
  f.complete("implementation", { runtime: "implementation-runtime" });
  assert.throws(() => f.complete("verification", { runtime: "implementation-runtime" }), /reuse an implementer/);
});
test("reaccepting changed requirements invalidates downstream approvals even if downstream files are unchanged", t => {
  const f = fixture(t); f.complete("product-planning"); f.complete("uiux-design");
  f.activate("product-planning");
  f.write(".planning/milestones/M001/product-planning.md", "Changed and reaccepted requirement");
  f.reserve("revised-product"); f.pass("revised-product");
  gate.approve(f.root, f.approval("product-planning", { "product/to-c": { mode: "delegated", tasks: ["revised-product"] } }));
  f.activate("technical-design");
  assert.throws(() => gate.assertDispatch(f.root), /Approval upstream changed: uiux-design/);
});
test("real dispatch CLI blocks before model discovery or attempt creation", t => {
  const f = fixture(t); f.activate("implementation");
  f.write("packet.json", { task_id: "missing-upstream", objective: "Reproduce the ai-en gate gap", inputs: ["user.md"], write_scope: ["app.js"], acceptance: ["Follow the process"], risk: "normal", risk_reason: "Fixture" });
  const r = spawnSync(process.execPath, [cli, "dispatch", "--project", f.root, "--lock", "unused.json", "--packet", join(f.root, "packet.json"), "--task", "coding", "--codex", "/nonexistent"], { encoding: "utf8" });
  assert.equal(r.status, 1); assert.match(r.stderr, /Missing scoped approval/); assert.equal(readRun(f.root, "missing-upstream"), null);
});
test("valid CLI dispatch injects generated context and ignores caller-supplied context", t => {
  const f = fixture(t), policy = readJson(join(framework, "models/codex-balanced.json"));
  const catalog = normalizeCatalog([...new Set(Object.values(policy.bindings).map(b => b.model))].map(model => ({ model, supportedReasoningEfforts: ["medium", "high"] })), "fixture");
  f.write("lock.json", makeLock(policy, catalog, "fixture"));
  f.write("packet.json", { task_id: "valid", objective: "Bounded task", inputs: ["user.md"], write_scope: ["app.js"], acceptance: ["Approved scope"], risk: "normal", risk_reason: "Fixture", procedure_context: { bypass: "CALLER_FAKE_AUTHORITY" } });
  const r = spawnSync(process.execPath, [cli, "dispatch", "--project", f.root, "--lock", join(f.root, "lock.json"), "--packet", join(f.root, "packet.json"), "--task", "documentation", "--codex", join(framework, "tests/fixtures/codex-stub.mjs")], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr); const output = JSON.parse(r.stdout);
  assert.match(output.spawn.message, /Current effective AGT procedure/); assert.doesNotMatch(output.spawn.message, /CALLER_FAKE_AUTHORITY/);
  assert.equal(readRun(f.root, "valid").attempts[0].execution, "pending");
});
