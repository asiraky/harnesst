import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import postgres from "postgres";
import { readFile } from "node:fs/promises";

const MIGRATIONS = [
  "0001_ledger.sql",
  "0003_workflow.sql",
  "0004_mayi_approvals.sql",
  "0005_hosted_authorization.sql",
  "0006_oauth_recovery.sql",
  "0007_scoped_oauth_writes.sql",
  "0008_review_content.sql",
  "0009_tickets.sql",
  "0010_leases.sql",
  "0011_harnesst_approvals.sql",
  "0012_awaiting_human.sql",
  "0013_lease_idle_cap.sql",
  "0014_github_progress.sql",
  "0015_lease_view.sql",
  "0016_compact_item_view.sql",
  "0017_request_changes.sql",
];
const url =
  process.env.LEDGER_DATABASE_URL ||
  "postgres://postgres:ledger-local-only@127.0.0.1:55432/ledger";
const approvalsKey = "harnesst-approvals-key";
let admin, db, project;
const actors = {};
const names = [];

async function freshDatabase(prefix) {
  const name = prefix + Date.now() + Math.floor(Math.random() * 1000);
  names.push(name);
  await admin.unsafe(`create database ${name}`);
  const target = new URL(url);
  target.pathname = "/" + name;
  const conn = postgres(target.toString(), { max: 10, onnotice: () => {} });
  await conn.unsafe(
    await readFile(new URL("../local/roles.sql", import.meta.url), "utf8"),
  );
  await conn`alter default privileges in schema public grant execute on functions to anon,authenticated`;
  return conn;
}
async function migrate(conn, files) {
  const reserved = await conn.reserve();
  try {
    for (const file of files)
      await reserved.unsafe(
        await readFile(new URL("../" + file, import.meta.url), "utf8"),
      );
  } finally {
    reserved.release();
  }
}
async function mintTeam(conn) {
  const team = {};
  for (const [role, kind] of [
    ["intake", "agent"],
    ["implementer", "agent"],
    ["github", "system"],
    ["engineer", "human"],
    ["requester", "human"],
  ]) {
    const [r] =
      await conn`select public.ledger_mint_actor(${role},${kind},${role}) as result`;
    team[role] = r.result;
  }
  const workflow = JSON.parse(
    await readFile(new URL("../workflow.json", import.meta.url), "utf8"),
  );
  await conn`insert into ledger.workflow_templates values('default',${conn.json(workflow)}) on conflict(name) do update set definition=excluded.definition`;
  return team;
}
const asAnon = (conn, fn) =>
  conn.begin(async (tx) => {
    await tx`set local role anon`;
    return fn(tx);
  });
const agentOn = (conn, team) => async (role, op, args = {}) => {
  const [row] = await asAnon(
    conn,
    (tx) =>
      tx`select ${tx("public.ledger_" + op)}(${team[role].actor_key},${tx.json({ session_id: "test-" + role, ...args })}) as result`,
  );
  return row.result;
};
const approvalsOn = (conn) => async (op, args = {}, key = approvalsKey) => {
  const [row] = await asAnon(
    conn,
    (tx) =>
      tx`select public.ledger_approvals(${key},${op},${tx.json(args)}) as result`,
  );
  return row.result;
};
let agent, approvals;
const step = (role, op, item, args = {}) =>
  agent(role, op, { item_id: item.id, expected_version: item.version, ...args });

