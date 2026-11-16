#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import * as procedure from "./procedure.mjs";
import { projectEntry } from "./project-entry.mjs";

const help = `agt-workflow <command> --project PATH
  context                  Read the effective scope, decisions, approvals and role obligations
  check [--complete]       Check dispatch or stage completion; exit 2 if blocked/not adopted
  adopt --input FILE       Opt in using existing authorization; never changes stage or Profile
  authorize --input FILE   Bind existing user authorization to exact task/workstream/stages
  approve --input FILE     Bind stage acceptance to current artifacts and real role receipts
  classify --input FILE    Scope existing pending items to dispatch/completion with source evidence
  entry [--framework PATH] Preview the managed project AGENTS.md block using its existing lock
        --apply --expected-plan HASH   Apply the reviewed entry without migrating workflow state
Input formats and guarantee boundaries: core/procedure.md.
No command launches agents, changes stage, requests new user approval or deletes files.`;
try {
  const { values: v, positionals } = parseArgs({ allowPositionals: true, options: {
    project: { type: "string" }, input: { type: "string" }, complete: { type: "boolean" }, help: { type: "boolean" },
    framework: { type: "string" }, apply: { type: "boolean" }, "expected-plan": { type: "string" },
  } });
  if (v.help || !positionals.length) console.log(help);
  else {
    if (positionals.length !== 1 || !v.project) throw Error("One command and --project are required");
    const command = positionals[0];
    if (!["context", "check", "adopt", "authorize", "approve", "classify", "entry"].includes(command)) throw Error("Unknown command");
    if (v.complete && command !== "check") throw Error("--complete only applies to check");
    if (command !== "entry" && (v.framework || v.apply || v["expected-plan"])) throw Error("Entry options only apply to entry");
    const input = () => { if (!v.input) throw Error("--input is required"); return JSON.parse(readFileSync(v.input, "utf8")); };
    const result = command === "entry" ? projectEntry(v.project, { framework: v.framework, apply: v.apply, expectedPlan: v["expected-plan"] })
      : ["context", "check"].includes(command) ? procedure.effectiveContext(v.project, { complete: !!v.complete }) : procedure[command](v.project, input());
    console.log(JSON.stringify(result, null, 2));
    if (command === "check" && result.ready !== true) process.exitCode = 2;
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }
