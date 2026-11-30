-- Use the latest committed compatibility in future plans. Phase 3C carries
-- compatibility forward on relevance-only revisions. A compatibility
-- fingerprint distinguishes an assessed unknown from a legacy baseline.
-- Publication does not dirty the queue or write any recommendation history.
create function private.up_next_compatibility(r public.recommendations,u uuid)
returns table(score numeric,confidence text,source text)
language sql stable set search_path='' as $$
  select case when a.compatibility_fingerprint is not null then a.compatibility_score else r.match_score_10 end,
    case when a.compatibility_fingerprint is not null and a.compatibility_score is not null then a.compatibility_confidence
      when a.compatibility_fingerprint is null and r.match_score_10 is not null then r.match_confidence end,
    case when a.compatibility_fingerprint is not null and a.compatibility_score is null then 'assessment_unknown'
      when a.compatibility_fingerprint is not null then 'assessment'
      when r.match_score_10 is not null then 'legacy' else 'unknown' end
  from (select 1) seed left join lateral (
    select assessment.compatibility_score,assessment.compatibility_confidence,assessment.compatibility_fingerprint
    from public.recommendation_assessments assessment where assessment.recommendation_id=r.id and assessment.user_id=u
    order by assessment.work_version desc limit 1) a on true;
$$;
revoke all on function private.up_next_compatibility(public.recommendations,uuid) from public,anon,authenticated,service_role;
grant execute on function private.up_next_compatibility(public.recommendations,uuid) to authenticated;

