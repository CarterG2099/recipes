-- Recipes schema. Run once in the Supabase SQL editor of the recipes project.
--
-- Access model: there is no app server. The browser talks to Supabase directly
-- with the anon key. Recipes are publicly readable (RLS select policy); writes
-- are allowed only for authenticated users whose email is in allowed_emails,
-- enforced by RLS write policies via is_editor(). The allowed_emails table is
-- itself unreadable from the client (RLS, no policies) and is consulted only
-- through the SECURITY DEFINER is_editor() function.

create table if not exists public.recipes (
    id                bigint generated always as identity primary key,
    title             text not null,
    description       text,
    ingredients       jsonb not null default '[]'::jsonb,   -- array of strings
    instructions      jsonb not null default '[]'::jsonb,   -- array of strings (steps)
    prep_time_minutes integer,
    cook_time_minutes integer,
    servings          text,
    tags              text[] not null default '{}',
    source_url        text,
    image_urls        text[] not null default '{}',         -- photos of the recipe/card (Supabase Storage)
    is_favorite       boolean not null default false,        -- shared "family favorites"
    notes             text,                                  -- family notes/tweaks
    created_by        text,
    created_at        timestamptz not null default now(),
    updated_at        timestamptz not null default now()
);

-- Migration for pre-existing databases: single image_url → image_urls array.
alter table public.recipes add column if not exists image_urls text[] not null default '{}';
do $$
begin
    if exists (select 1 from information_schema.columns
               where table_schema = 'public' and table_name = 'recipes' and column_name = 'image_url') then
        update public.recipes set image_urls = array[image_url]
            where image_url is not null and image_urls = '{}';
        alter table public.recipes drop column image_url;
    end if;
end $$;

create index if not exists recipes_updated_at_idx on public.recipes (updated_at desc);

-- Keep updated_at current on every update.
create or replace function public.set_updated_at()
returns trigger language plpgsql
set search_path = '' as $$
begin
    new.updated_at = now();
    return new;
end;
$$;

drop trigger if exists recipes_set_updated_at on public.recipes;
create trigger recipes_set_updated_at
    before update on public.recipes
    for each row execute function public.set_updated_at();

-- Tags are lower case whoever saves them (the site, the connector, Plates), so
-- "Dinner" and "dinner" can't become two tags. Also trimmed, blanks dropped,
-- and repeats kept once, in the order given.
create or replace function public.tidy_tags(t text[])
returns text[] language sql immutable
set search_path = '' as $$
    select coalesce(array_agg(tag order by first), '{}')
    from (select lower(btrim(x)) as tag, min(n) as first
          from unnest(t) with ordinality as u(x, n)
          where btrim(x) <> ''
          group by lower(btrim(x))) s;
$$;

create or replace function public.recipes_tidy_tags()
returns trigger language plpgsql
set search_path = '' as $$
begin
    new.tags = public.tidy_tags(new.tags);
    return new;
end;
$$;

-- Existing tags, once; not counted as an edit, so the recently-changed order stays.
do $$
begin
    if exists (select 1 from public.recipes where tags <> public.tidy_tags(tags)) then
        alter table public.recipes disable trigger recipes_set_updated_at;
        update public.recipes set tags = public.tidy_tags(tags) where tags <> public.tidy_tags(tags);
        alter table public.recipes enable trigger recipes_set_updated_at;
    end if;
end $$;

drop trigger if exists recipes_tidy_tags on public.recipes;
create trigger recipes_tidy_tags
    before insert or update on public.recipes
    for each row execute function public.recipes_tidy_tags();

-- Backstop if the trigger is ever dropped.
alter table public.recipes drop constraint if exists recipes_tags_lower_check;
alter table public.recipes add constraint recipes_tags_lower_check
    check (array_to_string(tags, chr(1)) = lower(array_to_string(tags, chr(1))));

alter table public.recipes enable row level security;

-- Public read for anon + authenticated.
drop policy if exists recipes_public_read on public.recipes;
create policy recipes_public_read on public.recipes
    for select to anon, authenticated using (true);

-- Editor/admin allowlist. Admins (is_admin) can also manage this list from the
-- in-app Admin page; everyone in the table is an editor.
create table if not exists public.allowed_emails (
    email    text primary key,
    is_admin boolean not null default false
);
alter table public.allowed_emails enable row level security;

-- Editors with the same household label share their recipes: each can edit and
-- delete the others' (see can_edit()). Null means no household.
alter table public.allowed_emails add column if not exists household text;

-- Seed admins (also editors).
insert into public.allowed_emails (email, is_admin) values
    ('cgividen20@gmail.com', true),
    ('mgividen@gmail.com', true)
    on conflict (email) do update set is_admin = true;

-- is_editor() / is_admin(): true when the logged-in email is allowlisted (and, for
-- is_admin, flagged admin). SECURITY DEFINER so they read allowed_emails despite
-- RLS. The frontend calls them to decide what controls to show; the policies below
-- use them as the real boundary. Defined before the policies that reference them.
create or replace function public.is_editor()
returns boolean
language sql
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.allowed_emails
    where lower(email) = lower(coalesce(auth.email(), ''))
  );
$$;
revoke all on function public.is_editor() from public;
grant execute on function public.is_editor() to authenticated;

create or replace function public.is_admin()
returns boolean
language sql
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.allowed_emails
    where lower(email) = lower(coalesce(auth.email(), '')) and is_admin
  );
$$;
revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to authenticated;

-- my_household(): emails sharing the logged-in user's household, their own
-- included; empty when they have none. The frontend uses it to show Edit on a
-- household member's recipe (docs/js/access.js mirrors can_edit()).
create or replace function public.my_household()
returns setof text
language sql
security definer
set search_path = ''
as $$
  select lower(them.email)
  from public.allowed_emails me
  join public.allowed_emails them on them.household = me.household
  where lower(me.email) = lower(coalesce(auth.email(), ''));
$$;
revoke all on function public.my_household() from public, anon;
grant execute on function public.my_household() to authenticated;

-- can_edit(owner): whether the logged-in user may modify a recipe whose
-- created_by is `owner` — admins anything, others their own recipes and their
-- household's. Callers still require is_editor() separately.
create or replace function public.can_edit(owner text)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select public.is_admin()
      or (coalesce(owner, '') <> '' and lower(owner) = lower(coalesce(auth.email(), '')))
      or lower(coalesce(owner, '')) in (select public.my_household());
$$;
revoke all on function public.can_edit(text) from public, anon;
grant execute on function public.can_edit(text) to authenticated;

