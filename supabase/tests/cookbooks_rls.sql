-- cookbooks_rls.sql — checks the cookbooks table and bucket policies against real RLS.
--
-- Run it in the SQL editor (or via the Supabase MCP execute_sql) as postgres.
-- Everything happens inside one transaction that is rolled back, with made-up
-- @test.invalid people, so it leaves the live data untouched. The last SELECT
-- lists every case; a passing run is all ok = true.

begin;

insert into public.allowed_emails (email, is_admin, household) values
    ('t-ann@test.invalid', false, 't-house'),
    ('t-dee@test.invalid', false, 't-other');

create temp table results (name text, ok boolean) on commit drop;
grant insert, select on results to authenticated, anon;

-- Ann, an editor, adds a book; it is hers by the column default.
select set_config('request.jwt.claims', '{"email":"t-ann@test.invalid","role":"authenticated"}', true);
set local role authenticated;
insert into public.cookbooks (id, title, file_path, page_count)
    values ('00000000-0000-4000-8000-00000000c001', 't-High Protein', 't-book.pdf', 23);
insert into results select 'editor sees the book she added', count(*) = 1 from public.cookbooks where title = 't-High Protein';
insert into results select 'the book is marked as hers',
    (select created_by from public.cookbooks where title = 't-High Protein') = 't-ann@test.invalid';
reset role;

-- Dee, an editor in another household, sees and changes it too: books are for every editor.
select set_config('request.jwt.claims', '{"email":"t-dee@test.invalid","role":"authenticated"}', true);
set local role authenticated;
insert into results select 'another editor sees the book', count(*) = 1 from public.cookbooks where title = 't-High Protein';
with u as (update public.cookbooks set read_through = 10 where title = 't-High Protein' returning 1)
insert into results select 'another editor can save what was found', count(*) = 1 from u;
reset role;

-- The book's file, so the bucket policies have something to hide.
insert into storage.objects (bucket_id, name) values ('cookbooks', 't-book.pdf');
select set_config('request.jwt.claims', '{"email":"t-dee@test.invalid","role":"authenticated"}', true);
set local role authenticated;
insert into results select 'an editor sees the cookbook file', count(*) = 1 from storage.objects where name = 't-book.pdf';
reset role;

-- Someone signed in but not on the list sees nothing and cannot add.
select set_config('request.jwt.claims', '{"email":"t-stranger@test.invalid","role":"authenticated"}', true);
set local role authenticated;
insert into results select 'non-editor sees no books', count(*) = 0 from public.cookbooks;
with u as (update public.cookbooks set title = 'x' returning 1)
insert into results select 'non-editor cannot change a book', count(*) = 0 from u;
with d as (delete from public.cookbooks returning 1)
insert into results select 'non-editor cannot delete a book', count(*) = 0 from d;
do $$
begin
    insert into public.cookbooks (id, title, file_path, page_count)
        values ('00000000-0000-4000-8000-00000000c002', 't-sneaky', 't-s.pdf', 1);
    insert into results values ('non-editor cannot add a book', false);
exception when insufficient_privilege then
    insert into results values ('non-editor cannot add a book', true);
end $$;
insert into results select 'non-editor sees no cookbook files', count(*) = 0 from storage.objects where name = 't-book.pdf';
reset role;

-- Signed-out visitors see nothing.
select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
insert into results select 'signed out sees no books', count(*) = 0 from public.cookbooks;
insert into results select 'signed out sees no cookbook files', count(*) = 0 from storage.objects where name = 't-book.pdf';
reset role;

insert into results select 'the bucket is private and takes only PDFs up to 50 MB',
    (select not public and file_size_limit = 52428800 and allowed_mime_types = array['application/pdf']
       from storage.buckets where id = 'cookbooks');

select name, ok from results;
rollback;
