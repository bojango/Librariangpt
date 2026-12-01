import { supabase } from './supabase.js';
import { normaliseAuthors, normaliseIdentity, resolveWork } from '../features/collections.js';
import { isValidIsbn } from '../utils/text.js';

async function rows(client,table,columns='*') {
  const all=[];
  for(let offset=0;;offset+=1000) {
    const {data,error}=await client.from(table).select(columns).range(offset,offset+999);
    if(error) throw error;
    all.push(...(data || []));
    if(!data || data.length<1000) return all;
  }
}

async function loadCatalogueCore(client) {
  const [books,series,bookSeries] = await Promise.all([
    rows(client,'books','id,title,original_publication_year,cover_url_preferred,book_authors(author_order,authors(name))'),
    rows(client,'series','id,name,notes'),rows(client,'book_series','book_id,series_id,series_order')
  ]);
  return {books:books.map(book=>({...book,authors:(book.book_authors || []).sort((a,b)=>(a.author_order??0)-(b.author_order??0)).map(a=>a.authors?.name).filter(Boolean).join(', ')})),series,bookSeries};
}

let seriesIndex;
export function loadSeriesCatalogue(owner, client = supabase) {
  if (seriesIndex?.owner === owner && Date.now() - seriesIndex.started < 60_000) return seriesIndex.data;
  const pending = Promise.all([
    loadCatalogueCore(client),
    rows(client, 'collections').catch(() => [])
  ]).then(([base, collections]) => ({ ...base, officialSeries: collections }));
  seriesIndex = { owner, started: Date.now(), data: pending };
  return pending;
}
export function clearSeriesCatalogue() { seriesIndex = null; }

export async function loadCatalogue(client = supabase) {
  const core = loadCatalogueCore(client);
  let base;
  try {
    const backend = Promise.all([
      rows(client,'collections'),rows(client,'collection_catalogue_books'),rows(client,'collection_memberships'),rows(client,'reading_paths'),rows(client,'reading_path_entries'),
      Promise.all([rows(client,'collection_assessments'),rows(client,'collection_assessment_jobs')]).catch(error => error)
    ]).catch(error => error);
    base = await core;
    const result = await backend;
    if (!Array.isArray(result)) throw result;
    const [collections,works,memberships,paths,entries,assessmentResult] = result;
    const [assessments, assessmentJobs] = Array.isArray(assessmentResult) ? assessmentResult : [[], []];
    if (!Array.isArray(assessmentResult) && !['42P01','PGRST205'].includes(assessmentResult.code)) {
      return {...base,collections,works,memberships,paths,entries,available:true,error:'Librarian assessments are temporarily unavailable. Try again.'};
    }
    return {...base,collections,works,memberships,paths,entries,assessments,assessmentJobs,available:collections.length>0&&works.length>0};
  } catch(error) {
    if (!base) return {error:'Collection status is temporarily unavailable. Your books are unchanged.',errorDetail:error.message,available:false};
    // An explicitly supported deployment order: verified public catalogue works
    // before the additive backend migration. Other failures remain visible.
    if(['42P01','PGRST205'].includes(error.code)) return {...base,available:false};
    return {...base,available:false,error:'Saved reading paths could not be loaded. Try again.',errorDetail:error.message};
  }
}

export async function readThematicPaths(pathId=null,client=supabase) {
  const {data,error}=await client.rpc('read_thematic_paths',pathId?{p_path:pathId}:{},{get:true});
  if(['42883','PGRST202'].includes(error?.code)) return null;
  if(error) throw error;
  return pathId || Array.isArray(data) ? data : null;
}

export async function loadCollectionData(client=supabase) {
  const [catalogue,journeys]=await Promise.all([
    loadCatalogue(client),
    readThematicPaths(null,client).then(thematicPaths=>({thematicPaths})).catch(()=>({thematicPathsError:true}))
  ]);
  return {...catalogue,...journeys};
}

export async function changeThematicPath(path,action,changes={},client=supabase) {
  const {data,error}=await client.rpc('change_thematic_path',{
    p_path:path.id,p_expected_revision:path.revision,p_action:action,
    p_proposal:['accept','decline'].includes(action)?path.proposal?.id:null,p_changes:changes
  });
  if(error) throw error;
  return data;
}

export async function changeThematicAddition(path,proposalId,decision,client=supabase) {
  const {data,error}=await client.rpc('change_thematic_addition',{
    p_path:path.id,p_expected_revision:path.revision,p_proposal:proposalId,p_decision:decision
  });
  if(error) throw error;
  return data;
}

