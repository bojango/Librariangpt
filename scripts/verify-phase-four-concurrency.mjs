import assert from 'node:assert/strict';

export async function verifyPhaseFourConcurrency({ psql, value, concurrent, fixtureOwner }) {
  const book = 'a4000000-0000-4000-8000-000000000003';
  const edition = 'a4000000-0000-4000-8000-000000000004';
  const session = 'a4000000-0000-4000-8000-000000000006';
  const context = () => value(`select private.reading_checkin_narrative_context('${fixtureOwner}')`);
  assert.equal(value(`select private.request_narrative_research('${fixtureOwner}','${edition}',3,'concurrent')`).status,'queued');
  const claim = `select private.claim_narrative_research('${fixtureOwner}')`;
  const lease = concurrent('phase4a_research_lease',claim,{hold:true});
  try {
    await lease.ready;
    assert.deepEqual(value(claim).items,[]);
  } finally {
    lease.release();
  }
  const leased = JSON.parse((await lease.done).stdout.split(/\r?\n/)[0]).items[0];
  const retry = `select private.retry_narrative_research('${fixtureOwner}','${edition}',4,'${leased.lease_token}','temporary_failure')`;
  assert.equal(psql(retry),'t');
  assert.equal(psql(retry),'f');
  assert.deepEqual(value(claim).items,[]);

  const before = context();
  assert.equal(before.current_book.current_page,45);
  const authentication = `set local "request.jwt.claims"='${JSON.stringify({sub:fixtureOwner,role:'authenticated'})}'; set local role authenticated;`;
  const correction = concurrent('phase4a_progress_correction',
    `${authentication} select public.save_reading_progress('${book}',18)`,{hold:true,user:'authenticator'});
  try {
    await correction.ready;
    assert.equal(context().context_revision,before.context_revision);
  } finally {
    correction.release();
  }
  await correction.done;
  const after = context();
  assert.equal(after.current_book.current_page,18);
  assert.equal(after.latest_progress.page,18);
  assert.notEqual(after.context_revision,before.context_revision);
  assert.deepEqual(after.recent_milestones,[]);
  const stale = `select private.record_narrative_reading_span('${fixtureOwner}','${session}','${edition}',${before.latest_progress.id},11,18,'message:stale-write')`;
  assert.equal(psql(stale),'stale_progress');

  const bookmark = 'a4000000-0000-4000-8000-000000000007';
  const tokenHash = 'ab'.repeat(32);
  psql(`insert into public.nfc_bookmarks(id,user_id,name,token_hash,token_hint,pinned_book_id)
    values('${bookmark}','${fixtureOwner}','Phase 4A synthetic NFC bookmark','${tokenHash}','fixture','${book}')`);
  const serviceTap = () => value(`begin; set local role service_role; select public.tap_nfc_bookmark('${bookmark}','${tokenHash}'); commit;`,'authenticator');
  const ownerCall = expression => value(`begin; ${authentication} select coalesce(to_jsonb(${expression}),'null'::jsonb); commit;`,'authenticator');
  const started = serviceTap();
  assert.equal(started.status,'started');
  assert.equal(serviceTap().status,'duplicate_ignored');
  assert.equal(ownerCall(`public.control_nfc_session('${started.session_id}','end')`).status,'ended');
  assert.equal(serviceTap().status,'awaiting_page');
  assert.equal(ownerCall('public.nfc_app_destination(false)').name,'reading-session-finish');
  const logCount = () => value(`select count(*) from public.progress_logs where session_id='${session}'`);
  const beforeNfc = logCount();
  const finish = () => ownerCall(`public.finish_nfc_reading_session('${started.session_id}',27,false)`);
  assert.equal(finish().status,'submitted');
  assert.equal(finish().status,'submitted');
  assert.equal(logCount(),beforeNfc+1);
  assert.equal(ownerCall('public.nfc_app_destination(false)'),null);
  const nfcContext = context();
  assert.equal(nfcContext.current_book.current_page,27);
  assert.equal(nfcContext.latest_progress.page,27);
  assert.equal(nfcContext.question_mode,'progress_only');
  return { exclusiveResearchLease:true, retryIdempotent:true, atomicProgress:true, staleProgressRejected:true,
    nativeNfcStartRecoveryAndFinish:true, nativeNfcProgressLoggedOnce:true };
}