create or replace function private.next_read_candidates(u uuid) returns jsonb
language sql stable set search_path='' as $$
with intent as (
  select * from public.next_read_intents where user_id=u and state='active'
), recent as (
  select b.title as current_title,b.primary_genre, rs.total_pages, rs.current_page, rs.id, rs.started_at, rs.last_progress_at
  from public.reading_sessions rs join public.books b on b.id=rs.book_id
  where rs.user_id=u and rs.status in ('Reading','Completed','DNF','Paused')
  order by (rs.id=(select source_session_id from intent)) desc nulls last,
    coalesce(rs.completed_at,rs.started_at,rs.created_at) desc,rs.id limit 3
), progress as (
  -- Conservative estimate from at least two recent progress samples in the source session.
  select case when max(pl.page)>min(pl.page) and max(pl.logged_at)>min(pl.logged_at)
    then current_date + ceil(greatest(0,max(r.total_pages)-max(pl.page)) /
      ((max(pl.page)-min(pl.page)) / greatest(1,extract(epoch from max(pl.logged_at)-min(pl.logged_at))/86400)))::integer
    end as estimated_finish_on
  from recent r join public.progress_logs pl on pl.session_id=r.id and pl.user_id=u
  where r.id=(select id from recent limit 1) and pl.logged_at>=now()-interval '21 days'
), taste_labels as materialized (
  select private.planner_labels(regexp_split_to_array(dimension,' / ')) labels,
    case direction when 'Positive' then 1 when 'Negative' then -1 else 0 end weight
  from public.taste_profile where user_id=u and confidence in ('High','Medium')
), feedback_labels as materialized (
  select private.planner_labels(regexp_split_to_array(aspect,' / ')) labels,
    case sentiment when 'Positive' then 1 when 'Negative' then -1 else 0 end weight
  from public.reading_feedback where user_id=u and generalisable=true and evidence_strength='Strong'
), base as (
  select le.book_id,b.title,b.fiction_nonfiction,b.primary_genre,b.themes_tags,
    private.planner_labels(b.themes_tags || array[b.primary_genre,b.fiction_nonfiction]) labels,
    coalesce(le.total_pages,ed.page_count) pages,le.ownership_status,le.expected_available_on,
    le.reading_priority,q.source,q.locked,q.position old_position,
    fit.score match_score_10,fit.confidence match_confidence,fit.source compatibility_source,
    r.recommendation_strength,r.user_interest,
    (select max(ev.occurred_at) from public.library_events ev where ev.user_id=u and ev.book_id=le.book_id
      and (ev.event_type in ('book_received','book_acquired','purchase_received') or
        (ev.event_type='ownership_changed' and ev.payload->>'ownership_status'='Owned'
          and coalesce(ev.payload->>'previous_ownership_status','')<>'Owned'))) acquired_at,
    (select max(ev.occurred_at) from public.library_events ev where ev.user_id=u and ev.book_id=le.book_id and ev.event_type='purchase_ordered') ordered_at
  from public.library_entries le join public.books b on b.id=le.book_id
  left join public.editions ed on ed.id=coalesce(le.current_edition_id,b.reference_edition_id)
  left join public.up_next_queue q on q.user_id=u and q.book_id=le.book_id
  left join lateral (select rec.* from public.recommendations rec where rec.user_id=u and rec.book_id=le.book_id
    order by rec.date_recommended desc nulls last,rec.created_at desc,rec.id limit 1) r on true
  cross join lateral private.up_next_compatibility(r,u) fit
  where le.user_id=u and le.overall_status in ('Owned - Unread','Wishlist','Recommended','Paused')
    and not exists(select 1 from public.reading_sessions rs where rs.user_id=u and rs.book_id=le.book_id and rs.status='Reading')
    and coalesce(r.user_interest,'') not in ('Not Interested','Dismissed')
    and coalesce(r.recommendation_status,'') not in ('Not Interested','Dismissed','Rejected')
    and not exists(select 1 from public.up_next_exclusions x where x.user_id=u and x.book_id=le.book_id)
), signals as (
  select base.*, i.id intent_id,
    coalesce(book_id=any(i.deferred_book_ids),false) deferred,
    coalesce(book_id=any(i.desired_book_ids),false) desired,
    -- Conflicts form a rule tier. Purchase and recommendation scores cannot erase them.
    (case when i.fiction_nonfiction is not null and base.fiction_nonfiction is not null and i.fiction_nonfiction<>base.fiction_nonfiction then 1 else 0 end
      + case when labels && private.planner_labels(i.avoided_genres || i.avoided_styles) then 1 else 0 end
      + case when pages>i.preferred_max_pages then 1 else 0 end
      + case when i.prefer_shorter and pages>=(select total_pages from recent limit 1) then 1 else 0 end) conflicts,
    (case when i.fiction_nonfiction=base.fiction_nonfiction then 1 else 0 end
      + case when labels && private.planner_labels(i.preferred_genres) then 1 else 0 end
      + case when labels && private.planner_labels(i.desired_styles) then 1 else 0 end
      + case when pages<=i.preferred_max_pages then 1 else 0 end
      + case when i.prefer_shorter and pages<(select total_pages from recent limit 1) then 1 else 0 end) appetite_matches,
    coalesce(base.source='Manual' or reading_priority='High' or user_interest in ('Very High','High','Want to Read','Read Soon'),false) soon,
    coalesce((select sum(tp.weight) from taste_labels tp where base.labels && tp.labels),0) taste_signal,
    coalesce((select sum(rf.weight) from feedback_labels rf where base.labels && rf.labels),0) feedback_signal,
    case when primary_genre is not null and exists(select 1 from recent)
      and not exists(select 1 from recent where private.planner_labels(array[recent.primary_genre]) && private.planner_labels(array[base.primary_genre]))
      then case when i.change_of_pace then 2 else 1 end else 0 end contrast,
    case when ownership_status in ('Owned','Borrowed') then 2
      when ownership_status='On Order' and expected_available_on<=(select estimated_finish_on from progress) then 1 else 0 end availability,
    case when ownership_status='Owned' then greatest(0,1-extract(epoch from now()-acquired_at)/3888000.0) else 0 end acquisition_signal
  from base left join intent i on true
), ranked as (
 select signals.*,
   case when deferred then 3 when conflicts>0 then 2 when desired or appetite_matches>0 then 0 else 1 end appetite_tier,
   greatest(0,least(5,floor(coalesce(match_score_10,5)/2)+greatest(-1,least(1,taste_signal+feedback_signal)))) compatibility_band,
   case when ownership_status='On Order' then 1 else 0 end order_signal,
   case when recommendation_strength='Wildcard' then 1 else 0 end wildcard,
   -- Availability exceptions depend on the reader's intent, not a compatibility score.
   (not deferred and conflicts=0 and desired and (soon or appetite_matches>=3)) exceptional_unowned,
   round(greatest(1,least(10,
     6.0 + appetite_matches * 0.48 - conflicts * 1.25
     - case when deferred then 2 else 0 end
     + case when desired then 0.45 else 0 end + case when soon then 0.3 else 0 end
     + greatest(-0.4,least(0.4,(taste_signal+feedback_signal)*0.12))
     + contrast*0.22 + case availability when 2 then 0.4 when 1 then 0.15 else -0.25 end
     + acquisition_signal*0.12 + (coalesce(match_score_10,5)-5)*0.1
   ))::numeric,1) next_fit,
   (case when deferred then
       'You have set '||title||' aside for this reading transition, so its '
       ||coalesce(lower(primary_genre),'subject')||' direction can wait until you are ready to reconsider it. '
       ||'Keeping it in the wider plan preserves that interest without letting it displace a book you want immediately.'
     when conflicts>0 then
       'You still have a reason to keep '||title||' in mind'
       ||case when desired then ' because you explicitly want to read it' else '' end
       ||', but it cuts against your current appetite after '
       ||coalesce((select current_title from recent limit 1),'your current book')||'. '
       ||case when pages>(select total_pages from recent limit 1) then 'Its longer commitment would work better once you want another substantial read.'
         when fiction_nonfiction='Fiction' and (select fiction_nonfiction from intent limit 1)='Nonfiction'
           then 'It can wait until you feel ready to return to fiction.'
         else 'It may fit better once this temporary change of pace has passed.' end
       ||case when themes_tags[1] is not null then ' Its focus on '||lower(themes_tags[1])||' still makes it worth revisiting.' else '' end
     when intent_id is not null then
       'After '||coalesce((select current_title from recent limit 1),'your current book')||', '
       ||title||' moves into '||coalesce(lower(primary_genre),lower(fiction_nonfiction),'a different subject')
       ||case when themes_tags[1] is not null then ', with a focus on '||lower(themes_tags[1]) else '' end
       ||'. '
       ||case when desired then 'You named it as a book you want to read next.'
         when labels && private.planner_labels((select preferred_genres || desired_styles from intent))
           then 'Its recorded genres or themes match part of your current request.'
         when fiction_nonfiction=(select fiction_nonfiction from intent)
           then 'It matches your current preference for '||lower(fiction_nonfiction)||'.'
         when appetite_matches>0 then 'Its length fits your current request.'
         else 'It is an option from your library alongside the closer matches.' end
       ||case when contrast>0 and (select change_of_pace from intent) then ' It also offers the change of pace you asked for.' else '' end
       ||case when feedback_signal>0 then ' Your previous reading feedback supports this subject.'
         when taste_signal>0 then ' Your established taste supports this subject.' else '' end
     else
       title||' explores '||coalesce(lower(primary_genre),lower(fiction_nonfiction),'a fresh direction')
       ||case when themes_tags[1] is not null then ' through '||lower(themes_tags[1]) else '' end||'. '
       ||case when contrast>0 then 'That offers a clear change from your recent reading, which makes it timely in the current sequence.'
         else 'It fits the current reading sequence and remains a practical option for an upcoming slot.' end
       ||case when soon then ' You have also marked this book as a priority, making it more than a general recommendation.'
         when taste_signal+feedback_signal>0 then ' Your established taste and reading feedback support the choice without deciding the immediate order alone.'
         else ' Its place here reflects the wider reading context rather than recommendation strength by itself.' end
       ||case when ownership_status='On Order' and availability=0 then ' Arrival is still uncertain, so it remains a later possibility.' else '' end
   end) reason
 from signals
)
select coalesce(jsonb_agg(to_jsonb(ranked) order by appetite_tier,
  (appetite_tier=0 and desired) desc,appetite_matches desc,
  (desired or soon) desc,compatibility_band desc,contrast desc,availability desc,
  order_signal desc,acquisition_signal desc nulls last,match_score_10 desc nulls last,
  wildcard desc,old_position nulls last,book_id),'[]') from ranked;
