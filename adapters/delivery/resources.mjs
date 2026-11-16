import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { assert, git, inside, readJson, worktrees } from "../workstreams/context.mjs";

const nonempty = value => typeof value === "string" && value.trim().length > 0;
const local = root => resolve(root, git(root, ["rev-parse", "--git-common-dir"]), "agt-delivery");
// Normalize ancestor aliases (e.g. macOS /var), while preserving a final symlink
// as a distinct path that the cleanup checks must reject.
function canonical(path) {
  const absolute = resolve(path), parent = dirname(absolute);
  if (absolute === parent) return absolute;
  const entry = lstatSync(absolute, { throwIfNoEntry: false });
  if (entry && !entry.isSymbolicLink()) return realpathSync(absolute);
  return join(canonical(parent), basename(absolute));
}
const resourceFile = (root, path) => join(local(root), "resources", createHash("sha256").update(canonical(path)).digest("hex") + ".json");
function write(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", { flag: "wx" }); renameSync(temp, path);
}
function records(dir) { return existsSync(dir) ? readdirSync(dir).filter(n => n.endsWith(".json")).map(n => readJson(join(dir, n))) : []; }
export function registerResource(root, value) {
  assert(["source", "candidate"].includes(value.kind) && nonempty(value.id), "Invalid delivery resource");
  const path = canonical(value.path), file = resourceFile(root, path), previous = existsSync(file) ? readJson(file) : {};
  assert(!previous.id || previous.id === value.id, "Worktree path belongs to another task");
  const record = { schema_version: 1, ...previous, ...value, path, owner: value.owner ?? previous.owner ?? "delivery", trigger: "after_delivery", disposition: previous.disposition ?? "pending" };
  write(file, record); return record;
}
function fromGit(root, ref, path) {
  const raw = git(root, ["show", `${ref}:${path}`], true);
  return raw ? JSON.parse(raw) : null;
}
function pendingRuns(path, id) {
  const dir = inside(path, ".planning/agt/model-runs");
  return records(dir).filter(run => run.context?.id === id && !run.attempts?.at(-1)?.outcome).map(run => run.task_id);
}
export function resourceInventory(project, { id } = {}) {
  const root = git(project, ["rev-parse", "--show-toplevel"]), common = resolve(root, git(root, ["rev-parse", "--git-common-dir"]));
  const p = existsSync(inside(root, ".agt/delivery.json")) ? readJson(inside(root, ".agt/delivery.json")) : {};
  const target = p.main_branch ?? "main", targetCommit = git(root, ["rev-parse", `refs/heads/${target}`]);
  const registered = new Map(records(join(local(root), "resources")).map(r => [canonical(r.path), r]));
  const jobs = records(join(local(root), "squash"));
  const sessions = existsSync(join(common, "agt-workstreams/sessions")) ? readdirSync(join(common, "agt-workstreams/sessions")) : [];
  const all = worktrees(root);
  const items = all.map(w => {
    const job = jobs.find(j => canonical(j.worktree) === w.path), registration = registered.get(w.path);
    const branchId = /^(?:milestone|quick)\/(.+)$/.exec(w.branch ?? "")?.[1];
    const unit = registration?.id ?? job?.id ?? branchId ?? null;
    if (id && id !== unit) return null;
    const kind = registration?.kind ?? (job ? "candidate" : branchId ? "source" : "unmanaged");
    const reasons = [], receiptPath = unit ? `.agt/deliveries/${unit}/integration.json` : null;
    let receipt = null, summary = null;
    if (unit) {
      assert(/^(?:M[0-9]{3,}|Q[0-9]{3,}-[a-z][a-z0-9-]*)$/.test(unit), "Invalid parent resource ID");
      receipt = fromGit(root, target, receiptPath);
      summary = fromGit(root, target, `.agt/deliveries/${unit}/summary.json`);
    }
    if (kind === "unmanaged") reasons.push("unmanaged_worktree");
    if (w.branch === target) reasons.push("main_worktree");
    if (!receipt || receipt.id !== unit || receipt.method !== "squash" || !summary?.closed || summary.id !== unit) reasons.push("no_closed_delivery_receipt");
    else if (kind === "source") {
      if (w.branch !== receipt.source_branch || w.head !== receipt.source_commit) reasons.push("source_changed_or_receipt_from_other_repository");
      if (git(root, ["cat-file", "-e", `${receipt.source_commit}^{commit}`], true) === null) reasons.push("receipt_source_object_missing");
    } else if (kind === "candidate") {
      const own = fromGit(root, w.head, receiptPath);
      if (w.branch || (registration?.head && w.head !== registration.head) || !own || own.source_commit !== receipt.source_commit || git(root, ["merge-base", "--is-ancestor", w.head, target], true) === null) reasons.push("candidate_not_proven_delivered");
    }
    if (!existsSync(w.path)) return { path: w.path, id: unit, kind, reasons: [...reasons, "missing_worktree_path"], eligible: false };
    if (registration?.disposition === "removed") reasons.push("previously_removed_path_reused");
    if (lstatSync(w.path).isSymbolicLink()) reasons.push("symlink_worktree_path");
    if (realpathSync(w.path) === realpathSync(root)) reasons.push("invoking_worktree");
    const gd = resolve(w.path, git(w.path, ["rev-parse", "--git-dir"]));
    if (existsSync(join(gd, "locked"))) reasons.push("git_worktree_locked");
    if (unit && sessions.some(name => name.startsWith(`${unit}-`) && name.endsWith(".json"))) reasons.push("writer_session_present");
    const status = git(w.path, ["status", "--porcelain", "--untracked-files=all"]);
    const ignored = git(w.path, ["ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z"]).split("\0").filter(Boolean);
    if (status) reasons.push("uncommitted_or_untracked_files");
    if (ignored.length) reasons.push("ignored_local_files");
    const owed = unit ? pendingRuns(w.path, unit) : [];
    if (owed.length) reasons.push("unclosed_agent_attempts");
    if (registration?.disposition === "retained") reasons.push("explicitly_retained");
    return { path: w.path, id: unit, kind, purpose: registration?.purpose ?? unit ?? w.branch ?? "Unmanaged detached worktree",
      branch: w.branch ?? null, head: w.head, target, target_commit: targetCommit, receipt: receiptPath,
      disposition: registration?.disposition ?? "unreviewed", retention: registration?.retention ?? null,
      eligible: reasons.length === 0, reasons, dirty_entries: status ? status.split("\n").length : 0,
      ignored_entries: ignored.length, ignored_sample: ignored.slice(0, 5), role_obligations: owed };
  }).filter(Boolean);
  return { repository: common, target, target_commit: targetCommit, mode: "read-only", worktrees: items,
    note: "One Git common directory only. Independent clones require a separate inventory. Eligibility checks Git/AGT records, not arbitrary external processes." };
}
function locked(project, action) {
  const root = git(project, ["rev-parse", "--show-toplevel"]), path = join(local(root), "squash-write.lock");
  mkdirSync(dirname(path), { recursive: true });
  const fd = openSync(path, "wx");
  try { writeFileSync(fd, JSON.stringify({ pid: process.pid, operation: "resource-lifecycle" })); return action(root); }
  finally { closeSync(fd); unlinkSync(path); }
}
export function retainResource(project, { path, reason, until, owner, release = false }) {
  return locked(project, root => {
    assert(path, "Exact worktree path is required");
    const item = resourceInventory(root).worktrees.find(item => item.path === canonical(path));
    assert(item && ["candidate", "source"].includes(item.kind), "Only identified delivery resources can be retained");
    if (!release) assert([reason, until, owner].every(nonempty), "Retention requires reason, owner and a concrete release condition");
    const file = resourceFile(root, item.path), old = existsSync(file) ? readJson(file) : {};
    const value = { schema_version: 1, ...old, id: item.id, kind: item.kind, path: item.path,
      disposition: release ? "pending" : "retained", retention: release ? null : { reason, until, owner } };
    write(file, value); return value;
  });
}
export function cleanupResource(project, { path, apply = false, expectedHead, expectedMain }) {
  assert(path, "Exact worktree path is required");
  path = canonical(path);
  const preview = root => {
    const inventory = resourceInventory(root), item = inventory.worktrees.find(item => item.path === resolve(path));
    assert(item, "Worktree is not registered in this repository"); return item;
  };
  if (!apply) return preview(project);
  return locked(project, root => {
    const file = resourceFile(root, path), prior = existsSync(file) ? readJson(file) : null;
    if (["removed", "removal_pending"].includes(prior?.disposition) && !lstatSync(path, { throwIfNoEntry: false })) {
      assert(prior.removed_head === expectedHead && prior.delivered_on === expectedMain, "Cleanup receipt differs from the reviewed request");
      assert(!worktrees(root).some(w => w.path === path), "Git still registers the missing path; inspect interrupted removal before retrying");
      write(file, { ...prior, disposition: "removed" });
      return { removed: path, id: prior.id, already_removed: true };
    }
    const item = preview(root);
    assert(item.eligible, `Worktree retained: ${item.reasons.join(", ")}`);
    assert(expectedHead === item.head && expectedMain === item.target_commit, "Reviewed source/main changed or expected commits missing; inspect again");
    // Persist the intent first so a crash after the Git side effect is recoverable.
    const receipt = { ...prior, schema_version: 1, id: item.id, kind: item.kind, path: item.path,
      disposition: "removal_pending", removed_head: item.head, delivered_on: item.target_commit };
    write(file, receipt);
    // Git provides a final dirty/locked check; never use --force or remove branches.
    git(root, ["worktree", "remove", item.path]);
    write(file, { ...receipt, disposition: "removed" });
    return { removed: item.path, id: item.id, retained_branch: item.branch, target_commit: item.target_commit };
  });
}
