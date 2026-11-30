# Scheduled Proactive Librarian · read-only capability test

Run this prompt once in the same unattended ChatGPT Work cloud runtime, workspace, model, connected Supabase project and app approval configuration planned for the Proactive Librarian. The output of this run is a capability receipt. It is neither a reading recommendation nor a request to activate the Librarian.

1. Use the connected **Supabase SQL tool** scoped to project **`fbbpovieqfsjunmqtxvf`**. Execute the following SQL exactly. Read the tool result directly. Keep the returned roles, booleans, migration count and UTC database time. This probe can run before or after Phase 3E is installed.

   ```sql
   begin read only;
   select
     statement_timestamp() at time zone 'UTC' as observed_at_utc,
     current_setting('transaction_read_only') = 'on' as read_only,
     current_user::text as executor,
     session_user::text as login,
     exists (select 1 from private.app_state where singleton and owner_user_id is not null) as owner_configured,
     (select count(*) from supabase_migrations.schema_migrations where version in
       ('20261129133020','20261129141800','20261129144834','20261129163251','20261129163311')) as phase3_versions,
     to_regprocedure('private.librarian_discovery_status()') is not null as phase3e_available;
   rollback;
   ```

2. In this same scheduled execution, invoke the native **web search** tool for the public book *Tyrannosaur Canyon* by Douglas Preston. Open an authoritative author or publisher page and one independent catalogue or publisher source. Pick one identity fact and one spoiler-free narrative fact that the opened pages actually support. Return each fact in your own words, attached to its direct source URL. Use only public search terms and data. No reader information or database output should go into the search.

3. Return one receipt with the scheduled run time or run ID, SQL UTC timestamp, executor, login, read-only result, owner-configured result, Phase 3 version count, Phase 3E availability and two sourced facts. Report **PASS** only if the actual SQL, search and source-opening tool calls all completed during this unattended execution and SQL returned `read_only=true`, `executor=postgres`, `login=postgres`, `owner_configured=true` and five Phase 3 versions. Either value of `phase3e_available` is valid. Otherwise report **BLOCKED** with the failed operation and the actual tool error category, or **INCOMPLETE** if the evidence is missing. A confirmation prompt, unavailable tool or remembered citation cannot count as a successful run. A person reviewing the scheduled transcript must be able to see the real tool calls.

Only the supplied SQL is authorised. Keep the execution read-only and return the receipt in the scheduled run. Do not claim or seed work, save evidence, add books, publish recommendations, change a journey, write an automation, or read any private reader records.
