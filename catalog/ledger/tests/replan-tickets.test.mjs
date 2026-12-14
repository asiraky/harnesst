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
  "0018_replan_tickets.sql",
];
const url =
  process.env.LEDGER_DATABASE_URL ||
  "postgres://postgres:ledger-local-only@127.0.0.1:55432/ledger";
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
let agent;
const step = (role, op, item, args = {}) =>
  agent(role, op, { item_id: item.id, expected_version: item.version, ...args });
const get = (item, role = "intake") =>
  agent(role, "get_item", { item_id: item.id });
const replan = (item, args = {}, role = "intake") =>
  step(role, "replan_tickets", item, {
    note: "Prototype stalled; let the export work go ahead",
    ...args,
  });
const eventsOf = async (item, kind) =>
  (
    await db`select actor_id,payload from ledger.events where item_id=${item.id} and kind=${kind} order by seq`
  ).map((e) => ({ ...e }));
const ticketsOf = (item) =>
  db`select id,title,stage,version,spec_version,blocked_by from ledger.work_items where parent_id=${item.id} and kind='ticket' order by created_at,id`;
const outboxFor = async (ids) =>
  (
    await db`select count(*)::int as n from ledger.outbox where item_id = any(${ids}::uuid[])`
  )[0].n;
const pendingWakes = async (item, role) =>
  (
    await db`select count(*)::int as n from ledger.outbox where item_id=${item.id} and actor_id=${actors[role].actor_id} and status='pending'`
  )[0].n;

// A feature in build with tickets chained prototype <- export <- launch checklist.
async function building(titles = ["Storage prototype", "Export", "Launch checklist"]) {
  let item = await agent("intake", "create_item", {
    project_id: project.id,
    kind: "feature",
    title: "Replan test",
    spec: { problem: "Test" },
  });
  item = await step("intake", "transition", item, { to_stage: "breakdown" });
  const tickets = [];
  for (const title of titles)
    tickets.push(
      await agent("intake", "create_item", {
        project_id: project.id,
        kind: "ticket",
        title,
        spec: { body: title + " work" },
        parent_id: item.id,
        blocked_by: tickets.map((t) => t.id),
      }),
    );
  item = await step("intake", "transition", await get(item), { to_stage: "build" });
  return { item, tickets: await Promise.all(tickets.map((t) => get(t))) };
}
async function merge(ticket) {
  ticket = await step("github", "set_head", ticket, {
    head_sha: "c".repeat(40),
    observed_at: new Date().toISOString(),
  });
  return step("github", "transition", ticket, {
    to_stage: "merged",
    binding: ticket.head_sha,
  });
}

