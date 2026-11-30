-- Context observations complement the existing Taste Profile and next-read intent.
-- Keep each revision addressable so later decisions can cite exactly what they used.
create table public.librarian_context_evidence (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  request_key text not null check (request_key ~ '^[a-z0-9][a-z0-9:_-]{7,159}$'),
  kind text not null check (kind in ('appetite','thematic_interest')),
  topic_key text not null check (topic_key ~ '^[a-z0-9][a-z0-9_-]{0,79}$'),
  stance text not null check (stance in ('seek','avoid','withdraw')),
  basis text not null check (basis in ('explicit','inferred')),
  confidence text not null check (confidence in ('Low','Medium','High')),
  evidence_strength text not null check (evidence_strength in ('Weak','Moderate','Strong')),
  summary text not null check (length(summary) <= 1000 and summary ~ '[^[:space:]]'),
  source_kind text not null check (source_kind in ('conversation','reading_feedback','next_read_intent')),
  source_ref text not null check (source_ref ~ '^[a-zA-Z0-9][a-zA-Z0-9:_-]{0,159}$'),
  source_revision timestamptz,
  established_at timestamptz not null check (isfinite(established_at)),
  expires_at timestamptz check (isfinite(expires_at) and expires_at > established_at),
  supersedes_id uuid,
  recorded_at timestamptz not null default clock_timestamp(),
  unique (user_id, request_key),
  unique (user_id, id),
  unique (user_id, supersedes_id),
  foreign key (user_id, supersedes_id) references public.librarian_context_evidence(user_id, id),
  check ((source_kind = 'conversation') = (source_revision is null)),
  check (kind <> 'appetite' or stance = 'withdraw' or expires_at is not null),
  check (stance <> 'withdraw' or (supersedes_id is not null and expires_at is null))
);

create index librarian_context_evidence_topic_idx
  on public.librarian_context_evidence(user_id, kind, topic_key, established_at desc);

alter table public.librarian_context_evidence enable row level security;
create policy owner_read_librarian_context on public.librarian_context_evidence
  for select to authenticated using ((select private.is_owner()) and user_id = (select auth.uid()));

create view public.v_current_librarian_context with (security_invoker = true) as
select evidence.*
from public.librarian_context_evidence evidence
where evidence.stance <> 'withdraw'
  and (evidence.expires_at is null or evidence.expires_at > statement_timestamp())
  and not exists (
    select 1 from public.librarian_context_evidence successor
    where successor.user_id = evidence.user_id and successor.supersedes_id = evidence.id
  );

revoke all on public.librarian_context_evidence, public.v_current_librarian_context
  from public, anon, authenticated, service_role;
grant select on public.librarian_context_evidence, public.v_current_librarian_context to authenticated;

-- The shared writer accepts the owner resolved by its entry point. Only its
-- database owner can execute it directly.
create function private.append_librarian_context(owner_id uuid, p_request_key text, p_evidence jsonb)
returns uuid language plpgsql set search_path = '' as $$
declare
  evidence public.librarian_context_evidence;
  existing public.librarian_context_evidence;
  previous public.librarian_context_evidence;
  actual_source_revision timestamptz;
  timestamp_pattern constant text := '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$';
