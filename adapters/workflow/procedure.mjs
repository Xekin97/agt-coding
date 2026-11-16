import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { assert, git, inside, readJson, readYaml, resolveContext } from "../workstreams/context.mjs";
import { validateSummary } from "../delivery/delivery.mjs";

export const POLICY = ".planning/agt/procedure.json";
const hash = value => createHash("sha256").update(value).digest("hex");
const signature = value => hash(JSON.stringify(value));
const nonempty = value => typeof value === "string" && value.trim().length > 0;
const resolved = new Set(["accepted", "approved", "confirmed", "complete", "completed", "closed", "resolved", "superseded", "cancelled", "confirmed_gate_passed", "implementation_authorized_gate_passed"]);
const open = new Set(["open", "pending", "blocking", "changes_requested", "awaiting_user_review", "design_in_progress", "updated_candidate_awaiting_user_review"]);

function write(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
  renameSync(temp, path);
}
function load(project) {
  const context = resolveContext(project), root = context.project;
  const state = readYaml(inside(root, context.state));
  const scope = { task: context.config?.parent?.id ?? state.milestone, workstream: context.id ?? null };
  assert(nonempty(scope.task), "Workflow task identity is missing");
  const file = inside(root, `${dirname(context.state)}/gates.json`);
  const ledger = existsSync(file) ? readJson(file) : { schema_version: 1, grants: [], approvals: {} };
  assert(ledger.schema_version === 1 && Array.isArray(ledger.grants) && ledger.approvals && typeof ledger.approvals === "object", "Invalid gate receipts");
  const policy = existsSync(inside(root, POLICY)) ? readJson(inside(root, POLICY)) : null;
  if (policy) assert(policy.schema_version === 1 && policy.enabled === true && policy.adoption_source, "Invalid procedure policy; do not silently disable an adopted guard");
  return { ...context, root, state, scope, file, ledger, policy };
}
function profileFor(c) {
  if (c.config) return { profile: c.config.profile, digest: signature(c.config.profile) };
  const manifest = readYaml(inside(c.root, ".planning/agt/project.yaml"));
  const pin = manifest.agt_base?.profile ?? manifest.agt?.profile ?? manifest.profile;
  assert(pin && typeof pin === "object" && nonempty(pin.snapshot) && nonempty(pin.sha256), "Locked Profile snapshot and sha256 are required");
  const bytes = readFileSync(inside(c.root, pin.snapshot));
  assert(hash(bytes) === pin.sha256, "Locked Profile snapshot changed");
  const profile = readYaml(inside(c.root, pin.snapshot));
  assert(profile.id === pin.id && profile.version === pin.version, "Locked Profile identity changed");
  return { profile, digest: pin.sha256 };
}
function stagesFor(c) {
  const p = profileFor(c);
  assert(Array.isArray(p.profile.workflow?.stages) && p.profile.workflow.stages.length, "Profile stages are missing");
  assert(c.state.profile === `${p.profile.id}@${p.profile.version}`, "Workflow/Profile mismatch");
  const stages = p.profile.workflow.stages;
  assert(new Set(stages.map(s => s.id)).size === stages.length, "Duplicate Profile stages");
  for (const [i, stage] of stages.entries()) {
    assert(Array.isArray(stage.allowed_roles) && Array.isArray(stage.required_artifacts), "Malformed Profile stage");
    // This pilot supports an ordered pipeline with backward recovery transitions.
    // Reject other graphs rather than silently treating them as the same pipeline.
    assert(Array.isArray(stage.transitions) && (i === stages.length - 1 || stage.transitions.includes(stages[i + 1].id)) && stage.transitions.every(id => stages.slice(0, i + 2).some(s => s.id === id)), "Procedure pilot requires ordered Profile stages with backward recovery transitions");
  }
  return { ...p, stages: p.profile.workflow.stages };
}
function sameScope(a, b) { return a?.task === b.task && (a.workstream ?? null) === b.workstream; }
function pathsFor(c, stage) {
  assert(Array.isArray(stage.required_artifacts), "Profile required_artifacts are missing");
  return stage.required_artifacts.map(path => {
    const prefix = ".planning/milestones/{milestone}/";
    assert(path.startsWith(prefix), "Unsupported Profile artifact scope");
    const root = c.artifact_root ?? `.planning/${c.scope.task.startsWith("Q") ? "quick" : "milestones"}/${c.scope.task}`;
    return `${root}/${path.slice(prefix.length)}`;
  });
}
function files(root, paths) {
  return paths.map(path => ({ path, sha256: hash(readFileSync(inside(root, path))) }));
}
// Bind the relevant original text, not the whole growing decision document.
// A source reference proves provenance and freshness, not human authorship.
export function sourceSnapshot(root, source) {
  assert(source && nonempty(source.path) && nonempty(source.quote) && source.quote.length <= 4000, "Source requires path and an exact bounded quote from existing authorization");
  const body = readFileSync(inside(root, source.path), "utf8");
  assert(body.split(source.quote).length === 2, "Authorization quote is missing or ambiguous in its source");
  const result = { path: source.path, quote: source.quote, sha256: hash(source.quote) };
  if (source.sha256) assert(result.sha256 === source.sha256, "Authorization source changed");
  return result;
}
function pendingItems(c, stage) {
  const result = [];
  const allowed = c.policy ? stagesFor(c).stages.map(s => s.id) : null;
  for (const [kind, entries] of [["decision", c.state.pending_user_decisions], ["change", c.state.open_change_requests]]) {
    assert(entries === undefined || Array.isArray(entries), `Invalid ${kind} list`);
    for (const value of entries ?? []) {
      const item = typeof value === "string" ? { id: value } : value;
      assert(item && nonempty(item.id), `Invalid ${kind} identity`);
      if (item.stages) {
        assert(Array.isArray(item.stages) && item.stages.length && item.stages.every(nonempty), "Item stages must be explicit");
        assert(!allowed || item.stages.every(id => allowed.includes(id)), "Item refers to an unknown stage");
        if (!item.stages.includes(stage)) continue;
      }
      if (resolved.has(item.status) || item.status?.startsWith("superseded_by_")) continue;
      const rule = c.ledger.item_rules?.find(r => r.kind === kind && r.id === item.id && sameScope(r.scope, c.scope) && r.item_digest === signature(item));
      if (rule) {
        sourceSnapshot(c.root, rule.source);
        if (!rule.stages.includes(stage) || !rule.blocks.length) continue;
        result.push({ kind, id: item.id, status: item.status ?? "unclassified", source: item.source ?? null,
          reason: rule.reason, blocks: rule.blocks });
        continue;
      }
      if (item.blocking === false) {
        // Scoped retained limits need a reason/source; an unqualified false is not a waiver.
        assert(nonempty(item.source) && nonempty(item.scope), "Nonblocking item requires scope and source");
        readFileSync(inside(c.root, item.source.split("#")[0]));
        continue;
      }
      result.push({ kind, id: item.id, status: item.status ?? "unclassified", source: item.source ?? null,
        reason: item.blocking === true || open.has(item.status) ? "blocking" : "needs_classification", blocks: ["dispatch", "completion"] });
    }
  }
  return result;
}
function runsFor(c, stage) {
  const dir = inside(c.root, ".planning/agt/model-runs");
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(name => name.endsWith(".json")).map(name => readJson(inside(c.root, `.planning/agt/model-runs/${name}`)))
    .filter(run => run.context?.mode === "stage" && run.context.id === (c.id ?? c.scope.task))
    .filter(run => !run.attempts?.at(-1)?.procedure_scope || sameScope(run.attempts.at(-1).procedure_scope, c.scope))
    .filter(run => run.attempts?.at(-1)?.route?.stage === stage);
}
function obligations(c, stage) {
  return runsFor(c, stage).filter(run => !run.attempts.at(-1).outcome).map(run => {
    const a = run.attempts.at(-1);
    return { task_id: run.task_id, role: a.route.role, attempt: a.number,
      action: a.mode === "native" && !a.runtime_id ? "start_or_cancel_reserved_agent" : "collect_execution_receipt",
      runtime_id: a.runtime_id, execution: a.execution };
  });
}
function checkedApproval(c, stage, digest, upstream) {
  const a = c.ledger.approvals[stage.id];
  assert(a && sameScope(a.scope, c.scope) && a.scope.stage === stage.id, `Missing scoped approval: ${stage.id}`);
  assert(a.profile_digest === digest, `Approval Profile changed: ${stage.id}`);
  assert(signature(a.upstream) === signature(upstream), `Approval upstream changed: ${stage.id}`);
  sourceSnapshot(c.root, a.source);
  assert(JSON.stringify(files(c.root, pathsFor(c, stage))) === JSON.stringify(a.artifacts), `Approved artifacts changed: ${stage.id}`);
  assert(Array.isArray(a.roles) && stage.allowed_roles.every(role => a.roles.some(r => r.role === role)), `Missing role completion: ${stage.id}`);
  // The receipt retains execution identity; later compaction need not keep raw logs.
  return a;
}
function activeGrant(c, stage) {
  const candidates = c.ledger.grants.filter(g => sameScope(g.scope, c.scope) && g.scope.stages.includes(stage));
  for (const grant of candidates.toReversed()) {
    try { sourceSnapshot(c.root, grant.source); return grant; } catch { /* A later valid grant may replace stale text. */ }
  }
  throw Error(`Missing current execution authorization for ${stage}; reuse an existing scoped user decision with authorize`);
}
function inspect(c, { complete = false } = {}) {
  const { profile, digest, stages } = stagesFor(c), index = stages.findIndex(s => s.id === c.state.stage);
  assert(index >= 0, "Unknown workflow stage");
  const stage = stages[index], problems = [], approvals = [];
  const attempt = fn => { try { return fn(); } catch (error) { problems.push(error.message); return null; } };
  const terminal = stage.completion_policy === "terminal";
  const integration = `.agt/deliveries/${c.scope.task}/integration.json`;
  if (terminal && !c.scope.workstream && c.state.status === "complete" && existsSync(inside(c.root, integration))) {
    attempt(() => sourceSnapshot(c.root, c.policy.adoption_source));
    const result = attempt(() => {
      const { summary } = validateSummary(c.root, c.scope.task), receipt = readJson(inside(c.root, integration));
      const target = readJson(inside(c.root, ".agt/delivery.json")).main_branch ?? "main";
      assert(summary.closed === true && receipt.id === c.scope.task && receipt.method === "squash", "Invalid closed delivery receipt");
      assert(git(c.root, ["show", `refs/heads/${target}:${integration}`], true) === readFileSync(inside(c.root, integration), "utf8").trimEnd(), "Closed delivery is not recorded on main");
      return { summary: `.agt/deliveries/${c.scope.task}/summary.json`, integration };
    });
    return { profile: `${profile.id}@${profile.version}`, scope: c.scope, stage: stage.id, status: c.state.status,
      active_role: null, active_agent: null, enforced: true, ready: complete && problems.length === 0,
      problems, pending: [], role_obligations: [], required_roles: [], closed_delivery: result,
      notice: "Closed delivery uses final accepted materials; no discarded execution-stage receipts are reconstructed. Dispatch requires an authorized active task." };
  }
  const grant = terminal ? null : attempt(() => activeGrant(c, stage.id));
  attempt(() => sourceSnapshot(c.root, c.policy.adoption_source));
  if (!complete) {
    if (c.state.status !== "active") problems.push("Workflow is not active");
    if (!stage.allowed_roles.includes(c.state.active_role)) problems.push("Active role is not allowed in this stage");
    attempt(() => {
      const agents = readYaml(inside(c.root, c.agents)).agents.filter(a => a.status === "active");
      assert(agents.length === 1 && agents[0].role === c.state.active_role && agents[0].display_name === c.state.active_agent, "Active role/agent registry mismatch");
    });
  }
  const pending = attempt(() => pendingItems(c, stage.id)) ?? [];
  problems.push(...pending.filter(p => p.blocks.includes(complete ? "completion" : "dispatch")).map(p => `${p.reason}: ${p.kind} ${p.id}`));
  for (const previous of stages.slice(0, index + (complete && !terminal ? 1 : 0))) {
    const approved = attempt(() => checkedApproval(c, previous, digest, approvals));
    if (approved) approvals.push({ stage: previous.id, id: approved.id, digest: signature(approved) });
  }
  const owed = obligations(c, stage.id);
  if (complete) problems.push(...owed.map(item => `Unfinished role execution: ${item.task_id}`));
  const basis = signature({ scope: c.scope, stage: stage.id, profile: digest, grant, approvals });
  const fingerprint = signature({ basis, role: c.state.active_role, agent: c.state.active_agent, pending });
  return { profile: `${profile.id}@${profile.version}`, scope: c.scope, stage: stage.id, active_role: c.state.active_role,
    active_agent: c.state.active_agent, status: c.state.status, enforced: true, ready: problems.length === 0,
    problems, pending, approvals, authorization: grant ? { id: grant.id, scope: grant.scope, source: grant.source.path } : null,
    role_obligations: owed, required_roles: stage.role_sequence ?? stage.allowed_roles,
    historical_baseline: approvals.filter(a => c.ledger.approvals[a.stage].mode === "historical-baseline").map(a => a.stage),
    handoff: c.state.current_handoff ?? null, basis, fingerprint };
}
export function effectiveContext(project, options = {}) {
  const c = load(project);
  if (c.policy) return inspect(c, options);
  return { scope: c.scope, stage: c.state.stage, active_role: c.state.active_role, active_agent: c.state.active_agent,
    status: c.state.status, enforced: false, ready: null, notice: "Legacy project: observation only; no gate approval inferred",
    pending: pendingItems(c, c.state.stage), role_obligations: obligations(c, c.state.stage),
    handoff: c.state.current_handoff ?? null, next_action: c.state.next_action ?? null };
}
export function assertDispatch(project) {
  // Legacy projects retain their pinned contract until deliberate adoption.
  const scoped = resolveContext(project);
  if (!existsSync(inside(scoped.project, POLICY))) return null;
  const value = effectiveContext(project);
  assert(value.ready, `Procedure gate blocked: ${value.problems.join("; ")}`);
  return value;
}
export function assertFreshDispatch(project, fingerprint) {
  const current = assertDispatch(project);
  assert(current?.fingerprint === fingerprint, "Execution context changed; review the current scope/approvals before accepting or starting this attempt");
}
function mutate(project, fn) {
  const c = load(project), lock = `${c.file}.lock`;
  mkdirSync(dirname(lock), { recursive: true });
  const fd = openSync(lock, "wx");
  try { writeFileSync(fd, JSON.stringify({ pid: process.pid })); return fn(load(project)); }
  finally { closeSync(fd); unlinkSync(lock); }
}
export function adopt(project, input) {
  return mutate(project, c => {
    assert(!c.policy, "Procedure already adopted; reuse existing policy");
    const { stages, digest } = stagesFor(c);
    const policy = { schema_version: 1, enabled: true, adoption_source: sourceSnapshot(c.root, input.source) };
    if (input.baseline) {
      assert(sameScope(input.baseline.scope, c.scope), "Historical baseline scope mismatch");
      const index = stages.findIndex(s => s.id === c.state.stage), previous = stages.slice(0, index);
      assert(index > 0 && Array.isArray(input.baseline.stages) && input.baseline.stages.length === previous.length, "Import only the exact stages preceding the current stage");
      const upstream = [];
      for (const stage of previous) {
        const entry = input.baseline.stages.find(s => s.stage === stage.id);
        assert(entry && nonempty(entry.id) && entry.evidence?.length, "Historical baseline requires acceptance source and evidence");
        const receipt = { schema_version: 1, id: entry.id, mode: "historical-baseline", scope: { ...c.scope, stage: stage.id }, profile_digest: digest,
          source: sourceSnapshot(c.root, entry.source), evidence: files(c.root, entry.evidence), artifacts: files(c.root, pathsFor(c, stage)), upstream: [...upstream],
          roles: stage.allowed_roles.map(role => ({ role, mode: "historical", execution: "not_reconstructed" })) };
        c.ledger.approvals[stage.id] = receipt;
        upstream.push({ stage: stage.id, id: entry.id, digest: signature(receipt) });
      }
      // Activate only after the explicitly imported, labelled baseline is durable.
      write(c.file, c.ledger);
    }
    write(inside(c.root, POLICY), policy);
    return { policy: POLICY, adopted: true, next: "Record existing scoped authorization and stage approvals; workflow state is unchanged." };
  });
}
export function classify(project, input) {
  return mutate(project, c => {
    assert(c.policy && sameScope(input.scope, c.scope), "Classify requires the adopted current scope");
    sourceSnapshot(c.root, c.policy.adoption_source);
    const { stages } = stagesFor(c);
    assert(Array.isArray(input.items) && input.items.length, "Classification items are required");
    const rules = input.items.map(value => {
      assert(["decision", "change"].includes(value.kind), "Unknown pending item kind");
      const list = value.kind === "decision" ? c.state.pending_user_decisions : c.state.open_change_requests;
      const item = list?.map(v => typeof v === "string" ? { id: v } : v).find(v => v.id === value.id);
      assert(item && signature(item) === signature(value.expected), "Pending item changed; inspect current state before classifying");
      assert(nonempty(value.reason) && Array.isArray(value.stages) && value.stages.length && value.stages.every(id => stages.some(s => s.id === id)), "Classification requires reason and known stages");
      assert(Array.isArray(value.blocks) && value.blocks.every(v => ["dispatch", "completion"].includes(v)), "Classification blocks must be dispatch and/or completion");
      return { kind: value.kind, id: value.id, scope: c.scope, item_digest: signature(item), stages: value.stages, blocks: value.blocks,
        reason: value.reason, source: sourceSnapshot(c.root, value.source) };
    });
    c.ledger.item_rules ??= [];
    for (const rule of rules) {
      c.ledger.item_rules = c.ledger.item_rules.filter(r => !(sameScope(r.scope, c.scope) && r.kind === rule.kind && r.id === rule.id));
      c.ledger.item_rules.push(rule);
    }
    write(c.file, c.ledger); return { classified: rules };
  });
}
export function authorize(project, input) {
  return mutate(project, c => {
    assert(c.policy, "Adopt the procedure guard first");
    sourceSnapshot(c.root, c.policy.adoption_source);
    const { stages } = stagesFor(c);
    assert(nonempty(input.id) && sameScope(input.scope, c.scope) && Array.isArray(input.scope.stages) && input.scope.stages.length && input.scope.stages.every(id => stages.some(s => s.id === id)), "Authorization requires exact task/workstream and allowed stages");
    const grant = { id: input.id, scope: input.scope, source: sourceSnapshot(c.root, input.source) };
    const previous = c.ledger.grants.find(g => g.id === input.id);
    if (previous) {
      assert(signature(previous) === signature(grant), "Authorization ID is immutable; use a new ID for revised scope");
      return previous;
    }
    c.ledger.grants.push(grant); write(c.file, c.ledger);
    return grant;
  });
}
export function approve(project, input) {
  return mutate(project, c => {
    assert(c.policy, "Adopt the procedure guard first");
    sourceSnapshot(c.root, c.policy.adoption_source);
    const { digest, stages } = stagesFor(c), index = stages.findIndex(s => s.id === input.scope?.stage), stage = stages[index];
    assert(stage && sameScope(input.scope, c.scope) && nonempty(input.id), "Approval requires exact task/workstream/stage and an ID");
    assert(stage.completion_policy !== "terminal", "Terminal state derives from accepted preceding stages; it has no specialist approval");
    assert(index <= stages.findIndex(s => s.id === c.state.stage), "Cannot pre-approve a future stage");
    const grant = activeGrant(c, stage.id);
    assert(!pendingItems(c, stage.id).some(p => p.blocks.includes("completion")), "Resolve or scope current blocking decisions/changes before approval");
    const approvals = [];
    for (const previous of stages.slice(0, index)) {
      const a = checkedApproval(c, previous, digest, approvals);
      approvals.push({ stage: previous.id, id: a.id, digest: signature(a) });
    }
    const basis = signature({ scope: c.scope, stage: stage.id, profile: digest, grant, approvals });
    assert(!obligations(c, stage.id).length, "Collect or cancel outstanding role executions before approval");
    const source = sourceSnapshot(c.root, input.source), artifacts = files(c.root, pathsFor(c, stage));
    const roles = stage.allowed_roles.map(role => {
      const receipt = input.roles?.[role];
      assert(receipt, `Missing role completion: ${role}`);
      if (receipt.mode === "serial") {
        assert(role !== "quality/base", "Independent QA requires a delegated execution receipt");
        assert(nonempty(receipt.executor) && Array.isArray(receipt.evidence) && receipt.evidence.length, "Serial execution needs actual executor and evidence");
        return { role, mode: "serial", executor: receipt.executor, source: sourceSnapshot(c.root, receipt.source), evidence: files(c.root, receipt.evidence), independent: false };
      }
      assert(receipt.mode === "delegated" && Array.isArray(receipt.tasks) && receipt.tasks.length, `Role ${role} requires actual task IDs`);
      const tasks = receipt.tasks.map(id => {
        assert(/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/.test(id), "Invalid task ID");
        const run = readJson(inside(c.root, `.planning/agt/model-runs/${id}.json`)), a = run.attempts?.at(-1);
        assert(run.context?.mode === "stage" && run.context.id === (c.id ?? c.scope.task) && a?.route.role === role && a.route.stage === stage.id, "Role receipt scope mismatch");
        assert(a.outcome === "pass" && nonempty(a.runtime_id) && a.procedure_fingerprint && sameScope(a.procedure_scope, c.scope), "Role has no governed successful execution receipt");
        assert(a.procedure_basis === basis, "Role ran against different upstream approvals/authorization; revalidate the affected work");
        if (role === "quality/base") {
          const implementers = c.ledger.approvals.implementation?.roles ?? [];
          assert(!implementers.some(r => r.tasks?.some(t => t.runtime_id === a.runtime_id)), "Independent QA cannot reuse an implementer runtime");
        }
        assert(a.evidence?.length, "Role receipt has no evidence");
        for (const item of a.evidence) assert(hash(readFileSync(inside(c.root, item.path))) === item.sha256, "Role evidence changed after acceptance");
        return { task_id: id, attempt: a.number, runtime_id: a.runtime_id, evidence: a.evidence.map(({ path, sha256 }) => ({ path, sha256 })) };
      });
      return { role, mode: "delegated", tasks };
    });
    const receipt = { schema_version: 1, id: input.id, scope: input.scope, profile_digest: digest, source, upstream: approvals, artifacts, roles };
    c.ledger.approvals[stage.id] = receipt; write(c.file, c.ledger);
    return receipt;
  });
}
