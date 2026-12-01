-- A requester who has tried a preview tells intake what to change, in chat. Before this, intake
-- could not act on it at a human gate: only the approver's decision in harnesst moves a gate, and
-- the spec is frozen once code exists. Intake could only block the item with a question; resolving
-- the block reopened the same gate on unchanged code, so the work sat until a human also clicked
-- Reject on the approvals page (21 hours on the Boat Inspector redesign).
--
-- request_changes lets the human proxy record that request at a human gate: the requester's words
-- and name, a proxy rejection of the open approval (harnesst shows it rejected, with who asked and
-- what they said), and the gate's rejection move, which wakes the stage owner with the feedback.
-- Any open block on the gate is answered by the same call. It can only send work back: approving
-- stays with the human approver in harnesst, so the worst a mistaken request costs is a rework pass.
-- Re-runnable.
begin;
create or replace function ledger.can_request_changes(i ledger.work_items,a ledger.actors) returns boolean language sql stable set search_path=pg_catalog,ledger as $$
 select a.kind='agent' and a.role is not distinct from ledger.workflow(i)->>'human_proxy' and i.closed_at is null
  and coalesce(ledger.stage(i) ? 'gate' and coalesce(ledger.stage(i)->>'on_reject','')<>'',false)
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
  'request_changes',ledger.can_request_changes(i,a));
end $$;
-- The caller holds the item row lock and the lease (ledger.call).
create or replace function ledger.request_changes(i ledger.work_items,a ledger.actors,p jsonb) returns ledger.work_items language plpgsql set search_path=pg_catalog,ledger as $$
declare s jsonb:=ledger.stage(i); r approval_requests; fb text:=btrim(coalesce(p->>'feedback','')); who text:=btrim(coalesce(p->>'requested_by',''));
 approver text; decision jsonb; dest jsonb; e uuid; begin
 if (p->>'expected_version')::int is distinct from i.version then raise exception 'stale (item version %, sent %)',i.version,p->>'expected_version'; end if;
 if a.kind<>'agent' or a.role is distinct from ledger.workflow(i)->>'human_proxy' then
  raise exception 'forbidden: only the % role records a human''s change request',ledger.workflow(i)->>'human_proxy';
 end if;
 if not ledger.can_request_changes(i,a) then raise exception 'request_changes needs an item waiting at a human approval; this one is at %',i.stage; end if;
 if fb='' then raise exception 'feedback required: the changes the human asked for, in their words'; end if;
 if who='' then raise exception 'requested_by required: the name of the human who asked for the changes'; end if;
 approver:=who||' (via '||a.role||')';
 -- The open approval for this gate becomes a rejection, so harnesst shows who asked and what for.
 select * into r from approval_requests where item_id=i.id and epoch=i.gate_epoch and status in ('pending','submitted') for update;
 if r.id is not null then
  insert into approval_events(event_id,request_id,status,occurred_at,approver_name,decision_outcome,feedback)
   values('proxy:'||r.id,r.id,'denied',now(),approver,'REJECT',fb);
  update approval_requests set status='denied',last_error=null where id=r.id;
 end if;
 if i.blocked_on is not null then
  update work_items set blocked_on=null,version=version+1,updated_at=now() where id=i.id returning * into i;
  perform ledger.event(i,a.id,'resolved',jsonb_build_object('answer',fb,'requested_by',who,'via','request_changes'));
 end if;
 decision:=jsonb_build_object('decision','reject','via','proxy','requested_by',who,'approver_name',approver,'feedback',fb,'binding',ledger.binding(i,s),'approval_id',r.id);
 insert into gates(item_id,stage,epoch,binding,decided_by,via,decision,feedback)
  values(i.id,i.stage,i.gate_epoch,coalesce(ledger.binding(i,s),''),a.id,'proxy','reject',to_jsonb(fb));
 -- ledger.move, except the destination owner is woken even when it is the proxy itself (version 1
 -- plan and architecture gates reject to intake's triage): the decision is the human's, as after Reject.
 select value into dest from jsonb_array_elements(ledger.workflow(i)->'kinds'->i.kind->'stages') where value->>'id'=s->>'on_reject';
 if dest is null then raise exception 'unknown stage'; end if;
 update work_items set stage=dest->>'id',version=version+1,gate_epoch=gate_epoch+1,updated_at=now(),closed_at=case when (dest->>'terminal')::boolean then now() else null end where id=i.id returning * into i;
 e:=ledger.event(i,a.id,'rework',decision||jsonb_build_object('to_stage',i.stage));
 perform ledger.enter(i,null,e);
 return i;
end $$;
-- Writes are dispatched by ledger.call_unleased; this wrapper adds leases (0010), get_events (0016)
-- and request_changes, which is a leased write like the others.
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
create or replace function public.ledger_request_changes(p_key text,p_args jsonb default '{}') returns jsonb language sql security definer set search_path=pg_catalog,ledger as $$ select ledger.call('request_changes',p_key,p_args) $$;
revoke all on function ledger.can_request_changes(ledger.work_items,ledger.actors),ledger.request_changes(ledger.work_items,ledger.actors,jsonb) from public;
revoke all on function public.ledger_request_changes(text,jsonb) from public;
do $$ begin
 if exists(select 1 from pg_roles where rolname='authenticated') then revoke all on function public.ledger_request_changes(text,jsonb) from authenticated; end if;
end $$;
grant execute on function public.ledger_request_changes(text,jsonb) to anon;
notify pgrst, 'reload schema';
commit;
