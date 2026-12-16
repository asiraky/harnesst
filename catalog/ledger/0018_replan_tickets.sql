-- Once an issue reached build nobody holding an agent key could change its tickets: tickets are
-- created only in breakdown, no op edits blocked_by, and intake's update_spec on a ticket resets it
-- (its one open stage belongs to github). When a ticket stalled and its siblings could have gone
-- ahead, the implementer had to block for a human so an operator could edit the tickets in SQL,
-- outside every ledger check.
--
-- replan_tickets lets intake (and the workflow's human proxy) replan an issue's tickets while the
-- issue is in build, blocked or not: create tickets under it and edit open tickets' title, spec and
-- blocked_by, each edit at the ticket's expected_version. One call is one transaction with a
-- required note. Every blocked_by names a ticket under the same issue (an existing one, or one the
-- call creates, by its key), the dependency graph stays acyclic, merged tickets cannot be edited and
-- the issue's own spec never changes here. Each ticket touched gets one event with the real actor
-- (created; spec_updated, which also carries blocked_by when that changed too; or
-- dependencies_updated), and the issue gets one tickets_replanned event; its version moves, so a
-- retried call is refused as stale instead of creating tickets twice. Edits never move a ticket's
-- stage. As with update_spec, a ticket's spec cannot change once it has code (a PR head): that PR
-- would still close it. Nobody is woken: a build owner who blocked for the change is woken when the
-- proxy resolves the block. Re-runnable.
begin;
create or replace function ledger.can_replan_tickets(i ledger.work_items,a ledger.actors) returns boolean language sql stable set search_path=pg_catalog,ledger as $$
 select a.kind='agent' and (a.role='intake' or a.role is not distinct from ledger.workflow(i)->>'human_proxy')
  and i.kind in ('feature','bug') and i.closed_at is null and i.stage='build' and coalesce(ledger.workflow(i)->'kinds' ? 'ticket',false)
$$;
create or replace function ledger.actions(i ledger.work_items,a ledger.actors) returns jsonb language plpgsql set search_path=pg_catalog,ledger as $$
declare s jsonb:=ledger.stage(i); edge jsonb; dest text; moves jsonb:='[]'; ev jsonb:='[]'; begin
 if i.blocked_on is null and s->>'owner'=a.role and not(i.stage='triage' and jsonb_array_length(coalesce(i.spec->'open_questions','[]'))>0) then
  for dest,edge in select key,value from jsonb_each(coalesce(s->'next','{}')) loop
   begin perform ledger.requirements(i,edge); moves:=moves||to_jsonb(dest); exception when raise_exception then null; end;
  end loop;
 end if;
 select coalesce(jsonb_agg(key),'[]') into ev from jsonb_each(coalesce(s->'evidence','{}')) where value->'by' ? a.role;
 return jsonb_build_object('transitions',moves,'evidence',case when i.blocked_on is null then ev else '[]'::jsonb end,'update_spec',ledger.can_edit_spec(i,a),'create_tickets',a.role='intake' and i.closed_at is null and i.stage='breakdown' and ledger.workflow(i)->'kinds' ? 'ticket','block',i.blocked_on is null and i.closed_at is null and coalesce(a.role=s->>'owner' or a.role=ledger.workflow(i)->>'human_proxy',false),'resolve_block',i.blocked_on is not null and (a.role=i.blocked_on->>'role' or a.role=ledger.workflow(i)->>'human_proxy'),'attach',i.closed_at is null and ledger.workflow(i)->'artifacts'->'by' ? a.role,'set_head',i.closed_at is null and i.stage not in ('merged','deployed') and ledger.workflow(i)->'artifacts'->'by' ? a.role,
  'request_changes',ledger.can_request_changes(i,a),'replan_tickets',ledger.can_replan_tickets(i,a));
end $$;
-- The caller holds the issue row lock, every sibling ticket's lock and the lease (ledger.call). i is
-- the issue, not a ticket.
create or replace function ledger.replan_tickets(i ledger.work_items,a ledger.actors,p jsonb) returns jsonb language plpgsql set search_path=pg_catalog,ledger as $$
declare
 note text:=btrim(coalesce(p->>'note','')); creates jsonb:=coalesce(p->'create','[]'); updates jsonb:=coalesce(p->'update','[]');
 uuid_re constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
 keys jsonb:='{}'; c jsonb; u jsonb; t work_items; deps uuid[]; tid uuid; e uuid;
 new_title text; new_spec jsonb; title_changed boolean; spec_changed boolean; deps_changed boolean; detail jsonb;
 created jsonb:='[]'; updated jsonb:='[]'; loop_at uuid;
begin
 if a.kind<>'agent' or not (a.role='intake' or a.role is not distinct from ledger.workflow(i)->>'human_proxy') then
  raise exception 'forbidden: replan_tickets is for %',concat_ws(' or the ',
   'intake',nullif(ledger.workflow(i)->>'human_proxy','intake')||' role');
 end if;
 if (p->>'expected_version')::int is distinct from i.version then raise exception 'stale (item version %, sent %)',i.version,p->>'expected_version'; end if;
 if not ledger.can_replan_tickets(i,a) then
  raise exception 'replan_tickets needs a feature or bug in build with tickets; this one is a % at %',i.kind,i.stage;
 end if;
 if p ? 'spec' or p ? 'title' then raise exception 'replan_tickets never changes the issue''s own spec or title; use update_spec on the issue'; end if;
 if note='' then raise exception 'note required: why the tickets are being replanned'; end if;
 if jsonb_typeof(creates)<>'array' or jsonb_typeof(updates)<>'array' then raise exception 'create and update must be arrays'; end if;
 if jsonb_array_length(creates)+jsonb_array_length(updates)=0 then raise exception 'nothing to replan: pass create or update entries'; end if;
 -- New tickets get their ids first, so any entry can name them in blocked_by by key.
 for c in select value from jsonb_array_elements(creates) loop
  if jsonb_typeof(c) is distinct from 'object' or coalesce(btrim(c->>'key'),'')='' then raise exception 'each new ticket needs a key (a name blocked_by entries in this call can use)'; end if;
  if keys ? (c->>'key') then raise exception 'duplicate key % in create',c->>'key'; end if;
  if (c->>'key') ~* uuid_re then raise exception 'key % looks like a ticket id; use a short name',c->>'key'; end if;
  if coalesce(btrim(c->>'title'),'')='' then raise exception 'new ticket % needs a title',c->>'key'; end if;
  if jsonb_typeof(c->'spec') is distinct from 'object' or not ledger.valid_spec(c->'spec') then raise exception 'new ticket % needs a spec object (the ticket''s Markdown in spec.body)',c->>'key'; end if;
  keys:=keys||jsonb_build_object(c->>'key',gen_random_uuid());
 end loop;
 for u in select value from jsonb_array_elements(updates) loop
  if jsonb_typeof(u) is distinct from 'object' or coalesce(u->>'ticket_id','') !~* uuid_re then raise exception 'each update needs a ticket_id'; end if;
  if (select count(*) from jsonb_array_elements(updates) x where x->>'ticket_id' ~* uuid_re and (x->>'ticket_id')::uuid=(u->>'ticket_id')::uuid)>1 then raise exception 'ticket % is updated twice; send one entry per ticket',u->>'ticket_id'; end if;
 end loop;
 for c in select value from jsonb_array_elements(creates) loop
  deps:=ledger.replan_deps(i,c,keys);
  tid:=(keys->>(c->>'key'))::uuid;
  insert into work_items(id,project_id,workflow_version,kind,title,spec,stage,created_by,parent_id,blocked_by)
  values(tid,i.project_id,i.workflow_version,'ticket',btrim(c->>'title'),c->'spec',ledger.workflow(i)->'kinds'->'ticket'->'stages'->0->>'id',a.id,i.id,deps)
  returning * into t;
  e:=ledger.event(t,a.id,'created',jsonb_build_object('kind','ticket','title',t.title,'parent_id',i.id,'blocked_by',to_jsonb(deps),'key',c->>'key','note',note,'via','replan_tickets'));
  perform ledger.enter(t,a.id,e);
  created:=created||jsonb_build_object('key',c->>'key','ticket_id',t.id,'title',t.title);
 end loop;
 for u in select value from jsonb_array_elements(updates) loop
  select * into t from work_items where id=(u->>'ticket_id')::uuid;
  if t.id is null or t.parent_id is distinct from i.id or t.kind<>'ticket' then raise exception 'ticket % is not a ticket under this issue',u->>'ticket_id'; end if;
  if t.closed_at is not null then raise exception 'ticket % is closed (%); closed tickets cannot be edited',t.id,t.stage; end if;
  if (u->>'expected_version')::int is distinct from t.version then raise exception 'stale ticket % (version %, sent %)',t.id,t.version,u->>'expected_version'; end if;
  if not (u ? 'title' or u ? 'spec' or u ? 'blocked_by') then raise exception 'update for ticket % changes nothing: pass title, spec or blocked_by',t.id; end if;
  if u ? 'title' and coalesce(btrim(u->>'title'),'')='' then raise exception 'ticket % title cannot be empty',t.id; end if;
  if u ? 'spec' and (jsonb_typeof(u->'spec') is distinct from 'object' or not ledger.valid_spec(u->'spec')) then raise exception 'ticket % spec must be a spec object (the ticket''s Markdown in spec.body)',t.id; end if;
  new_title:=coalesce(btrim(u->>'title'),t.title); new_spec:=coalesce(u->'spec',t.spec);
  deps:=case when u ? 'blocked_by' then ledger.replan_deps(i,u,keys) else t.blocked_by end;
  title_changed:=new_title is distinct from t.title;
  spec_changed:=new_spec is distinct from t.spec;
  deps_changed:=not (deps @> t.blocked_by and t.blocked_by @> deps);
  if spec_changed and t.head_sha is not null then
   raise exception 'ticket % already has code (head %), so its spec cannot change: its PR would still close it. Edit its title or blocked_by, or put the new work in a new ticket',t.id,t.head_sha;
  end if;
  if not (title_changed or spec_changed or deps_changed) then continue; end if;
  -- One event per ticket: spec_updated when the title or spec changed (with blocked_by too if that
  -- changed), dependencies_updated when only blocked_by did.
  detail:=jsonb_build_object('note',note,'via','replan_tickets');
  if title_changed or spec_changed then detail:=detail||jsonb_build_object('title',new_title,'spec',new_spec); end if;
  if deps_changed then detail:=detail||jsonb_build_object('blocked_by',to_jsonb(deps),'previous',to_jsonb(t.blocked_by)); end if;
  update work_items set title=new_title,spec=new_spec,blocked_by=deps,version=version+1,updated_at=now(),
   spec_version=spec_version+case when spec_changed then 1 else 0 end
   where id=t.id returning * into t;
  perform ledger.event(t,a.id,case when title_changed or spec_changed then 'spec_updated' else 'dependencies_updated' end,detail);
  updated:=updated||to_jsonb(t.id);
 end loop;
 -- Reachability, not paths: union drops (start,node) pairs already seen, so this stays polynomial.
 with recursive edges as (
  select t2.id,d.dep from work_items t2 cross join lateral unnest(t2.blocked_by) d(dep) where t2.parent_id=i.id and t2.kind='ticket'
 ), reach(start,node) as (
  select id,dep from edges
  union
  select r.start,x.dep from reach r join edges x on x.id=r.node
 ) select start into loop_at from reach where node=start limit 1;
 if loop_at is not null then raise exception 'blocked_by would make a cycle through ticket %',loop_at; end if;
 if jsonb_array_length(created)=0 and jsonb_array_length(updated)=0 then raise exception 'nothing to replan: every update matches the ticket as it is'; end if;
 update work_items set version=version+1,updated_at=now() where id=i.id returning * into i;
 perform ledger.event(i,a.id,'tickets_replanned',jsonb_build_object('note',note,'created',created,'updated',updated));
 return ledger.view_item(i,a)||jsonb_build_object('created',created,'tickets',coalesce((
  select jsonb_agg(jsonb_build_object('id',x.id,'title',x.title,'stage',x.stage,'version',x.version,'blocked_by',to_jsonb(x.blocked_by),'closed_at',x.closed_at) order by x.created_at,x.id)
  from work_items x where x.parent_id=i.id and x.kind='ticket'
   and x.id in (select v::uuid from jsonb_array_elements_text(updated) v union all select (y->>'ticket_id')::uuid from jsonb_array_elements(created) y)),'[]'));
end $$;
-- blocked_by of one create or update entry, as ticket ids: each a key from this call's creates or the
-- id of a ticket under the same issue.
create or replace function ledger.replan_deps(i ledger.work_items,entry jsonb,keys jsonb) returns uuid[] language plpgsql stable set search_path=pg_catalog,ledger as $$
declare ref text; ids uuid[]:='{}'; dep uuid; begin
 if entry ? 'blocked_by' and jsonb_typeof(entry->'blocked_by') is distinct from 'array' then raise exception 'blocked_by must be an array of ticket ids or new-ticket keys'; end if;
 for ref in select jsonb_array_elements_text(coalesce(entry->'blocked_by','[]')) loop
  if keys ? ref then dep:=(keys->>ref)::uuid;
  elsif ref ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' and exists(select 1 from work_items t where t.id=ref::uuid and t.parent_id=i.id and t.kind='ticket') then dep:=ref::uuid;
  else raise exception 'blocked_by must name tickets under this issue (or keys of tickets this call creates): %',ref;
  end if;
  if not dep=any(ids) then ids:=ids||dep; end if;
 end loop;
 return ids;
end $$;
-- Writes are dispatched by ledger.call_unleased; this wrapper adds leases (0010), get_events (0016),
-- request_changes (0017) and replan_tickets, a leased write on the issue like the others.
create or replace function ledger.call(op text,p_key text,p jsonb) returns jsonb language plpgsql security definer set search_path=pg_catalog,ledger,public,extensions as $$
declare a actors:=ledger.actor(p_key); i work_items; begin
 if op='get_events' then
  select * into i from work_items where id=(p->>'item_id')::uuid;
  if i.id is null then raise exception 'item not found'; end if;
  return ledger.item_events(i,p);
 end if;
 if op='request_changes' then
  select * into i from work_items where id=(p->>'item_id')::uuid for update;
  if i.id is null then raise exception 'item not found'; end if;
  perform ledger.require_lease(ledger.scope(i),a,p);
  return ledger.view_item(ledger.request_changes(i,a,p),a);
 end if;
 if op='replan_tickets' then
  select * into i from work_items where id=(p->>'item_id')::uuid for update;
  if i.id is null then raise exception 'item not found'; end if;
  -- Issue, then every sibling ticket in id order, then the lease: a ticket write locks its ticket
  -- before the same lease, so taking the lease first could deadlock against it.
  perform 1 from work_items where parent_id=i.id and kind='ticket' order by id for update;
  perform ledger.require_lease(ledger.scope(i),a,p);
  return ledger.replan_tickets(i,a,p);
 end if;
 if op in ('update_spec','transition','evidence','attach','set_head','block','resolve_block') then
  -- Item lock before lease lock: the same order as claim.
  select * into i from work_items where id=(p->>'item_id')::uuid for update;
  if i.id is not null then perform ledger.require_lease(ledger.scope(i),a,p); end if;
 elsif op='create_item' and p->>'kind'='ticket' then
  select * into i from work_items where id=(p->>'parent_id')::uuid for update;
  if i.id is not null then perform ledger.require_lease(ledger.scope(i),a,p); end if;
 end if;
 return ledger.call_unleased(op,p_key,p);
end $$;
create or replace function public.ledger_replan_tickets(p_key text,p_args jsonb default '{}') returns jsonb language sql security definer set search_path=pg_catalog,ledger as $$ select ledger.call('replan_tickets',p_key,p_args) $$;
revoke all on function ledger.can_replan_tickets(ledger.work_items,ledger.actors),ledger.replan_tickets(ledger.work_items,ledger.actors,jsonb),ledger.replan_deps(ledger.work_items,jsonb,jsonb) from public;
revoke all on function public.ledger_replan_tickets(text,jsonb) from public;
do $$ begin
 if exists(select 1 from pg_roles where rolname='authenticated') then revoke all on function public.ledger_replan_tickets(text,jsonb) from authenticated; end if;
end $$;
grant execute on function public.ledger_replan_tickets(text,jsonb) to anon;
notify pgrst, 'reload schema';
commit;
