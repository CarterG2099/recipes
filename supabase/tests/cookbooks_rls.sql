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
grant insert, select on results to authenticated, anon, service_role;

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

insert into results select 'the bucket is private and takes only PDFs and JPEG photos, up to 50 MB',
    (select not public and file_size_limit = 52428800 and allowed_mime_types = array['application/pdf', 'image/jpeg']
       from storage.buckets where id = 'cookbooks');

-- Background reading: editors queue chunks; nobody but the service role reads
-- the day's count or the token, or runs the reader's functions.
select set_config('request.jwt.claims', '{"email":"t-ann@test.invalid","role":"authenticated"}', true);
set local role authenticated;
insert into public.cookbook_chunks (cookbook_id, from_page, to_page)
    values ('00000000-0000-4000-8000-00000000c001', 1, 5), ('00000000-0000-4000-8000-00000000c001', 5, 9);
insert into results select 'editor queues and sees chunks', count(*) = 2 from public.cookbook_chunks
    where cookbook_id = '00000000-0000-4000-8000-00000000c001';
insert into results select 'editor sees no reader counts', count(*) = 0 from public.reader_usage;
do $$
begin
    perform public.reader_claim();
    insert into results values ('editor cannot claim a chunk', false);
exception when insufficient_privilege then
    insert into results values ('editor cannot claim a chunk', true);
end $$;
do $$
begin
    perform public.reader_token_ok('x');
    insert into results values ('editor cannot check the reader token', false);
exception when insufficient_privilege then
    insert into results values ('editor cannot check the reader token', true);
end $$;
do $$
begin
    perform token from private.reader_token;
    insert into results values ('editor cannot read the reader token', false);
exception when insufficient_privilege then
    insert into results values ('editor cannot read the reader token', true);
end $$;
reset role;

select set_config('request.jwt.claims', '{"email":"t-nobody@test.invalid","role":"authenticated"}', true);
set local role authenticated;
insert into results select 'non-editor sees no chunks', count(*) = 0 from public.cookbook_chunks;
do $$
begin
    insert into public.cookbook_chunks (cookbook_id, from_page, to_page)
        values ('00000000-0000-4000-8000-00000000c001', 9, 12);
    insert into results values ('non-editor cannot queue a chunk', false);
exception when insufficient_privilege then
    insert into results values ('non-editor cannot queue a chunk', true);
end $$;
reset role;

select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
insert into results select 'signed out sees no chunks', count(*) = 0 from public.cookbook_chunks;
do $$
begin
    perform public.reader_take_read(200);
    insert into results values ('signed out cannot use a read', false);
exception when insufficient_privilege then
    insert into results values ('signed out cannot use a read', true);
end $$;
reset role;

-- The service role reads the first chunk of the oldest book, one read at a time.
select set_config('t.token', (select token from private.reader_token), true);
set local role service_role;
insert into results select 'claim takes the first chunk',
    (select from_page from public.reader_claim() where cookbook_id = '00000000-0000-4000-8000-00000000c001') = 1;
insert into results select 'a chunk being read is not handed out again, nor the one after it',
    not exists (select 1 from public.reader_claim() where cookbook_id = '00000000-0000-4000-8000-00000000c001');
insert into results select 'the token check turns away a wrong token', not public.reader_token_ok('wrong');
insert into results select 'the token check knows the real one',
    public.reader_token_ok(current_setting('t.token'));
reset role;
delete from public.reader_usage where day = current_date;
set local role service_role;
insert into results select 'reads are counted up to the cap',
    public.reader_take_read(2) and public.reader_take_read(2) and not public.reader_take_read(2);
reset role;
delete from public.reader_usage where day = current_date;
set local role service_role;
select public.reader_pause(60);
insert into results select 'a paused reader takes no reads', not public.reader_take_read(200);
reset role;

-- Deleting a book takes its chunks with it.
delete from public.cookbooks where id = '00000000-0000-4000-8000-00000000c001';
insert into results select 'chunks go with their book', count(*) = 0 from public.cookbook_chunks
    where cookbook_id = '00000000-0000-4000-8000-00000000c001';

insert into results select 'books, their pages and their photos may be stored, and nothing else',
    public.cookbook_file_ok('0b6c2a5e-1f3d-4c8a-9e7b-2d4f6a8c0e12.pdf')
    and public.cookbook_file_ok('0b6c2a5e-1f3d-4c8a-9e7b-2d4f6a8c0e12/p/17.pdf')
    and not public.cookbook_file_ok('0b6c2a5e-1f3d-4c8a-9e7b-2d4f6a8c0e12/pages/17.pdf')
    and not public.cookbook_file_ok('0b6c2a5e-1f3d-4c8a-9e7b-2d4f6a8c0e12/p/17.pdf.exe')
    and not public.cookbook_file_ok('notes.pdf')
    and not public.cookbook_file_ok('0b6c2a5e-1f3d-4c8a-9e7b-2d4f6a8c0e12/p/x.pdf')
    and public.cookbook_file_ok('0b6c2a5e-1f3d-4c8a-9e7b-2d4f6a8c0e12/t/17.jpg')
    and not public.cookbook_file_ok('0b6c2a5e-1f3d-4c8a-9e7b-2d4f6a8c0e12/t/17.png')
    and not public.cookbook_file_ok('0b6c2a5e-1f3d-4c8a-9e7b-2d4f6a8c0e12/17.jpg');
insert into results select 'uploads and replacements both use that rule',
    (select count(*) = 2 from pg_policies where schemaname = 'storage' and tablename = 'objects'
        and policyname in ('cookbooks editor insert', 'cookbooks editor update')
        and with_check like '%cookbook_file_ok(name)%');

insert into results select 'the reader runs every 2 minutes, only while chunks wait',
    (select schedule = '*/2 * * * *' and command like '%where exists (select 1 from public.cookbook_chunks)%' and active
       from cron.job where jobname = 'read-cookbooks');

select name, ok from results;
rollback;