-- Any editor can (un)favorite any recipe — favorites are a shared family list, so
-- this bypasses the owner-only update policy via SECURITY DEFINER.
create or replace function public.set_favorite(rid bigint, val boolean)
returns void language sql security definer set search_path = '' as $$
  update public.recipes set is_favorite = val
  where id = rid and public.is_editor();
$$;
revoke all on function public.set_favorite(bigint, boolean) from public;
grant execute on function public.set_favorite(bigint, boolean) to authenticated;

-- Admins manage the allowlist directly (RLS-gated). is_editor()/is_admin() are
-- SECURITY DEFINER so they bypass these policies and keep working.
drop policy if exists allowed_emails_admin_select on public.allowed_emails;
create policy allowed_emails_admin_select on public.allowed_emails
    for select to authenticated using (public.is_admin());
drop policy if exists allowed_emails_admin_insert on public.allowed_emails;
create policy allowed_emails_admin_insert on public.allowed_emails
    for insert to authenticated with check (public.is_admin());
drop policy if exists allowed_emails_admin_update on public.allowed_emails;
create policy allowed_emails_admin_update on public.allowed_emails
    for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists allowed_emails_admin_delete on public.allowed_emails;
create policy allowed_emails_admin_delete on public.allowed_emails
    for delete to authenticated using (public.is_admin());

-- What to call each editor ("Mom", "Carter"), set on the Admin page.
alter table public.allowed_emails add column if not exists display_name text;