// Carries a new feature through its single ticket, QA and review to the merge-approval gate.
async function gatedOn(run, proj, head = "a".repeat(40)) {
  const go = (role, op, item, args = {}) =>
    run(role, op, { item_id: item.id, expected_version: item.version, ...args });
  let item = await run("intake", "create_item", {
    project_id: proj.id,
    kind: "feature",
    title: "Approval test",
    spec: { problem: "Test" },
  });
  item = await go("intake", "transition", item, { to_stage: "breakdown" });
  let ticket = await run("intake", "create_item", {
    project_id: proj.id,
    kind: "ticket",
    title: "Only slice",
    spec: { body: "Slice" },
    parent_id: item.id,
  });
  item = await go(
    "intake",
    "transition",
    await run("intake", "get_item", { item_id: item.id }),
    { to_stage: "build" },
  );
  ticket = await go("github", "set_head", ticket, {
    head_sha: "c".repeat(40),
    observed_at: new Date().toISOString(),
  });
  await go("github", "transition", ticket, {
    to_stage: "merged",
    binding: ticket.head_sha,
  });
  item = await run("intake", "get_item", { item_id: item.id });
  item = await go("implementer", "set_head", item, {
    head_sha: head,
    observed_at: new Date().toISOString(),
  });
  item = await go("implementer", "attach", item, {
    type: "pr",
    value: "https://example.test/pr/" + item.id,
  });
  item = await go("implementer", "attach", item, {
    type: "preview_url",
    value: "https://example.test/preview/" + head,
    binding: head,
  });
  item = await go("implementer", "transition", item, { to_stage: "qa" });
  item = await go("implementer", "evidence", item, {
    type: "qa_passed",
    binding: head,
    payload: {},
  });
  item = await go("implementer", "transition", item, { to_stage: "review" });
  item = await go("implementer", "evidence", item, {
    type: "review_approved",
    binding: head,
    payload: {},
  });
  return go("implementer", "transition", item, { to_stage: "merge-approval" });
}
async function gate() {
  const item = await gatedOn(agent, project);
  const open = await approvals("list");
  const request = open.find((r) => r.item_id === item.id);
  return { item, request };
}
const pendingWakes = async (item, role) =>
  (
    await db`select count(*)::int as n from ledger.outbox where item_id=${item.id} and actor_id=${actors[role].actor_id} and status='pending'`
  )[0].n;
const requestChanges = (item, args = {}, role = "intake") =>
  step(role, "request_changes", item, {
    requested_by: "Emir",
    feedback: "1. Add Other to every choice. 2. Save photos immediately.",
    ...args,
  });

before(async () => {
  admin = postgres(url, { max: 1, onnotice: () => {} });
  db = await freshDatabase("ledger_request_changes_");
  await migrate(db, MIGRATIONS);
  Object.assign(actors, await mintTeam(db));
  await db`insert into ledger.approval_access(key_hash) values(ledger.hash(${approvalsKey}))`;
  agent = agentOn(db, actors);
  approvals = approvalsOn(db);
  project = await agent("intake", "create_project", {
    slug: "test",
    name: "Test",
    repo: "test/test",
  });
});
after(async () => {
  if (db) await db.end();
  if (admin) {
    for (const name of names)
      await admin.unsafe(`drop database if exists ${name}`);
    await admin.end();
  }
});

test("the proxy sends gated work back to build and the approval reads rejected by the requester", async () => {
  const { item, request } = await gate();
  await approvals("publish", { id: request.id, review_url: "https://h.example.test/approvals/x" });
  const seen = await agent("intake", "get_item", { item_id: item.id });
  assert.equal(seen.allowed_actions.request_changes, true);
  const moved = await requestChanges(seen);
  assert.equal(moved.stage, "build");
  assert.equal(await pendingWakes(item, "implementer"), 1);
  const [closed] = (await approvals("list", { ids: [request.id] })).filter((r) => r.id === request.id);
  assert.equal(closed.status, "denied");
  assert.equal(closed.decision.approver_name, "Emir (via intake)");
  assert.equal(closed.decision.feedback, "1. Add Other to every choice. 2. Save photos immediately.");
  const gates = await db`select via,decision,feedback from ledger.gates where item_id=${item.id}`;
  assert.deepEqual(
    gates.map((g) => ({ ...g })),
    [{ via: "proxy", decision: "reject", feedback: "1. Add Other to every choice. 2. Save photos immediately." }],
  );
  const [rework] = await db`select payload from ledger.events where item_id=${item.id} and kind='rework' order by seq desc limit 1`;
  assert.equal(rework.payload.requested_by, "Emir");
  assert.equal(rework.payload.feedback, "1. Add Other to every choice. 2. Save photos immediately.");
  const late = await approvals("resolve", { id: request.id, decision: "approve", approver_id: "u" });
  assert.equal(late.outcome, "already_decided");
  assert.equal((await agent("intake", "get_item", { item_id: item.id })).stage, "build");
});