$$;

create or replace function private.up_next_snapshot(u uuid,as_of timestamptz,deadline timestamptz default null) returns jsonb
language sql stable set search_path='' set timezone='UTC' as $$
with context as materialized (select private.up_next_context(u,as_of) data),
candidates as (
  select x,ord,b.synopsis,private.up_next_book_revision(b) metadata_revision,
    exists(select 1 from jsonb_array_elements(context.data->'observations') o
      where not (o->>'review_due')::boolean and o->>'stance'='seek'
      and (x->'labels') ? replace(o->>'topic_key','-',' ')) thematic_label
  from context, jsonb_array_elements(private.next_read_candidates(u)) with ordinality a(x,ord)
  join public.books b on b.id=(x->>'book_id')::uuid
  where not (x->>'deferred')::boolean or coalesce((x->>'locked')::boolean,false)
  order by ((x->>'desired')::boolean or (x->>'old_position') is not null) desc,thematic_label desc,ord
  limit 48
), queue_rows as materialized (
  select q.id queue_id,q.book_id,q.position,q.locked,q.source
  from public.up_next_queue q where q.user_id=u order by q.position,q.id
), excluded as materialized (
  select e.book_id,left(e.reason,240) reason,e.created_at from public.up_next_exclusions e where e.user_id=u
  order by e.created_at desc,e.book_id
), snapshot as (
  select data || jsonb_build_object(
    'version','up-next-v1','owner_id',u,'target_count',8,'visible_count',5,
    'context_revision',encode(sha256(convert_to(data::text,'UTF8')),'hex'),
    'current_reading',coalesce((select jsonb_agg(r||jsonb_build_object('current_page',rs.current_page) order by ord)
      from jsonb_array_elements(data->'current_reading') with ordinality a(r,ord)
      join public.reading_sessions rs on rs.id=(r->>'session_id')::uuid and rs.user_id=u),'[]'),
    'queue',coalesce((select jsonb_agg(to_jsonb(q)) from (select * from queue_rows limit 24) q),'[]'),
    'exclusions',coalesce((select jsonb_agg(to_jsonb(e)) from (select * from excluded limit 32) e),'[]'),
    'exclusion_count',(select count(*) from excluded),
    'queue_revision',encode(sha256(convert_to(jsonb_build_array(
      (select jsonb_agg(to_jsonb(q) order by q.position,q.queue_id) from queue_rows q),
      (select jsonb_agg(to_jsonb(e) order by e.book_id) from excluded e))::text,'UTF8')),'hex'),
    'manual_revision',(select count(*) from public.up_next_refreshes h where h.user_id=u
      and h.reason in ('manual_add','manual_add_first','manual_remove','manual_lock','manual_reorder')),
    'publication_revision',(select count(*) from public.up_next_refreshes h where h.user_id=u and h.librarian_request_key is not null),
    'last_publication',(select s.librarian_refresh_id from public.up_next_planner_state s where s.user_id=u),
    'candidates',coalesce((select jsonb_agg(jsonb_build_object('book_id',x->'book_id','title',x->'title',
      'fiction_nonfiction',x->'fiction_nonfiction','primary_genre',x->'primary_genre',
      'themes_tags',x->'themes_tags','synopsis',left(synopsis,480),'metadata_revision',metadata_revision,
      'pages',x->'pages','ownership_status',x->'ownership_status','available_on',x->'expected_available_on',
      'availability',x->'availability','reading_priority',x->'reading_priority','match_score_10',x->'match_score_10',
      'compatibility_source',x->'compatibility_source','match_confidence',x->'match_confidence','desired',x->'desired','deferred',x->'deferred','locked',x->'locked')
      order by x->>'book_id') from candidates),'[]')) payload,
    coalesce(deadline,to_timestamp((floor(extract(epoch from as_of)/300)+6)*300)) expires_at
  from context
)
select payload || jsonb_build_object('expires_at',expires_at,
  'revision',encode(sha256(convert_to(jsonb_build_array(payload,expires_at)::text,'UTF8')),'hex'))