before(async () => {
  admin = postgres(url, { max: 1, onnotice: () => {} });
  db = await freshDatabase("ledger_replan_tickets_");
  await migrate(db, MIGRATIONS);
  Object.assign(actors, await mintTeam(db));
  agent = agentOn(db, actors);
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

test("while the implementer is blocked, intake moves work into a new ticket, rewires the others, and resolving the block wakes the implementer", async () => {
  const {
    item,
    tickets: [proto, exporter, launch],
  } = await building();
  const blocked = await step("implementer", "block", item, {
    role: "engineer",
    question: "The storage prototype stalled. Can the export work go ahead?",
  });
  assert.equal((await get(blocked)).allowed_actions.replan_tickets, true);
  const outboxBefore = await outboxFor([item.id, proto.id, exporter.id, launch.id]);

  const res = await replan(blocked, {
    create: [
      { key: "csv", title: "CSV export", spec: { body: "CSV without storage" } },
      { key: "docs", title: "Export docs", spec: { body: "Docs" }, blocked_by: [exporter.id, "csv"] },
    ],
    update: [
      { ticket_id: proto.id, expected_version: proto.version, spec: { body: "Prototype only" } },
      { ticket_id: exporter.id, expected_version: exporter.version, blocked_by: ["csv"] },
      {
        ticket_id: launch.id,
        expected_version: launch.version,
        title: "Launch checklist (CSV first)",
        blocked_by: [proto.id, exporter.id, "csv"],
      },
    ],
  });
  const csvId = res.created.find((c) => c.key === "csv").ticket_id;
  // The result lists only the tickets this call touched.
  assert.deepEqual(
    res.tickets.map((t) => t.id).sort(),
    [...res.created.map((c) => c.ticket_id), proto.id, exporter.id, launch.id].sort(),
  );
  const docsId = res.created.find((c) => c.key === "docs").ticket_id;

  // The issue: version moves, nothing else about it changes, still blocked.
  assert.equal(res.version, blocked.version + 1);
  assert.equal(res.stage, "build");
  assert.notEqual(res.blocked_on, null);
  assert.deepEqual(res.spec, blocked.spec);
  assert.equal(res.spec_version, blocked.spec_version);
  assert.equal(res.title, blocked.title);

  const byId = Object.fromEntries((await ticketsOf(item)).map((t) => [t.id, t]));
  assert.equal(Object.keys(byId).length, 5);
  for (const t of Object.values(byId)) assert.equal(t.stage, "open");
  assert.deepEqual(byId[csvId].blocked_by, []);
  assert.deepEqual(byId[docsId].blocked_by, [exporter.id, csvId]);
  // Spec edit: spec_version bumps, deps untouched.
  assert.equal(byId[proto.id].spec_version, proto.spec_version + 1);
  assert.equal(byId[proto.id].version, proto.version + 1);
  // Deps-only edit: the proto edge is gone, spec_version unchanged.
  assert.deepEqual(byId[exporter.id].blocked_by, [csvId]);
  assert.equal(byId[exporter.id].spec_version, exporter.spec_version);
  assert.equal(byId[exporter.id].version, exporter.version + 1);
  // Title edit is not a spec change.
  assert.equal(byId[launch.id].title, "Launch checklist (CSV first)");
  assert.equal(byId[launch.id].spec_version, launch.spec_version);
  assert.deepEqual(byId[launch.id].blocked_by, [proto.id, exporter.id, csvId]);

  // Events: one per change, all by intake.
  const intakeId = actors.intake.actor_id;
  const [created] = await eventsOf({ id: csvId }, "created");
  assert.equal(created.actor_id, intakeId);
  assert.equal(created.payload.via, "replan_tickets");
  assert.equal((await eventsOf(proto, "spec_updated")).length, 1);
  assert.equal((await eventsOf(proto, "dependencies_updated")).length, 0);
  assert.equal((await eventsOf(exporter, "spec_updated")).length, 0);
  const [deps] = await eventsOf(exporter, "dependencies_updated");
  assert.equal(deps.actor_id, intakeId);
  assert.deepEqual(deps.payload.previous, [proto.id]);
  assert.deepEqual(deps.payload.blocked_by, [csvId]);
  // Title and blocked_by both changed: still one event, carrying both.
  assert.equal((await eventsOf(launch, "dependencies_updated")).length, 0);
  const launchEvents = await eventsOf(launch, "spec_updated");
  assert.equal(launchEvents.length, 1);
  assert.equal(launchEvents[0].actor_id, intakeId);
  assert.equal(launchEvents[0].payload.title, "Launch checklist (CSV first)");
  assert.deepEqual(launchEvents[0].payload.previous, [proto.id, exporter.id]);
  assert.deepEqual(launchEvents[0].payload.blocked_by, [proto.id, exporter.id, csvId]);
  const [replanned] = await eventsOf(item, "tickets_replanned");
  assert.equal(replanned.actor_id, intakeId);
  assert.equal(replanned.payload.note, "Prototype stalled; let the export work go ahead");
  assert.equal(replanned.payload.created.length, 2);
  assert.deepEqual([...replanned.payload.updated].sort(), [proto.id, exporter.id, launch.id].sort());

  // Nobody is woken by the replan; resolving the block wakes the implementer.
  assert.equal(await outboxFor([item.id, proto.id, exporter.id, launch.id, csvId, docsId]), outboxBefore);
  assert.equal(await pendingWakes(item, "implementer"), 0);
  await step("intake", "resolve_block", res, { answer: "Replanned: CSV export goes first." });
  assert.equal(await pendingWakes(item, "implementer"), 1);
});

test("replan_tickets refuses a dependency cycle, including a ticket waiting on itself", async () => {
  const {
    item,
    tickets: [proto, , launch],
  } = await building();
  const edit = (blocked_by) => ({
    update: [{ ticket_id: proto.id, expected_version: proto.version, blocked_by }],
  });
  await assert.rejects(replan(item, edit([launch.id])), /cycle/);
  await assert.rejects(replan(item, edit([proto.id])), /cycle/);
  await assert.rejects(
    replan(item, {
      create: [{ key: "x", title: "X", spec: { body: "X" }, blocked_by: ["x"] }],
    }),
    /cycle/,
  );
  await assert.rejects(
    replan(item, {
      create: [{ key: "x", title: "X", spec: { body: "X" }, blocked_by: [launch.id] }],
      ...edit(["x"]),
    }),
    /cycle/,
  );
  assert.equal((await get(item)).version, item.version);
  assert.equal((await ticketsOf(item)).length, 3);
});

test("replan_tickets refuses tickets of another issue, as a dependency or as an edit", async () => {
  const {
    item,
    tickets: [proto],
  } = await building();
  const {
    tickets: [foreign],
  } = await building();
  await assert.rejects(
    replan(item, {
      update: [{ ticket_id: proto.id, expected_version: proto.version, blocked_by: [foreign.id] }],
    }),
    /under this issue/,
  );
  await assert.rejects(
    replan(item, {
      create: [{ key: "x", title: "X", spec: { body: "X" }, blocked_by: [foreign.id] }],
    }),
    /under this issue/,
  );
  await assert.rejects(
    replan(item, {
      update: [{ ticket_id: foreign.id, expected_version: foreign.version, title: "Hijacked" }],
    }),
    /not a ticket under this issue/,
  );
  assert.equal((await get(foreign)).title, foreign.title);
});

test("a merged ticket cannot be edited", async () => {
  const {
    item,
    tickets: [proto],
  } = await building();
  const merged = await merge(proto);
  await assert.rejects(
    replan(await get(item), {
      update: [{ ticket_id: proto.id, expected_version: merged.version, title: "Renamed" }],
    }),
    /closed/,
  );
  assert.equal((await get(proto)).title, proto.title);
});

test("replan_tickets refuses a stale issue or ticket version, so a retry cannot create tickets twice", async () => {
  const {
    item,
    tickets: [proto],
  } = await building();
  const create = { create: [{ key: "x", title: "X", spec: { body: "X" } }] };
  await replan(item, create);
  await assert.rejects(replan(item, create), /stale/);
  assert.equal((await ticketsOf(item)).length, 4);
  await assert.rejects(
    replan(await get(item), {
      update: [{ ticket_id: proto.id, expected_version: proto.version - 1, title: "Renamed" }],
    }),
    /stale ticket/,
  );
});

test("a call whose last entry fails changes nothing", async () => {
  const {
    item,
    tickets: [proto, exporter],
  } = await building();
  await assert.rejects(
    replan(item, {
      create: [{ key: "x", title: "X", spec: { body: "X" } }],
      update: [
        { ticket_id: proto.id, expected_version: proto.version, spec: { body: "Changed" } },
        { ticket_id: exporter.id, expected_version: exporter.version + 1, blocked_by: [] },
      ],
    }),
    /stale ticket/,
  );
  assert.equal((await get(item)).version, item.version);
  const tickets = await ticketsOf(item);
  assert.equal(tickets.length, 3);
  const after = tickets.find((t) => t.id === proto.id);
  assert.equal(after.version, proto.version);
  assert.equal(after.spec_version, proto.spec_version);
  assert.deepEqual((await get(exporter)).blocked_by, [proto.id]);
  assert.equal((await eventsOf(item, "tickets_replanned")).length, 0);
});

test("only intake replans, and only while the issue is in build", async () => {
  const {
    item,
    tickets: [proto],
  } = await building(["Only slice"]);
  const create = { create: [{ key: "x", title: "X", spec: { body: "X" } }] };
  for (const role of ["implementer", "github"]) {
    assert.equal((await get(item, role)).allowed_actions.replan_tickets, false);
    await assert.rejects(replan(item, create, role), /forbidden/);
  }
  assert.equal((await get(item)).allowed_actions.replan_tickets, true);

  const draft = await step(
    "intake",
    "transition",
    await agent("intake", "create_item", {
      project_id: project.id,
      kind: "feature",
      title: "Still in breakdown",
      spec: { problem: "Test" },
    }),
    { to_stage: "breakdown" },
  );
  assert.equal(draft.allowed_actions.replan_tickets, false);
  await assert.rejects(replan(draft, create), /needs a feature or bug in build/);

  await merge(proto);
  const head = "a".repeat(40);
  let qa = await step("implementer", "set_head", await get(item), {
    head_sha: head,
    observed_at: new Date().toISOString(),
  });
  qa = await step("implementer", "attach", qa, { type: "pr", value: "https://example.test/pr/" + item.id });
  qa = await step("implementer", "attach", qa, {
    type: "preview_url",
    value: "https://example.test/preview/" + head,
    binding: head,
  });
  qa = await step("implementer", "transition", qa, { to_stage: "qa" });
  assert.equal((await get(qa)).allowed_actions.replan_tickets, false);
  await assert.rejects(replan(await get(qa), create), /needs a feature or bug in build/);
});

test("replan_tickets needs a note and something to change, and never touches the issue's spec", async () => {
  const {
    item,
    tickets: [proto],
  } = await building(["Only slice"]);
  const create = { create: [{ key: "x", title: "X", spec: { body: "X" } }] };
  await assert.rejects(replan(item, { ...create, note: "  " }), /note required/);
  await assert.rejects(replan(item, { ...create, spec: { problem: "Rewritten" } }), /never changes the issue's own spec/);
  await assert.rejects(replan(item, {}), /nothing to replan/);
  await assert.rejects(
    replan(item, {
      update: [{ ticket_id: proto.id, expected_version: proto.version, title: proto.title }],
    }),
    /every update matches/,
  );
  const seen = await get(item);
  assert.equal(seen.version, item.version);
  assert.deepEqual(seen.spec, item.spec);
});

test("a spec change unbinds the ticket's PR head, so a merge of the PR opened for the old spec cannot close it", async () => {
  const {
    item,
    tickets: [proto, exporter],
  } = await building();
  const head = "d".repeat(40);
  const bound = await step("github", "set_head", proto, {
    head_sha: head,
    observed_at: new Date(Date.now() - 1000).toISOString(),
  });
  const titled = await step("github", "set_head", exporter, {
    head_sha: head,
    observed_at: new Date(Date.now() - 1000).toISOString(),
  });
  const beforeReplan = new Date().toISOString();
  const res = await replan(item, {
    update: [
      { ticket_id: proto.id, expected_version: bound.version, spec: { body: "Narrower" } },
      { ticket_id: exporter.id, expected_version: titled.version, title: "Export (renamed)" },
    ],
  });
  const after = await get(proto, "github");
  assert.equal(after.head_sha, null);
  const [unbound] = await eventsOf(proto, "spec_updated");
  assert.equal(unbound.payload.unbound_head, head);
  // The adapter read the ticket before the replan and retries with the binding it saw.
  await assert.rejects(
    step("github", "transition", after, { to_stage: "merged", binding: head }),
    /stale_binding/,
  );
  // A webhook observed before the replan cannot rebind the old head.
  await step("github", "set_head", after, {
    head_sha: head,
    observed_at: beforeReplan,
  });
  assert.equal((await get(proto, "github")).head_sha, null);
  // A push after the replan rebinds, and that PR can close the ticket.
  const rebound = await step("github", "set_head", await get(proto, "github"), {
    head_sha: "e".repeat(40),
    observed_at: new Date(Date.now() + 1000).toISOString(),
  });
  assert.equal(rebound.head_sha, "e".repeat(40));
  // A title-only edit keeps the head.
  assert.equal((await get(exporter, "github")).head_sha, head);
  assert.equal(res.version, item.version + 1);
});

test("the same ticket cannot be updated twice in one call, however its id is cased", async () => {
  const {
    item,
    tickets: [proto],
  } = await building();
  await assert.rejects(
    replan(item, {
      update: [
        { ticket_id: proto.id, expected_version: proto.version, title: "One" },
        { ticket_id: proto.id.toUpperCase(), expected_version: proto.version + 1, title: "Two" },
      ],
    }),
    /updated twice/,
  );
  assert.equal((await get(proto)).title, proto.title);
});

test("the cycle check stays fast on a dense acyclic graph", async () => {
  const { item } = await building(["Only slice"]);
  const create = Array.from({ length: 26 }, (_, n) => ({
    key: "t" + n,
    title: "T" + n,
    spec: { body: "T" + n },
    blocked_by: Array.from({ length: n }, (_, m) => "t" + m),
  }));
  const started = Date.now();
  const res = await replan(item, { create });
  const last = res.tickets.find((t) => t.id === res.created[25].ticket_id);
  await replan(res, { update: [{ ticket_id: last.id, expected_version: last.version, title: "Renamed" }] });
  assert.ok(Date.now() - started < 10_000, "replan took " + (Date.now() - started) + "ms");
});