async function insertCanonicalWishlist(bookId,userId,client,source='collection-catalogue') {
  // Keep ownership, reading status and selected edition if another action won the race.
  const {data,error}=await client.from('library_entries').upsert({user_id:userId,book_id:bookId,overall_status:'Wishlist',ownership_status:'Not Owned',source},{onConflict:'book_id',ignoreDuplicates:true}).select('book_id');
  if(error) throw error;
  return {book_id:bookId,already_in_library:!data?.length};
}

export async function addThematicBookToWishlist(book,client=supabase) {
  if(book.work_key) return addCatalogueToWishlist({...book,key:book.work_key},client);
  const {data:{user},error}=await client.auth.getUser();
  if(error) throw error;
  if(!user) throw new Error('Sign in to add a book to your Library.');
  return insertCanonicalWishlist(book.book_id,user.id,client,'thematic-path');
}

const pendingAdds=new Map();
export async function addCatalogueToWishlist(work,client=supabase,search=null) {
  const {data:{user},error:authError}=await client.auth.getUser();
  if(authError) throw authError;
  if(!user) throw new Error('Sign in to add a book to your Library.');
  const key=`${user.id}:${work.key}`;
  if(pendingAdds.has(key)) return pendingAdds.get(key);
  const request=(async()=>{
    // Refresh canonical identity at the moment of the explicit user action.
    // Never trust an old Library snapshot or an ambiguous title-only match.
    const records=await rows(client,'books','id,title,book_authors(author_order,authors(name))');
    const books=records.map(book=>({...book,authors:(book.book_authors || []).sort((a,b)=>(a.author_order??0)-(b.author_order??0)).map(a=>a.authors?.name).filter(Boolean).join(', ')}));
    const matches=books.filter(book=>normaliseIdentity(book.title)===normaliseIdentity(work.title)&&normaliseAuthors(book.authors)===normaliseAuthors(work.authors));
    if(matches.length>1) throw new Error('This title has multiple catalogue records. Choose the correct book through Add book.');
    const canonical=resolveWork({...work,book_id:null},books);
    if(work.book_id&&canonical?.id!==work.book_id) throw new Error('This catalogue identity has changed. Refresh the collection before adding it.');
    if(canonical) return insertCanonicalWishlist(canonical.id,user.id,client);
    let payload=work.add_payload;
    if(!payload || ![payload.isbn13,payload.isbn10].some(isValidIsbn)) {
      const lookup=search || (await import('./library.js')).searchBooks;
      const results=await lookup({query:work.title,author:work.authors});
      payload=results.find(result=>normaliseIdentity(result.title)===normaliseIdentity(work.title)
        && normaliseAuthors(result.authors)===normaliseAuthors(work.authors)
        && [result.isbn13,result.isbn10].some(isValidIsbn));
    }
    if(!payload) throw new Error('An exact source-backed edition could not be verified. Use Add book to choose an edition.');
    // Verify ISBN collisions before invoking the existing atomic, ISBN-locked
    // creation flow. Never overwrite series metadata or attach a guessed edition.
    const isbn13=isValidIsbn(payload.isbn13)?payload.isbn13:null,isbn10=isValidIsbn(payload.isbn10)?payload.isbn10:null;
    const isbn=isbn13 || isbn10;
    const {data:editions,error:editionError}=await client.from('editions').select('book_id').eq(isbn13?'isbn13':'isbn10',isbn);
    if(editionError) throw editionError;
    if(editions?.length) throw new Error('This edition is already catalogued under a different identity. Use Add book to review it.');
    const {data:{user:currentUser},error:currentAuthError}=await client.auth.getUser();
    if(currentAuthError) throw currentAuthError;
    if(currentUser?.id!==user.id) throw new Error('Your signed-in account changed. Refresh before adding this book.');
    const {data,error}=await client.rpc('library_add_selected_result',{p_result:{title:work.title,authors:work.authors.split(', '),isbn13,isbn10,provider:payload.provider || 'Verified catalogue',provider_id:payload.provider_id || null,source_url:payload.source_url || work.source_url},p_status:'Wishlist',p_ownership:'Not Owned'});
    if(error) throw error;
    return data;
  })().finally(()=>pendingAdds.delete(key));
  pendingAdds.set(key,request);
  return request;
}

export async function saveReadingPath(collectionKey,entries,client=supabase) {
  const {data,error}=await client.rpc('save_reading_path',{p_collection_key:collectionKey,p_entries:entries.map(({key,selection,reasoning})=>({work_key:key,selection,reasoning:reasoning || null}))});
  if(error) throw error;
  return data;
}