-- editor_name(who): the name to show for the editor with email `who`, for the
-- recipe page's "Added by". Editors only: recipe pages are public, and the
-- allowlist (and so everyone's email) is not. Falls back to the email itself
-- when no name is set or `who` is no longer on the list.
create or replace function public.editor_name(who text)
returns text
language sql
security definer
set search_path = ''
as $$
  select case when public.is_editor() then coalesce(
    (select nullif(trim(display_name), '') from public.allowed_emails where lower(email) = lower(who)),
    who)
  end;
$$;
revoke all on function public.editor_name(text) from public, anon;
grant execute on function public.editor_name(text) to authenticated;

-- Write policies: admins may modify any recipe; non-admin editors only ones they
-- or their household created (can_edit()). Inserts must stamp created_by as the
-- creator themselves (admins exempt) so ownership can't be spoofed.
drop policy if exists recipes_editor_insert on public.recipes;
create policy recipes_editor_insert on public.recipes
    for insert to authenticated with check (
        public.is_admin()
        or (public.is_editor() and lower(coalesce(created_by, '')) = lower(coalesce(auth.email(), '')))
    );

drop policy if exists recipes_editor_update on public.recipes;
create policy recipes_editor_update on public.recipes
    for update to authenticated
    using (public.is_editor() and public.can_edit(created_by))
    with check (public.is_editor() and public.can_edit(created_by));

drop policy if exists recipes_editor_delete on public.recipes;
create policy recipes_editor_delete on public.recipes
    for delete to authenticated
    using (public.is_editor() and public.can_edit(created_by));

-- ── Image storage ──────────────────────────────────────────────────────────
-- Public bucket for recipe/card photos. Anyone can view; only allowlisted
-- editors can upload/replace/remove (same is_editor() gate as recipes).
insert into storage.buckets (id, name, public)
values ('recipe-images', 'recipe-images', true)
on conflict (id) do nothing;

-- No SELECT policy: a public bucket serves object URLs directly, and omitting
-- the policy prevents clients from listing every file in the bucket.

drop policy if exists "recipe images editor insert" on storage.objects;
create policy "recipe images editor insert" on storage.objects
  for insert to authenticated with check (bucket_id = 'recipe-images' and public.is_editor());

drop policy if exists "recipe images editor update" on storage.objects;
create policy "recipe images editor update" on storage.objects
  for update to authenticated using (bucket_id = 'recipe-images' and public.is_editor());

drop policy if exists "recipe images editor delete" on storage.objects;
create policy "recipe images editor delete" on storage.objects
  for delete to authenticated using (bucket_id = 'recipe-images' and public.is_editor());

-- ── Nutrition ──────────────────────────────────────────────────────────────
-- Per serving. Additive and nullable, so nothing changes for a recipe nobody
-- has estimated. No new policies: these are columns on recipes, and
-- recipes_editor_update already governs them.
--
-- servings_count is separate from `servings` because that one is free text
-- ("4", "18", but nothing stops "4-6 servings"); dividing needs a number.
-- nutrition_source records how the numbers got there — the Gemini estimator, a
-- person, or Plates adding the ingredients up with USDA's figures
-- ('ingredients', written by plates.set_recipe_nutrition, or by Calculate when
-- every line was found) or Calculate looking most lines up and the AI
-- estimating the rest ('lookup') — and editing an estimated or worked-out value
-- flips it to manual.
alter table public.recipes
  add column if not exists servings_count       numeric,
  add column if not exists calories             numeric,
  add column if not exists protein_g            numeric,
  add column if not exists carbs_g              numeric,
  add column if not exists fat_g                numeric,
  add column if not exists fiber_g              numeric,
  add column if not exists sodium_mg            numeric,
  add column if not exists nutrition_source     text
    check (nutrition_source is null or nutrition_source in ('gemini','manual')),
  add column if not exists nutrition_updated_at timestamptz;
alter table public.recipes drop constraint if exists recipes_nutrition_source_check;
alter table public.recipes add constraint recipes_nutrition_source_check
  check (nutrition_source is null or nutrition_source in ('gemini', 'manual', 'ingredients', 'lookup'));

-- Numbers worked out from the old ingredients are wrong for the new ones, and
-- Plates logs from them. So an update that changes the ingredients without
-- writing new numbers clears them, whoever makes it (the site, the connector).
-- New numbers in the same update (Calculate, Re-estimate, typed in) are kept.
-- Plates works 'ingredients' numbers out again by itself when it is next
-- opened, which it does for any source but 'manual'. servings_count stays.
create or replace function public.recipes_clear_stale_nutrition()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.ingredients is distinct from old.ingredients
     and new.calories  is not distinct from old.calories
     and new.protein_g is not distinct from old.protein_g
     and new.carbs_g   is not distinct from old.carbs_g
     and new.fat_g     is not distinct from old.fat_g
     and new.fiber_g   is not distinct from old.fiber_g
     and new.sodium_mg is not distinct from old.sodium_mg
     and (old.calories is not null or old.protein_g is not null or old.carbs_g is not null
          or old.fat_g is not null or old.fiber_g is not null or old.sodium_mg is not null) then
    new.calories := null;
    new.protein_g := null;
    new.carbs_g := null;
    new.fat_g := null;
    new.fiber_g := null;
    new.sodium_mg := null;
    new.nutrition_source := null;
    new.nutrition_updated_at := now();
  end if;
  return new;
end;
$$;
drop trigger if exists recipes_clear_stale_nutrition on public.recipes;
create trigger recipes_clear_stale_nutrition before update of ingredients on public.recipes
  for each row execute function public.recipes_clear_stale_nutrition();

-- The rest of the label, per serving, from Calculate when Plates' add-up
-- (measures.js workOut) worked out every line: serving_grams one serving's raw
-- weight in grams, label_nutrients the figures past the six above
-- (saturated_fat_g, sugars_g, calcium_mg...; a figure is null when a line's
-- food didn't report it). Both null when the AI estimated any line.
alter table public.recipes add column if not exists serving_grams numeric;
alter table public.recipes add column if not exists label_nutrients jsonb;
alter table public.recipes drop constraint if exists recipes_label_nutrients_check;
alter table public.recipes add constraint recipes_label_nutrients_check
  check (label_nutrients is null or jsonb_typeof(label_nutrients) = 'object');

-- Kept true whoever saves (the site, the connector, Plates), unless the same
-- update gives new ones: new ingredients make them wrong, so they go; new
-- servings alone share the same food out differently, so they are scaled, as
-- the connector scales the nutrition.
create or replace function public.recipes_keep_serving_label()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  ratio numeric;
begin
  if new.serving_grams is distinct from old.serving_grams
     or new.label_nutrients is distinct from old.label_nutrients then
    return new;
  end if;
  if new.ingredients is distinct from old.ingredients then
    new.serving_grams := null;
    new.label_nutrients := null;
  elsif new.servings_count is distinct from old.servings_count then
    ratio := case when old.servings_count > 0 and new.servings_count > 0
      then old.servings_count / new.servings_count end;
    new.serving_grams := round(old.serving_grams * ratio);
    new.label_nutrients := case when ratio is not null then
      (select jsonb_object_agg(key, case when jsonb_typeof(value) = 'number'
                                         then to_jsonb(round((value::text)::numeric * ratio, 1))
                                         else value end)
       from jsonb_each(old.label_nutrients)) end;
  end if;
  return new;
end;
$$;
drop trigger if exists recipes_keep_serving_label on public.recipes;
create trigger recipes_keep_serving_label before update of ingredients, servings_count on public.recipes
  for each row execute function public.recipes_keep_serving_label();

-- ── Prices and receipts ────────────────────────────────────────────────────
-- Grocery prices for costing recipes, kept per "price book": a household
-- shares one ('household:<label>'), someone without a household has their own
-- (their email). Filled from receipts: read-receipt reads screenshots into a
-- receipts row of proposed changes, and the person approves them on the
-- Prices page. Receipt images are never stored.
create or replace function public.my_price_book()
returns text
language sql
security definer
set search_path = ''
as $$
  select case when me.household is not null then 'household:' || me.household else lower(me.email) end
  from public.allowed_emails me
  where lower(me.email) = lower(coalesce(auth.email(), ''));
$$;
revoke all on function public.my_price_book() from public, anon;
grant execute on function public.my_price_book() to authenticated;

create table if not exists public.prices (
    id         bigint generated always as identity primary key,
    book       text not null default public.my_price_book(),
    name       text not null check (btrim(name) <> ''),   -- "Great Value Black Beans"
    size       text,                                     -- "15 oz can", "per lb"
    price      numeric(10,2) not null check (price >= 0),
    store      text not null default 'Walmart',
    seen_on    date not null default current_date,       -- date of the receipt it came from
    created_by text default auth.email(),
    updated_at timestamptz not null default now()
);
-- One row per item and size, or per food it is linked to: see prices_book_item_food_idx below.
drop trigger if exists prices_set_updated_at on public.prices;
create trigger prices_set_updated_at before update on public.prices
    for each row execute function public.set_updated_at();
alter table public.prices enable row level security;

create table if not exists public.receipts (
    id           bigint generated always as identity primary key,
    book         text not null default public.my_price_book(),
    store        text not null default 'Walmart',
    purchased_on date,
    -- [{ name, size, qty, price, match_id }] as read; approved on the Prices page
    items        jsonb not null default '[]'::jsonb,
    status       text not null default 'review' check (status in ('review', 'done', 'discarded')),
    created_by   text default auth.email(),
    created_at   timestamptz not null default now()
);
alter table public.receipts enable row level security;

-- Editors see and change only their own price book.
drop policy if exists prices_book on public.prices;
create policy prices_book on public.prices for all to authenticated
    using (public.is_editor() and book = public.my_price_book())
    with check (public.is_editor() and book = public.my_price_book());
drop policy if exists receipts_book on public.receipts;
create policy receipts_book on public.receipts for all to authenticated
    using (public.is_editor() and book = public.my_price_book())
    with check (public.is_editor() and book = public.my_price_book());

-- ── Bulk add review ────────────────────────────────────────────────────────
-- Bulk add saves each recipe as soon as it is read, before anyone has checked
-- it; needs_review marks those until an editor saves them from the edit form
-- or marks them reviewed. recipes_editor_update already governs it.
alter table public.recipes
  add column if not exists needs_review boolean not null default false;

-- ── Ingredient items ───────────────────────────────────────────────────────
-- Each line of `ingredients`, read into { qty, unit, size, name, staple } by
-- docs/js/ingredients.js when a recipe is saved, so Plates can build shopping
-- lists without asking an AI to split the text. One entry per line, same
-- order; null for a line that isn't an ingredient ("For the sauce:") or that
-- couldn't be read. Null for the whole column until a recipe is parsed. The
-- text array stays the source for display, scaling and search.
alter table public.recipes
  add column if not exists ingredient_items jsonb;

-- ── Recipe costs ───────────────────────────────────────────────────────────
-- What each ingredient line costs is worked out on the recipe page
-- (docs/js/costs.js), from the recipe owner's price book and the shared food
-- measures, each time it is shown, so it is never out of date and nothing
-- about it is stored on the recipe. A price is linked to a food by
-- ingredient_key, the food's name as Plates keys it (lower case, trimmed,
-- spaces collapsed: "chicken breast"); a price without one is matched to
-- ingredients by name.
alter table public.prices add column if not exists ingredient_key text;
create index if not exists prices_book_food_idx on public.prices (book, ingredient_key);

-- Costs were first stored on each recipe and kept up to date by triggers.
drop trigger if exists recipes_fill_costs on public.recipes;
drop trigger if exists prices_refresh_costs on public.prices;
drop function if exists public.recipes_fill_costs();
drop function if exists public.prices_refresh_costs();
drop function if exists public.recipe_costs(jsonb, jsonb, text);
drop function if exists public.match_price(text, text);
drop function if exists public.ingredient_cost(jsonb, numeric, text);
drop function if exists public.produce_grams(text);
drop function if exists public.package_measure(text);
drop function if exists public.cost_measure(numeric, text);
alter table public.recipes
  drop column if exists price_picks,
  drop column if exists ingredient_costs,
  drop column if exists cost_total;

-- The price book a recipe is costed from: its owner's, the same rule as
-- my_price_book() (a household shares one).
create or replace function public.price_book_of(owner text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select case when household is not null then 'household:' || household else lower(email) end
       from public.allowed_emails where lower(email) = lower(owner)),
    lower(owner));