test("on a blocked gate one call answers the block and sends the work to build without reopening the approval", async () => {
  const { item } = await gate();
  const blocked = await step("intake", "block", item, { role: "engineer", question: "Rework or ship?" });
  assert.equal(blocked.allowed_actions.request_changes, true);
  const before = (await db`select count(*)::int as n from ledger.approval_requests where item_id=${item.id}`)[0].n;
  const moved = await requestChanges(blocked);
  assert.equal(moved.stage, "build");
  assert.equal(moved.blocked_on, null);
  assert.equal(await pendingWakes(item, "implementer"), 1);
  const requests = await db`select status from ledger.approval_requests where item_id=${item.id}`;
  assert.equal(requests.length, before);
  assert.equal(requests.some((r) => ["pending", "submitted"].includes(r.status)), false);
  const [resolved] = await db`select payload from ledger.events where item_id=${item.id} and kind='resolved' order by seq desc limit 1`;
  assert.equal(resolved.payload.via, "request_changes");
  assert.equal(resolved.payload.requested_by, "Emir");
});

test("only the human proxy can request changes", async () => {
  const { item } = await gate();
  for (const role of ["implementer", "github"]) {
    const seen = await agent(role, "get_item", { item_id: item.id });
    assert.equal(seen.allowed_actions.request_changes, false);
    await assert.rejects(requestChanges(seen, {}, role), /forbidden/);
  }
  assert.equal((await agent("intake", "get_item", { item_id: item.id })).stage, "merge-approval");
});

test("request changes needs a gate, the requester's words and name, and the current version", async () => {
  const { item } = await gate();
  await assert.rejects(requestChanges(item, { feedback: "  " }), /feedback required/);
  await assert.rejects(requestChanges(item, { requested_by: "" }), /requested_by required/);
  await assert.rejects(requestChanges({ ...item, version: item.version - 1 }), /stale/);
  const moved = await requestChanges(item);
  assert.equal(moved.allowed_actions.request_changes, false);
  await assert.rejects(requestChanges(moved), /waiting at a human approval/);
  const fresh = await agent("intake", "create_item", {
    project_id: project.id,
    kind: "feature",
    title: "Not gated",
    spec: { problem: "Test" },
  });
  assert.equal(fresh.allowed_actions.request_changes, false);
  await assert.rejects(requestChanges(fresh), /waiting at a human approval/);
});

test("request changes never approves, whatever it is sent", async () => {
  const { item, request } = await gate();
  const moved = await requestChanges(item, { decision: "approve", to_stage: "ready-to-merge" });
  assert.equal(moved.stage, "build");
  const [g] = await db`select decision from ledger.gates where item_id=${item.id}`;
  assert.equal(g.decision, "reject");
  const [closed] = (await approvals("list", { ids: [request.id] })).filter((r) => r.id === request.id);
  assert.equal(closed.status, "denied");
});

test("a gate that rejects to the proxy's own stage still wakes the proxy", async () => {
  const proj = await agent("intake", "create_project", { slug: "back", name: "Back", repo: "test/back" });
  const [wf] = await db`select version,definition from ledger.workflows where project_id=${proj.id}`;
  const gated = wf.definition.kinds.feature.stages.find((s) => s.id === "merge-approval");
  gated.on_reject = "triage";
  await db`update ledger.workflows set definition=${db.json(wf.definition)} where project_id=${proj.id} and version=${wf.version}`;
  const item = await gatedOn(agent, proj);
  const moved = await requestChanges(item);
  assert.equal(moved.stage, "triage");
  assert.equal(await pendingWakes(item, "intake"), 1);
});