begin
  if p_request_key is null or p_request_key !~ '^[a-z0-9][a-z0-9:_-]{7,159}$'
     or jsonb_typeof(p_evidence) is distinct from 'object'
     or octet_length(p_evidence::text) > 8192 then
    raise exception 'Invalid context request' using errcode = '22023';
  end if;
  if not p_evidence ?& array['kind','topic_key','stance','basis','confidence','evidence_strength',
                             'summary','source_kind','source_ref','established_at']
     or exists (
       select 1 from jsonb_each(p_evidence) as field(key, value)
       where not (field.key = any(array['kind','topic_key','stance','basis','confidence','evidence_strength',
                                        'summary','source_kind','source_ref','established_at',
                                        'expires_at','source_revision','supersedes_id']))
          or (jsonb_typeof(field.value) <> 'string' and not (
            field.value = 'null'::jsonb and field.key in ('expires_at','source_revision','supersedes_id')
          ))
     ) or exists (
       select 1 from unnest(array['established_at','expires_at','source_revision']) as field(key)
       where p_evidence->>field.key !~ timestamp_pattern
     ) then
    raise exception 'Invalid context fields' using errcode = '22023';
  end if;

  evidence := jsonb_populate_record(null::public.librarian_context_evidence, p_evidence);
  evidence.user_id := owner_id;
  evidence.request_key := p_request_key;

  -- Serialise just this owner's context writes. Reads, planner writes and source
  -- changes keep their existing contracts. Unique constraints protect both keys.
  perform pg_advisory_xact_lock(hashtextextended('librarian-context:' || owner_id::text, 0));
  select * into existing from public.librarian_context_evidence
    where user_id = owner_id and request_key = p_request_key;
  if found then
    if (to_jsonb(existing) - array['id','recorded_at']) is distinct from
       (to_jsonb(evidence) - array['id','recorded_at']) then
      raise exception 'Context request key already used for different evidence' using errcode = '22023';
    end if;
    return existing.id;
  end if;

  evidence.recorded_at := clock_timestamp();
  if evidence.established_at > evidence.recorded_at then
    raise exception 'Context cannot be established in the future' using errcode = '22023';
  end if;
  if evidence.supersedes_id is not null then
    select * into previous from public.librarian_context_evidence
      where user_id = owner_id and id = evidence.supersedes_id;
    if not found or (previous.kind, previous.topic_key) is distinct from (evidence.kind, evidence.topic_key)
       or evidence.established_at < previous.established_at
       or (previous.basis = 'explicit' and evidence.basis = 'inferred') then
      raise exception 'Invalid previous context evidence' using errcode = '22023';
    end if;
    if exists (select 1 from public.librarian_context_evidence
               where user_id = owner_id and supersedes_id = previous.id) then
      raise exception 'Context evidence was already superseded' using errcode = '22023';
    end if;
  end if;

  if evidence.source_kind in ('reading_feedback','next_read_intent') then
    if evidence.source_ref !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or evidence.source_revision is null then
      raise exception 'Canonical context source requires a UUID and revision' using errcode = '22023';
    end if;
    if evidence.source_kind = 'reading_feedback' then
      select updated_at into actual_source_revision from public.reading_feedback
        where user_id = owner_id and id = evidence.source_ref::uuid for share;
    else
      -- Expiry updates the intent lifecycle. Its capture remains evidence.
      select created_at into actual_source_revision from public.next_read_intents
        where user_id = owner_id and id = evidence.source_ref::uuid for share;
    end if;
    if actual_source_revision is distinct from evidence.source_revision then
      raise exception 'Missing, foreign or stale context source' using errcode = '22023';
    end if;
  end if;

  evidence.id := gen_random_uuid();
  insert into public.librarian_context_evidence select (evidence).*;
  return evidence.id;
end;
$$;

-- Browser callers have no owner parameter. This private definer is scoped to
-- the authenticated owner, and the exposed wrapper remains an invoker.
create function private.record_librarian_context(p_request_key text, p_evidence jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
begin
  if not private.is_owner() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  return private.append_librarian_context((select auth.uid()), p_request_key, p_evidence);
end;
$$;

create function public.record_librarian_context(p_request_key text, p_evidence jsonb)
returns uuid language sql security invoker set search_path = '' as $$
  select private.record_librarian_context(p_request_key, p_evidence);
$$;

revoke all on function private.append_librarian_context(uuid,text,jsonb),
  private.record_librarian_context(text,jsonb), public.record_librarian_context(text,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function private.record_librarian_context(text,jsonb), public.record_librarian_context(text,jsonb)
  to authenticated;