$$;
-- Only recipe_prices() calls it; called directly it would tell anyone signed in
-- whether an email is on the list, and its household.
revoke all on function public.price_book_of(text) from public, anon, authenticated;

-- The prices a recipe is costed from: its owner's price book, for whoever may
-- edit the recipe (so an admin sees another family's costs too). `own` says
-- whether that book is the caller's, the only one they may change. Anyone
-- else gets no prices.
create or replace function public.recipe_prices(rid bigint)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'own', public.price_book_of(r.created_by) = public.my_price_book(),
    'prices', coalesce((
      select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'size', p.size, 'price', p.price,
                                          'seen_on', p.seen_on, 'ingredient_key', p.ingredient_key,
                                          'store', p.store, 'source', p.source, 'checked_on', p.checked_on)
                       order by p.name)
        from public.prices p where p.book = public.price_book_of(r.created_by)), '[]'::jsonb))
  from public.recipes r
  where r.id = rid and public.is_editor() and public.can_edit(r.created_by);
$$;
revoke all on function public.recipe_prices(bigint) from public, anon;
grant execute on function public.recipe_prices(bigint) to authenticated;

-- ── Cookbooks ──────────────────────────────────────────────────────────────
-- Cookbook PDFs kept for every editor to open on any device, apart from the
-- recipe list. Each book's `recipes` is the list Gemini found in it
-- ([{ title, page }], page being the page's place in the PDF), filled a few
-- pages at a time; read_through is the last page looked at, so a stopped read
-- picks up where it left off. A recipe is only added to `recipes` when an
-- editor picks it and saves the draft. Books are bought copies, so nothing here
-- is public: the bucket is private and only editors can read either.
create table if not exists public.cookbooks (
    id           uuid primary key,
    title        text not null,
    file_path    text not null,
    page_count   int not null check (page_count > 0),
    read_through int not null default 0,
    recipes      jsonb not null default '[]'::jsonb,
    created_by   text default auth.email(),
    created_at   timestamptz not null default now()
);
alter table public.cookbooks enable row level security;

drop policy if exists cookbooks_editors on public.cookbooks;
create policy cookbooks_editors on public.cookbooks for all to authenticated
    using (public.is_editor())
    with check (public.is_editor());

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('cookbooks', 'cookbooks', false, 52428800, array['application/pdf', 'image/jpeg'])
on conflict (id) do nothing;
-- Small copies of the books' photos are JPEGs.
update storage.buckets set allowed_mime_types = array['application/pdf', 'image/jpeg'] where id = 'cookbooks';

drop policy if exists "cookbooks editor read" on storage.objects;
create policy "cookbooks editor read" on storage.objects
  for select to authenticated using (bucket_id = 'cookbooks' and public.is_editor());

-- Only a book (<id>.pdf), one of its pages waiting to be read (<id>/p/<n>.pdf)
-- or the small copy of a page's photo (<id>/t/<n>.jpg). Pages once went under
-- <id>/pages/, some as big as the whole book, and an old copy of the page
-- still open somewhere must not carry on storing them.
create or replace function public.cookbook_file_ok(name text)
returns boolean language sql immutable set search_path = '' as $$
    select name ~ '^[0-9a-f-]{36}\.pdf$' or name ~ '^[0-9a-f-]{36}/p/[0-9]+\.pdf$'
        or name ~ '^[0-9a-f-]{36}/t/[0-9]+\.jpg$';
$$;

drop policy if exists "cookbooks editor insert" on storage.objects;
create policy "cookbooks editor insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'cookbooks' and public.is_editor() and public.cookbook_file_ok(name));

drop policy if exists "cookbooks editor delete" on storage.objects;
create policy "cookbooks editor delete" on storage.objects
  for delete to authenticated using (bucket_id = 'cookbooks' and public.is_editor());

-- ── Reading cookbooks in the background ────────────────────────────────────
-- Finding a book's recipes runs on the server, so it carries on after the page
-- is closed. The browser cuts the book into one-page PDFs, each with only what
-- that page shows, at cookbooks/<book id>/p/<n>.pdf (a page still over 8 MB is
-- skipped and noted) and queues them as chunks of a few pages, each starting on the last page of the chunk before it, so a recipe whose
-- title ends one chunk is seen with the rest of it. Every 2 minutes, while any
-- chunk is waiting, pg_cron calls the read-cookbooks function, which reads the
-- next chunk with Gemini, adds what it found to the book, and deletes the
-- chunk and the page files nothing else needs.
--
-- To stay inside Gemini's free tier, reader_usage counts the reads each day
-- and the function stops at its daily cap; when Gemini says it's out of quota
-- the reader pauses for an hour. Pages that can't be read after a few tries
-- are noted in cookbooks.skipped ([{ from, to }]) and the reader moves on.
alter table public.cookbooks add column if not exists skipped jsonb not null default '[]'::jsonb;

-- The pages with a photo of their own, each kept small at <id>/t/<n>.jpg to
-- show beside its recipes. Null until the browser has looked for them.
alter table public.cookbooks add column if not exists photo_pages int[];

create table if not exists public.cookbook_chunks (
    id          bigint generated always as identity primary key,
    cookbook_id uuid not null references public.cookbooks (id) on delete cascade,
    from_page   int not null check (from_page > 0),
    to_page     int not null,
    tries       int not null default 0,
    claimed_at  timestamptz,
    created_at  timestamptz not null default now(),
    check (to_page >= from_page),
    unique (cookbook_id, from_page)
);
alter table public.cookbook_chunks enable row level security;

drop policy if exists cookbook_chunks_editors on public.cookbook_chunks;
create policy cookbook_chunks_editors on public.cookbook_chunks for all to authenticated
    using (public.is_editor())
    with check (public.is_editor());

-- Page files are uploaded with upsert, so a chunking cut short can redo a page.
drop policy if exists "cookbooks editor update" on storage.objects;
create policy "cookbooks editor update" on storage.objects
  for update to authenticated using (bucket_id = 'cookbooks' and public.is_editor())
  with check (bucket_id = 'cookbooks' and public.is_editor() and public.cookbook_file_ok(name));

-- Server only: RLS on and no policies, so only the service role reaches it.
create table if not exists public.reader_usage (
    day          date primary key default current_date,
    reads        int not null default 0,
    paused_until timestamptz
);
alter table public.reader_usage enable row level security;

-- Counts one read against today's cap; false when the cap is reached or the
-- reader is paused.
create or replace function public.reader_take_read(cap int)
returns boolean language plpgsql set search_path = '' as $$
declare taken boolean;
begin
    insert into public.reader_usage (day) values (current_date) on conflict do nothing;
    update public.reader_usage set reads = reads + 1
     where day = current_date and reads < cap
       and not exists (select 1 from public.reader_usage p where p.paused_until > now())
    returning true into taken;
    return coalesce(taken, false);
end $$;

create or replace function public.reader_pause(minutes int)
returns void language sql set search_path = '' as $$
    insert into public.reader_usage (day, paused_until) values (current_date, now() + make_interval(mins => minutes))
    on conflict (day) do update set paused_until = excluded.paused_until;
$$;

-- The next chunk to read: the oldest book's first chunk, unless a read of it
-- started in the last 3 minutes (a read gives up well before then).
create or replace function public.reader_claim()
returns setof public.cookbook_chunks language sql set search_path = '' as $$
    with next as (
        select c.id from public.cookbook_chunks c
          join public.cookbooks b on b.id = c.cookbook_id
         where not exists (select 1 from public.cookbook_chunks e
                            where e.cookbook_id = c.cookbook_id and e.from_page < c.from_page)
           and (c.claimed_at is null or c.claimed_at < now() - interval '3 minutes')
         order by b.created_at, c.from_page
         limit 1
           for update of c skip locked)
    update public.cookbook_chunks c set claimed_at = now()
      from next where c.id = next.id
    returning c.*;
$$;

-- The token pg_cron sends so only it can start a read. Made here and never
-- leaves the database except in that request.
create schema if not exists private;
create table if not exists private.reader_token (token text not null);
insert into private.reader_token (token)
select replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
 where not exists (select 1 from private.reader_token);

create or replace function public.reader_token_ok(t text)
returns boolean language sql security definer set search_path = '' as $$
    select exists (select 1 from private.reader_token where token = t);
$$;

revoke all on function public.reader_take_read(int), public.reader_pause(int), public.reader_claim(),
    public.reader_token_ok(text) from public, anon, authenticated;
grant execute on function public.reader_take_read(int), public.reader_pause(int), public.reader_claim(),
    public.reader_token_ok(text) to service_role;

select cron.schedule('read-cookbooks', '*/2 * * * *', $cron$
    select net.http_post(
        url := 'https://hyxttezhchkihuubyprb.supabase.co/functions/v1/read-cookbooks',
        headers := jsonb_build_object('Content-Type', 'application/json',
                                      'x-reader-token', (select token from private.reader_token)),
        body := '{}'::jsonb,
        timeout_milliseconds := 150000)
     where exists (select 1 from public.cookbook_chunks)
$cron$);

-- ── Looking up Walmart prices ──────────────────────────────────────────────
-- The price-lookup function finds a price for each ingredient of a price
-- book's recipes that hasn't had one looked up, one food at a time, from
-- SerpApi's Walmart search at the book's own store (free plan: 250 searches a
-- month; see lookup.js for how it stays inside that).

-- 'serpapi' once a price has been looked up there. Null for receipts,
-- estimates and prices typed in.
alter table public.prices add column if not exists source text;

-- One product can be the price of two foods ("vanilla", "vanilla extract"), as
-- a row for each. The triggers below keep such rows at one price.
drop index if exists public.prices_book_item_idx;
create unique index if not exists prices_book_item_food_idx on public.prices
    (book, lower(name), lower(coalesce(size, '')), coalesce(ingredient_key, ''));

create or replace function public.prices_one_unlinked()
returns trigger language plpgsql set search_path = '' as $$
begin
    if tg_op = 'INSERT' then
        if new.ingredient_key is null and exists (
            select 1 from public.prices p where p.book = new.book and lower(p.name) = lower(new.name)
               and lower(coalesce(p.size, '')) = lower(coalesce(new.size, ''))) then
            raise unique_violation using message = 'duplicate price: that item and size is already in this book';
        end if;
    elsif new.ingredient_key is null and old.ingredient_key is not null then
        -- Unlinking a row whose product already has an unlinked one leaves just this one.
        delete from public.prices p where p.book = new.book and lower(p.name) = lower(new.name)
           and lower(coalesce(p.size, '')) = lower(coalesce(new.size, ''))
           and p.ingredient_key is null and p.id <> new.id;
    end if;
    return new;
end $$;
drop trigger if exists prices_one_unlinked on public.prices;
create trigger prices_one_unlinked before insert or update on public.prices
    for each row execute function public.prices_one_unlinked();

create or replace function public.prices_same_product()
returns trigger language plpgsql set search_path = '' as $$
begin
    update public.prices p set price = new.price, store = new.store, seen_on = new.seen_on, source = new.source
     where p.book = new.book and p.id <> new.id and lower(p.name) = lower(new.name)
       and lower(coalesce(p.size, '')) = lower(coalesce(new.size, ''))
       and (p.price, p.store, p.seen_on, p.source) is distinct from (new.price, new.store, new.seen_on, new.source);
    return null;
end $$;
drop trigger if exists prices_same_product on public.prices;
create trigger prices_same_product after insert or update of price, store, seen_on, source on public.prices
    for each row execute function public.prices_same_product();

-- The books prices are looked up for, and the Walmart store each shops at.
-- Filled in by hand; not in this file, since the repo is public.
-- Both tables are server only: RLS on and no policies.
create table if not exists public.price_lookup_books (
    book         text primary key,
    store_id     text not null,
    paused_until timestamptz
);
alter table public.price_lookup_books enable row level security;

create table if not exists public.price_lookups (
    book           text not null references public.price_lookup_books (book) on delete cascade,
    ingredient_key text not null,
    -- 'looking' until it is settled; 'none' when nothing at the store fits
    status         text not null default 'looking' check (status in ('looking', 'found', 'none')),
    tries          int not null default 0,
    looked_at      timestamptz not null default now(),
    note           text,
    primary key (book, ingredient_key)
);
alter table public.price_lookups enable row level security;

-- Each book looks prices up at Walmart (store_id, through SerpApi) and, once
-- it has a Smith's picked (kroger_location, through Kroger's API), there too.
-- price_lookup_shops() is that list; everything below works per shop, and a
-- food keeps one looked-up price per store.
alter table public.price_lookup_books add column if not exists kroger_location text;
alter table public.price_lookup_books add column if not exists kroger_store_name text;
alter table public.price_lookups add column if not exists store text not null default 'Walmart';
alter table public.price_lookups drop constraint if exists price_lookups_pkey;
alter table public.price_lookups add primary key (book, store, ingredient_key);
alter table public.prices add column if not exists checked_on date;
alter table public.price_lookup_books add column if not exists refresh_paused_until timestamptz;

