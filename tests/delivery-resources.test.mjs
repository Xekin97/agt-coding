import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { git } from "../adapters/workstreams/context.mjs";
import * as delivery from "../adapters/delivery/delivery.mjs";
import { cleanupResource, resourceInventory, retainResource } from "../adapters/delivery/resources.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "agt-resources-")), root = join(dir, "project");
  t.after(() => rmSync(dir, { recursive: true, force: true })); mkdirSync(root);
  git(root, ["init", "-b", "main"]); git(root, ["config", "user.name", "Fixture"]); git(root, ["config", "user.email", "test@example.invalid"]); git(root, ["config", "commit.gpgsign", "false"]);
  const write = (base, path, value) => { mkdirSync(dirname(join(base, path)), { recursive: true }); writeFileSync(join(base, path), typeof value === "string" ? value : JSON.stringify(value)); };
  const commit = base => { git(base, ["add", "."]); git(base, ["commit", "-m", "fixture"]); };
  write(root, "app.txt", "initial"); write(root, ".gitignore", "cache/\n"); write(root, "docs/deployment.md", "Fixture only"); commit(root);
  delivery.initialize(root, { schema_version: 2, planning_storage: "branch", adoption_source: "Fixture authorization", deployment_document: "docs/deployment.md" }); commit(root);
  const id = "Q001-cleanup", started = delivery.start(root, { id, approval: "Start the fixture task", purpose: "Fix a bounded UI issue" }), source = started.worktree;
  const unit = delivery.unitRoot(id);
  write(source, "app.txt", "delivered"); write(source, `${unit}/final.md`, "Accepted final work"); commit(source);
  delivery.review(source, id, { reviewer: "delivery-jordan", outcome: "Delivered", verification: "Fixture assertion", limitations: "No deployment", retained_items: [], materials: delivery.inventory(source, id).map(f => ({ path: f.path, disposition: "current", reason: "Current result" })) });
  delivery.seal(source, id, { status: "accepted", approval: `${unit}/final.md` }); commit(source);
  const candidate = delivery.prepare(source, { id });
  delivery.verify(source, { id, reviewer: "qa-quinn", approval: "Fixture verification", commands: [[process.execPath, "-e", "if(require('node:fs').readFileSync('app.txt','utf8')!=='delivered')process.exit(1)"]] });
  const result = delivery.finish(source, { id });
  const remove = path => { const plan = cleanupResource(root, { path }); return cleanupResource(root, { path, apply: true, expectedHead: plan.head, expectedMain: plan.target_commit }); };
  return { dir, root, id, source, candidate: candidate.worktree, result, write, commit, remove };
}
test("start records purpose in a predictable directory; finish reports remaining resources", t => {
  const f = fixture(t);
  assert.equal(f.source, join(realpathSync(f.dir), ".agt-worktrees/project/quick", f.id));
  assert.equal(f.result.status, "delivered"); assert.equal(f.result.resource_closeout.status, "review_required");
  const rows = resourceInventory(f.root, { id: f.id }).worktrees;
  assert.equal(rows.length, 2); assert.equal(rows.find(r => r.kind === "source").purpose, "Fix a bounded UI issue");
  assert.ok(rows.every(r => r.eligible));
});
test("squash receipts prove source delivery even though source is not a main ancestor", t => {
  const f = fixture(t);
  assert.equal(git(f.root, ["merge-base", "--is-ancestor", `quick/${f.id}`, "main"], true), null);
  const plan = cleanupResource(f.root, { path: f.source }); assert.equal(plan.eligible, true); assert.ok(existsSync(f.source));
  f.remove(f.source); assert.equal(existsSync(f.source), false);
  assert.ok(git(f.root, ["rev-parse", `quick/${f.id}`]));
});
test("cleanup is repeatable and never removes the invoking or main worktree", t => {
  const f = fixture(t), plan = cleanupResource(f.root, { path: f.candidate });
  const options = { path: f.candidate, apply: true, expectedHead: plan.head, expectedMain: plan.target_commit };
  cleanupResource(f.root, options); assert.equal(cleanupResource(f.root, options).already_removed, true);
  assert.equal(cleanupResource(f.root, { path: f.root }).eligible, false);
  assert.ok(cleanupResource(f.source, { path: f.source }).reasons.includes("invoking_worktree"));
});
test("untracked symlinks and ignored files block cleanup without deleting their targets", t => {
  const f = fixture(t), external = join(f.dir, "dependencies"); mkdirSync(external); f.write(external, "keep.txt", "Keep me");
  symlinkSync(external, join(f.source, "node_modules"));
  assert.ok(cleanupResource(f.root, { path: f.source }).reasons.includes("uncommitted_or_untracked_files"));
  assert.throws(() => f.remove(f.source), /retained/); assert.ok(existsSync(join(external, "keep.txt")));
  rmSync(join(f.source, "node_modules")); f.write(f.source, "cache/state.txt", "Local UAT data");
  assert.ok(cleanupResource(f.root, { path: f.source }).reasons.includes("ignored_local_files"));
  assert.throws(() => f.remove(f.source), /retained/);
});
test("retention needs ownership and a release condition and survives repeated inspection", t => {
  const f = fixture(t);
  assert.throws(() => retainResource(f.root, { path: f.source, reason: "UAT" }), /Retention requires/);
  retainResource(f.root, { path: f.source, reason: "User is testing this runtime", until: "UAT ends and its server stops", owner: "delivery-jordan" });
  assert.ok(cleanupResource(f.root, { path: f.source }).reasons.includes("explicitly_retained"));
  assert.throws(() => f.remove(f.source), /explicitly_retained/);
  retainResource(f.root, { path: f.source, release: true }); assert.equal(cleanupResource(f.root, { path: f.source }).eligible, true);
});
test("reviewed main/source versions and Git locks are rechecked at deletion", t => {
  const f = fixture(t), plan = cleanupResource(f.root, { path: f.candidate });
  f.write(f.root, "other.txt", "Other delivered work"); f.commit(f.root);
  assert.throws(() => cleanupResource(f.root, { path: f.candidate, apply: true, expectedHead: plan.head, expectedMain: plan.target_commit }), /inspect again/);
  git(f.root, ["worktree", "lock", f.candidate]); assert.ok(cleanupResource(f.root, { path: f.candidate }).reasons.includes("git_worktree_locked"));
  f.write(f.source, "new.txt", "Not delivered"); f.commit(f.source);
  assert.ok(cleanupResource(f.root, { path: f.source }).reasons.includes("source_changed_or_receipt_from_other_repository"));
});
test("starting from a task checkout retains the repository namespace and pending resource", t => {
  const f = fixture(t);
  const next = delivery.start(f.source, { id: "Q002-pending", approval: "Next fixture" });
  assert.equal(next.worktree, join(realpathSync(f.dir), ".agt-worktrees/project/quick/Q002-pending"));
  const row = resourceInventory(f.root, { id: "Q002-pending" }).worktrees[0];
  assert.equal(row.path, next.worktree); assert.ok(row.reasons.includes("no_closed_delivery_receipt")); assert.equal(row.eligible, false);
});
test("interruption after Git removal recovers without repeating the side effect", t => {
  const f = fixture(t), plan = cleanupResource(f.root, { path: f.candidate });
  const name = createHash("sha256").update(realpathSync(f.candidate)).digest("hex");
  f.write(f.root, `.git/agt-delivery/resources/${name}.json`, { schema_version: 1, id: f.id, kind: "candidate", path: f.candidate, disposition: "removal_pending", removed_head: plan.head, delivered_on: plan.target_commit });
  git(f.root, ["worktree", "remove", f.candidate]);
  assert.equal(cleanupResource(f.root, { path: f.candidate, apply: true, expectedHead: plan.head, expectedMain: plan.target_commit }).already_removed, true);
});