from snapshot;
$$;

-- Protect the assessment projection during snapshot validation and composition.
-- The existing publisher still owns all queue and evidence locks and receipts.
alter function private.publish_librarian_up_next(uuid,text,text,timestamptz,jsonb)
  rename to publish_librarian_up_next_with_queue_locks;
create function private.publish_librarian_up_next(p_owner uuid,p_request_key text,p_snapshot_revision text,
  p_snapshot_expires_at timestamptz,p_choices jsonb) returns jsonb
language plpgsql set search_path='' as $$
begin
  if p_owner is distinct from private.up_next_connector_owner() then
    raise exception 'Reading Room owner mismatch' using errcode='42501';
  end if;
  begin
    lock table public.recommendation_assessments in share mode nowait;
  exception when lock_not_available then return jsonb_build_object('status','busy'); end;
  return private.publish_librarian_up_next_with_queue_locks(p_owner,p_request_key,p_snapshot_revision,p_snapshot_expires_at,p_choices);
end $$;
revoke all on function private.publish_librarian_up_next(uuid,text,text,timestamptz,jsonb)
  from public,anon,authenticated,service_role;

-- Show current compatibility even on a frozen queue, while retaining the old
-- projection columns for callers that read the recorded recommendation score.
create or replace view public.v_up_next_contextual with (security_invoker=true) as
select v.*,case when v.locked then 'pinned' else q.ranking_details->>'decision_origin' end decision_origin,
  case when not v.locked and q.ranking_details->>'decision_origin'='librarian'
    then q.ranking_details->>'librarian_reconsidered_at' end librarian_reconsidered_at,
  fit.score compatibility_score,fit.source compatibility_source
from public.v_up_next v join public.up_next_queue q on q.id=v.queue_id
left join lateral (select rec.* from public.recommendations rec where rec.user_id=q.user_id and rec.book_id=q.book_id
    order by rec.date_recommended desc nulls last,rec.created_at desc,rec.id limit 1) r on true
cross join lateral private.up_next_compatibility(r,q.user_id) fit;