drop function if exists public.price_lookup_foods();
drop function if exists public.price_lookup_waiting();
drop function if exists public.price_lookup_claim();
drop function if exists public.price_lookup_save(text, text, text, text, numeric);
drop function if exists public.price_refresh_due();
drop function if exists public.price_refresh_claim();
drop function if exists public.price_refresh_save(text, text, text, numeric);

-- Each shop pauses on its own: paused_until and refresh_paused_until are
-- Walmart's, the smiths_ ones Smith's.
alter table public.price_lookup_books add column if not exists smiths_paused_until timestamptz;
alter table public.price_lookup_books add column if not exists smiths_refresh_paused_until timestamptz;

create or replace function public.price_lookup_shops()
returns table (book text, store text, store_id text, source text, paused_until timestamptz, refresh_paused_until timestamptz)
language sql stable security definer set search_path = '' as $$
    select book, 'Walmart', store_id, 'serpapi', paused_until, refresh_paused_until from public.price_lookup_books
    union all
    select book, 'Smith''s', kroger_location, 'kroger', smiths_paused_until, smiths_refresh_paused_until
      from public.price_lookup_books where kroger_location is not null;
$$;

-- The non-staple foods of each book's recipes, a row per line and shop.
create or replace function public.price_lookup_foods()
returns table (book text, store text, store_id text, recipe_id bigint, line text, food text)
language sql stable security definer set search_path = '' as $$
    select s.book, s.store, s.store_id, r.id, r.ingredients ->> (i.n - 1)::int,
           lower(btrim(regexp_replace(i.item ->> 'name', '\s+', ' ', 'g')))
      from public.price_lookup_shops() s
      join public.recipes r on public.price_book_of(r.created_by) = s.book
     cross join lateral jsonb_array_elements(
            case when jsonb_typeof(r.ingredient_items) = 'array' then r.ingredient_items else '[]'::jsonb end
          ) with ordinality as i(item, n)
     where (s.paused_until is null or s.paused_until < now())
       and jsonb_typeof(i.item) = 'object'
       and coalesce((i.item ->> 'staple')::boolean, false) = false;
