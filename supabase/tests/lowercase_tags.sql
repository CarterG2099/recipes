-- lowercase_tags.sql — checks that a recipe's tags are always kept lower case,
-- trimmed, without blanks and once each, however they are saved, and that
-- upper case can't be stored even with the tidying trigger off.
--
-- Run it in the SQL editor (or via the Supabase MCP execute_sql) as postgres.
-- Everything happens inside one transaction that is rolled back, so it leaves
-- the live data untouched. A passing run is all ok = true.

begin;

create temp table results (name text, ok boolean) on commit drop;

insert into public.recipes (title, tags, created_by)
values ('t-tags', array['Dinner', ' Meal Prep ', '', 'dinner', 'CROCKPOT'], 't-ann@test.invalid');
insert into results select 'a new recipe''s tags are tidied',
    (select tags from public.recipes where title = 't-tags') = array['dinner', 'meal prep', 'crockpot'];

update public.recipes set tags = array['Mexican', 'MEXICAN'] where title = 't-tags';
insert into results select 'a changed recipe''s tags are tidied',
    (select tags from public.recipes where title = 't-tags') = array['mexican'];

update public.recipes set tags = '{}' where title = 't-tags';
insert into results select 'no tags stays no tags',
    (select tags from public.recipes where title = 't-tags') = '{}';

insert into results select 'no live recipe has an upper-case tag',
    not exists (select 1 from public.recipes where tags <> public.tidy_tags(tags));

alter table public.recipes disable trigger recipes_tidy_tags;
do $$
begin
    update public.recipes set tags = array['Dinner'] where title = 't-tags';
    insert into results values ('upper case is refused without the trigger', false);
exception when check_violation then
    insert into results values ('upper case is refused without the trigger', true);
end $$;
alter table public.recipes enable trigger recipes_tidy_tags;

select name, ok from results;
rollback;
