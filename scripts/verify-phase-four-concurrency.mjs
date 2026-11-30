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
  return { exclusiveResearchLease:true, retryIdempotent:true, atomicProgress:true, staleProgressRejected:true };
}