$$;

-- Foods still to look up at one of `p_stores`: in the book's recipes, not a
-- staple, not settled there, not tried in the last 10 minutes nor 3 times
-- already, and not already linked to a price looked up there. `lines` is how
-- the recipes word them.
-- A food's key with words that mean the same food made alike, as costs.js
-- sameFoodKey does: fat-free, non-fat and skim are nonfat; 2% milk is
-- reduced-fat milk and 1% milk low-fat milk. A price under one wording
-- serves the other, so it isn't looked up twice.
create or replace function public.food_canon(k text)
returns text language sql immutable set search_path = '' as $$
    select btrim(regexp_replace(
        regexp_replace(regexp_replace(
        regexp_replace(regexp_replace(
        regexp_replace(regexp_replace(lower(coalesce(k, '')),
            '\yskim milk\y', 'nonfat milk', 'g'),
            '\y(fat[- ]?free|non[- ]?fat)\y', 'nonfat', 'g'),
            '\ylow[- ]fat\y', 'low-fat', 'g'),
            '\yreduced[- ]fat\y', 'reduced-fat', 'g'),
            '(^|\s)2% milk\y', '\1reduced-fat milk', 'g'),
            '(^|\s)1% milk\y', '\1low-fat milk', 'g'),
        '\s+', ' ', 'g'));
$$;

create or replace function public.price_lookup_waiting(p_stores text[])
returns table (book text, store text, store_id text, ingredient_key text, lines jsonb)
language sql stable security definer set search_path = '' as $$
    select f.book, f.store, f.store_id, f.food, jsonb_agg(distinct f.line) filter (where f.line is not null)
      from public.price_lookup_foods() f
     where f.food <> '' and f.store = any(p_stores)
       and not exists (select 1 from public.price_lookups l
                        where l.book = f.book and l.store = f.store and l.ingredient_key = f.food
                          and (l.status <> 'looking' or l.tries >= 3 or l.looked_at > now() - interval '10 minutes'))
       and not exists (select 1 from public.prices p
                        where p.book = f.book and public.food_canon(p.ingredient_key) = public.food_canon(f.food) and p.store = f.store
                          and p.source in ('serpapi', 'kroger'))
     group by f.book, f.store, f.store_id, f.food
     -- Foods with no price at all go first, so a newly added or renamed
     -- ingredient is priced in minutes rather than behind a backlog.
     order by exists (select 1 from public.prices p where p.book = f.book and public.food_canon(p.ingredient_key) = public.food_canon(f.food)),
              min(f.recipe_id), f.food, f.store;
$$;

-- The next food, marked as being looked up, with the real product already
-- chosen for it at that store, if there is one.
create or replace function public.price_lookup_claim(p_stores text[])
returns table (book text, store text, store_id text, ingredient_key text, lines jsonb, product_name text, product_size text)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare w record;
begin
    select * into w from public.price_lookup_waiting(p_stores) limit 1;
    if not found then return; end if;
    insert into public.price_lookups as l (book, store, ingredient_key, tries) values (w.book, w.store, w.ingredient_key, 1)
    on conflict (book, store, ingredient_key) do update set tries = l.tries + 1, looked_at = now();
    return query
        select w.book, w.store, w.store_id, w.ingredient_key, w.lines, p.name, p.size
          from (select 1) one
          left join lateral (
            select name, size from public.prices
             where book = w.book and ingredient_key = w.ingredient_key and store = w.store
             order by seen_on desc, id desc limit 1) p on true;
end $$;

-- Saves what was found as the food's price at that store: over the product
-- already chosen for it there, else the same item and size, else a new row.
create or replace function public.price_lookup_save(p_book text, p_store text, p_food text, p_name text, p_size text, p_price numeric)
returns void language plpgsql security definer set search_path = '' as $$
declare
    target bigint;
    src text := case when p_store = 'Walmart' then 'serpapi' else 'kroger' end;
begin
    select id into target from public.prices
     where book = p_book and store = p_store and ingredient_key = p_food
     order by (lower(name) = lower(p_name) and lower(coalesce(size, '')) = lower(p_size)) desc, seen_on desc, id desc limit 1;
    if target is null then
        select id into target from public.prices
         where book = p_book and store = p_store and lower(name) = lower(p_name) and lower(coalesce(size, '')) = lower(p_size)
           and (ingredient_key is null or ingredient_key = p_food)
         order by ingredient_key nulls last limit 1;
    end if;
    -- Another price there for it, or a guess, gives way to what was found.
    update public.prices set ingredient_key = null
     where book = p_book and store in (p_store, 'Estimate') and ingredient_key = p_food and id is distinct from target;
    if target is null then
        insert into public.prices (book, name, size, price, store, source, ingredient_key, created_by)
        values (p_book, p_name, p_size, p_price, p_store, src, p_food, null);
    else
        update public.prices set name = p_name, size = p_size, price = p_price, store = p_store,
               source = src, seen_on = current_date, ingredient_key = p_food
         where id = target;
    end if;
    -- The same product on its own, such as from a receipt, is now this row.
    delete from public.prices where book = p_book and store = p_store and ingredient_key is null
       and lower(name) = lower(p_name) and lower(coalesce(size, '')) = lower(p_size);
    update public.price_lookups set status = 'found', looked_at = now(), note = p_name
     where book = p_book and store = p_store and ingredient_key = p_food;
end $$;

-- Refreshing: a looked-up price over 30 days old is checked again, as long as a
-- recipe still uses it. Books at the same shop share a product's search.
-- checked_on is when that was last tried, so a product that has gone from the
-- store keeps its old price and isn't searched for again for 10 days.
create or replace function public.price_refresh_due(p_stores text[])
returns table (store text, store_id text, name text, size text)
language sql stable security definer set search_path = '' as $$
    select s.store, s.store_id, min(p.name), min(p.size)
      from public.price_lookup_shops() s
      join public.prices p on p.book = s.book and p.store = s.store and p.source = s.source
     where s.store = any(p_stores)
       and p.seen_on < current_date - 30
       and (p.checked_on is null or p.checked_on < current_date - 10)
       and (s.refresh_paused_until is null or s.refresh_paused_until < now())
       and (p.book, p.store, p.ingredient_key) in (select f.book, f.store, f.food from public.price_lookup_foods() f)
     group by s.store, s.store_id, lower(p.name), lower(coalesce(p.size, ''))
     order by min(p.seen_on), lower(min(p.name));
$$;

create or replace function public.price_refresh_claim(p_stores text[])
returns table (store text, store_id text, name text, size text)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare d record;
begin
    select * into d from public.price_refresh_due(p_stores) limit 1;
    if not found then return; end if;
    update public.prices p set checked_on = current_date
      from public.price_lookup_shops() s
     where s.book = p.book and s.store = d.store and s.store_id = d.store_id and p.store = d.store
       and lower(p.name) = lower(d.name) and lower(coalesce(p.size, '')) = lower(coalesce(d.size, ''));
    return query select d.store, d.store_id, d.name, d.size;
end $$;

create or replace function public.price_refresh_save(p_store text, p_store_id text, p_name text, p_size text, p_price numeric)
returns void language sql security definer set search_path = '' as $$
    update public.prices p set price = p_price, seen_on = current_date
      from public.price_lookup_shops() s
     where s.book = p.book and s.store = p_store and s.store_id = p_store_id
       and p.store = p_store and p.source = s.source
       and lower(p.name) = lower(p_name) and lower(coalesce(p.size, '')) = lower(coalesce(p_size, ''));
$$;

-- The signed-in editor's store, for the connector's own lookups; null when
-- their book has none.
create or replace function public.my_walmart_store()
returns text language sql stable security definer set search_path = '' as $$
    select store_id from public.price_lookup_books where book = public.my_price_book() and public.is_editor();
$$;
revoke all on function public.my_walmart_store() from public, anon;
grant execute on function public.my_walmart_store() to authenticated;

revoke all on function public.price_lookup_shops(), public.price_lookup_foods(), public.price_lookup_waiting(text[]),
    public.price_lookup_claim(text[]), public.price_lookup_save(text, text, text, text, text, numeric),
    public.price_refresh_due(text[]), public.price_refresh_claim(text[]),
    public.price_refresh_save(text, text, text, text, numeric) from public, anon, authenticated;
grant execute on function public.price_lookup_shops(), public.price_lookup_foods(), public.price_lookup_waiting(text[]),
    public.price_lookup_claim(text[]), public.price_lookup_save(text, text, text, text, text, numeric),
    public.price_refresh_due(text[]), public.price_refresh_claim(text[]),
    public.price_refresh_save(text, text, text, text, numeric) to service_role;

-- Every minute, a few foods or refreshes each time; the function keeps Walmart
-- to one every other minute, so at most 30 SerpApi searches an hour (it allows 50).
select cron.schedule('price-lookup', '* * * * *', $cron$
    select net.http_post(
        url := 'https://hyxttezhchkihuubyprb.supabase.co/functions/v1/price-lookup',
        headers := jsonb_build_object('Content-Type', 'application/json',
                                      'x-reader-token', (select token from private.reader_token)),
        body := '{}'::jsonb,
        timeout_milliseconds := 150000)
     where exists (select 1 from public.price_lookup_waiting(array['Walmart', 'Smith''s']))
        or exists (select 1 from public.price_refresh_due(array['Walmart', 'Smith''s']))
$cron$);

-- ── Shopping list ──────────────────────────────────────────────────────────
-- One list per price book, so a household shares it: anyone in it adds
-- recipes, ticks things off and sees the other's ticks. The lines themselves
-- are worked out on the page from the recipes on the list (docs/js/shopping.js),
-- so nothing about an ingredient is stored here except:
--   shopping_list_recipes — which recipes, and how many batches of each
--   shopping_list_items   — what was ticked off, things added by hand
--                           ('extra:<name>'), and staples someone is out of
--                           ('pantry:<food>'); `item` names the line.
create table if not exists public.shopping_list_recipes (
    id        bigint generated always as identity primary key,
    book      text not null default public.my_price_book(),
    recipe_id bigint not null references public.recipes(id) on delete cascade,
    times     numeric(5,2) not null default 1 check (times > 0 and times <= 20),
    added_by  text default auth.email(),
    added_at  timestamptz not null default now(),
    unique (book, recipe_id)
);
alter table public.shopping_list_recipes enable row level security;

create table if not exists public.shopping_list_items (
    id         bigint generated always as identity primary key,
    book       text not null default public.my_price_book(),
    item       text not null check (btrim(item) <> ''),
    name       text,
    checked    boolean not null default false,
    added_by   text default auth.email(),
    updated_at timestamptz not null default now(),
    unique (book, item)
);
drop trigger if exists shopping_list_items_set_updated_at on public.shopping_list_items;
create trigger shopping_list_items_set_updated_at before update on public.shopping_list_items
    for each row execute function public.set_updated_at();
alter table public.shopping_list_items enable row level security;

-- Editors see and change only their own book's list, as with prices.
drop policy if exists shopping_list_recipes_book on public.shopping_list_recipes;
create policy shopping_list_recipes_book on public.shopping_list_recipes for all to authenticated
    using (public.is_editor() and book = public.my_price_book())
    with check (public.is_editor() and book = public.my_price_book());
drop policy if exists shopping_list_items_book on public.shopping_list_items;
create policy shopping_list_items_book on public.shopping_list_items for all to authenticated
    using (public.is_editor() and book = public.my_price_book())
    with check (public.is_editor() and book = public.my_price_book());
revoke all on public.shopping_list_recipes, public.shopping_list_items from anon;

-- ---------------------------------------------------------------------------
-- What the Prices page and Settings say about looking prices up: the store a
-- book shops at (its name, filled in by hand like store_id) and how many
-- SerpApi searches are left this month, which price-lookup saves each run.
-- Both server only; my_price_lookup() hands an editor their own book's.
alter table public.price_lookup_books add column if not exists store_name text;

create table if not exists public.price_lookup_status (
    id            boolean primary key default true check (id),
    searches_left int,
    checked_at    timestamptz
);
alter table public.price_lookup_status enable row level security;

-- How the household shops, in its own words ("Great Value when Walmart has
-- it; milk by the gallon"), for price-lookup's picker to follow.
alter table public.price_lookup_books add column if not exists shop_notes text;

create or replace function public.set_shop_notes(p text)
returns void language sql security definer set search_path = '' as $$
    update public.price_lookup_books set shop_notes = nullif(btrim(left(coalesce(p, ''), 1000)), '')
     where book = public.my_price_book() and public.is_editor();
$$;
revoke all on function public.set_shop_notes(text) from public, anon;
grant execute on function public.set_shop_notes(text) to authenticated;

create or replace function public.my_price_lookup()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'store', b.store_name,
    'smiths', b.kroger_store_name,
    'searches_left', s.searches_left,
    'checked_at', s.checked_at,
    'notes', b.shop_notes)
  from public.price_lookup_books b
  left join public.price_lookup_status s on s.id
  where public.is_editor() and b.book = public.my_price_book();
$$;
revoke all on function public.my_price_lookup() from public, anon;
grant execute on function public.my_price_lookup() to authenticated;

-- ---------------------------------------------------------------------------
-- Stores on the shopping list. A household names its stores (Walmart,
-- Costco), and each food remembers which one it's bought at and whether
-- they usually have it, so the next list sorts itself. `food` is the line's
-- food key (measures.js ingredientKey), or 'extra:<name>' for one added by
-- hand. These outlive "Start a new list"; shopping_list_items does not.
create table if not exists public.shopping_stores (
    id       bigint generated always as identity primary key,
    book     text not null default public.my_price_book(),
    name     text not null check (btrim(name) <> ''),
    added_at timestamptz not null default now(),
    unique (book, name)
);
-- Stores show in `position` order, which the list page sets when they're moved.
alter table public.shopping_stores add column if not exists position int not null default 0;
alter table public.shopping_stores enable row level security;

create table if not exists public.shopping_foods (
    id           bigint generated always as identity primary key,
    book         text not null default public.my_price_book(),
    food         text not null check (btrim(food) <> ''),
    store        text,
    usually_have boolean not null default false,
    updated_at   timestamptz not null default now(),
    unique (book, food)
);
drop trigger if exists shopping_foods_set_updated_at on public.shopping_foods;
create trigger shopping_foods_set_updated_at before update on public.shopping_foods
    for each row execute function public.set_updated_at();
alter table public.shopping_foods enable row level security;

drop policy if exists shopping_stores_book on public.shopping_stores;
create policy shopping_stores_book on public.shopping_stores for all to authenticated
    using (public.is_editor() and book = public.my_price_book())
    with check (public.is_editor() and book = public.my_price_book());
drop policy if exists shopping_foods_book on public.shopping_foods;
create policy shopping_foods_book on public.shopping_foods for all to authenticated
    using (public.is_editor() and book = public.my_price_book())
    with check (public.is_editor() and book = public.my_price_book());
revoke all on public.shopping_stores, public.shopping_foods from anon;

-- ── Kitchen notes ──────────────────────────────────────────────────────────
-- General cooking guidance not tied to one recipe ("Protein in baking"), shown
-- on /notes.html: titled sections of short tips, one tip per array element, in
-- `position` order. Readable by everyone, like the recipes; any editor may add,
-- change, reorder or remove them.
create table if not exists public.kitchen_notes (
    id         bigint generated always as identity primary key,
    title      text not null check (length(btrim(title)) between 1 and 200),
    tips       text[] not null default '{}' check (cardinality(tips) <= 100),
    position   integer not null default 0,
    created_by text,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);
drop trigger if exists kitchen_notes_set_updated_at on public.kitchen_notes;
create trigger kitchen_notes_set_updated_at before update on public.kitchen_notes
    for each row execute function public.set_updated_at();
alter table public.kitchen_notes enable row level security;
drop policy if exists kitchen_notes_public_read on public.kitchen_notes;
create policy kitchen_notes_public_read on public.kitchen_notes
    for select to anon, authenticated using (true);
drop policy if exists kitchen_notes_editor_insert on public.kitchen_notes;
create policy kitchen_notes_editor_insert on public.kitchen_notes
    for insert to authenticated with check (public.is_editor());
drop policy if exists kitchen_notes_editor_update on public.kitchen_notes;
create policy kitchen_notes_editor_update on public.kitchen_notes
    for update to authenticated using (public.is_editor()) with check (public.is_editor());
drop policy if exists kitchen_notes_editor_delete on public.kitchen_notes;
create policy kitchen_notes_editor_delete on public.kitchen_notes
    for delete to authenticated using (public.is_editor());
