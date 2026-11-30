-- ============================================================
-- FIPL Dashboard - Permit to Work schema
-- Run once in the Supabase SQL Editor. Safe to re-run.
-- ============================================================

create extension if not exists pgcrypto;

-- ============================================================
-- 1. Tables
-- ============================================================

-- Accounts and roles (one row per auth user, filled by trigger)
create table if not exists public.profiles (
  id uuid primary key references auth.users on delete cascade,
  email text not null unique,
  full_name text not null default '',
  role text not null default 'lead' check (role in ('admin','lead','viewer')),
  status text not null default 'pending' check (status in ('pending','approved','disabled')),
  created_at timestamptz not null default now()
);

create table if not exists public.plants (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  sort int not null default 0,
  output_mw numeric,
  gas_supply_mmscfd numeric,
  gas_consumption_mmscfd numeric,
  grid_export_mw numeric,
  shift_charge_engineer text,
  last_lti_date date,
  updated_at timestamptz not null default now()
);

create table if not exists public.units (
  id uuid primary key default gen_random_uuid(),
  plant_id uuid not null references public.plants on delete cascade,
  name text not null,
  sort int not null default 0,
  status text not null default 'In service'
    check (status in ('In service','Standby','Maintenance','Fault','Out of service')),
  fired_hours numeric not null default 0,
  starts int not null default 0,
  next_inspection_date date,
  updated_at timestamptz not null default now(),
  unique (plant_id, name)
);

create table if not exists public.permits (
  id uuid primary key default gen_random_uuid(),
  permit_no text unique,
  plant_id uuid not null references public.plants,
  unit_id uuid references public.units,
  type text not null default 'General work'
    check (type in ('Cold work','Hot work','Work at height','Confined space','Electrical isolation','Excavation','Radiography','General work')),
  title text not null,
  description text not null default '',
  location text not null default '',
  holder_name text not null default '',
  status text not null default 'Requested'
    check (status in ('Requested','Issued','Accepted','Suspended','Closed','Cancelled','Rejected')),
  valid_from timestamptz,
  valid_to timestamptz,
  revalidated_to timestamptz,
  jsa jsonb not null default '[]'::jsonb,
  briefing text,
  created_by uuid references auth.users,
  created_at timestamptz not null default now(),
  issued_by text,
  issued_at timestamptz,
  accepted_at timestamptz,
  closed_by text,
  closed_at timestamptz,
  cancel_reason text,
  updated_at timestamptz not null default now()
);

create table if not exists public.signoffs (
  id uuid primary key default gen_random_uuid(),
  permit_id uuid not null references public.permits on delete cascade,
  stage text not null,
  name text not null,
  role_label text not null default '',
  note text not null default '',
  signed_at timestamptz not null default now()
);

create table if not exists public.isolations (
  id uuid primary key default gen_random_uuid(),
  permit_id uuid references public.permits on delete cascade,
  plant_id uuid references public.plants,
  unit_id uuid references public.units,
  point text not null,
  kind text not null default 'Electrical'
    check (kind in ('Electrical','Mechanical','Process','Instrument','Other')),
  lock_ref text not null default '',
  status text not null default 'Applied' check (status in ('Applied','Verified','Removed')),
  applied_by text,
  applied_at timestamptz,
  verified_by text,
  verified_at timestamptz,
  removed_by text,
  removed_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.gas_tests (
  id uuid primary key default gen_random_uuid(),
  permit_id uuid not null references public.permits on delete cascade,
  plant_id uuid references public.plants,
  tested_at timestamptz not null default now(),
  o2 numeric,
  lel numeric,
  h2s numeric,
  co numeric,
  tester text not null default '',
  passed boolean,
  notes text not null default ''
);

create table if not exists public.gas_limits (
  plant_id uuid primary key references public.plants on delete cascade,
  o2_min numeric not null default 19.5,
  o2_max numeric not null default 23.5,
  lel_max numeric not null default 5,
  h2s_max numeric not null default 10,
  co_max numeric not null default 25
);

create table if not exists public.photos (
  id uuid primary key default gen_random_uuid(),
  permit_id uuid not null references public.permits on delete cascade,
  storage_path text not null,
  caption text not null default '',
  uploaded_by uuid references auth.users,
  created_at timestamptz not null default now()
);

create table if not exists public.events (
  id uuid primary key default gen_random_uuid(),
  permit_id uuid references public.permits on delete cascade,
  plant_id uuid references public.plants,
  kind text not null default 'note',
  message text not null,
  actor text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.safety_events (
  id uuid primary key default gen_random_uuid(),
  plant_id uuid references public.plants,
  kind text not null default 'Near miss'
    check (kind in ('Near miss','Incident','Observation','Good practice')),
  title text not null,
  description text not null default '',
  reported_by text not null default '',
  created_at timestamptz not null default now()
);

-- AI usage log: written only by the "ai" edge function (service role)
create table if not exists public.ai_usage (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  created_at timestamptz not null default now()
);

-- ============================================================
-- 2. Helper functions for the security rules
-- ============================================================

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin' and status = 'approved'
  );
$$;

create or replace function public.is_approved() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and status = 'approved'
  );
$$;

create or replace function public.can_act() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and status = 'approved' and role in ('admin','lead')
  );
$$;

-- ============================================================
-- 3. First account becomes administrator; others wait as Pending
-- ============================================================

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  admins int;
begin
  select count(*) into admins from public.profiles where role = 'admin';
  insert into public.profiles (id, email, full_name, role, status)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data ->> 'full_name', ''),
    case when admins = 0 then 'admin' else 'lead' end,
    case when admins = 0 then 'approved' else 'pending' end
  );
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ============================================================
-- 4. Permit number (AF-2026-0001 style, one sequence per plant)
-- ============================================================

create or replace function public.set_permit_no() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  p text;
  n int;
begin
  if new.permit_no is null or new.permit_no = '' then
    select code into p from public.plants where id = new.plant_id;
    select count(*) + 1 into n from public.permits
      where plant_id = new.plant_id
        and extract(year from created_at) = extract(year from now());
    new.permit_no := p || '-' || to_char(now(), 'YYYY') || '-' || lpad(coalesce(n, 1)::text, 4, '0');
  end if;
  return new;
end $$;

drop trigger if exists permits_numbering on public.permits;
create trigger permits_numbering
  before insert on public.permits
  for each row execute function public.set_permit_no();

-- ============================================================
-- 5. Guard: non-admins may only move status (accept/suspend/resume/hand back)
-- ============================================================

create or replace function public.permits_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  isadmin boolean;
begin
  select public.is_admin() into isadmin;
  if isadmin then return new; end if;

  if (new.title, coalesce(new.description,''), new.plant_id,
      coalesce(new.unit_id::text,''), new.type, coalesce(new.location,''),
      coalesce(new.holder_name,''), coalesce(new.valid_from::text,''),
      coalesce(new.valid_to::text,''), (new.jsa)::text,
      coalesce(new.issued_by,''), coalesce(new.issued_at::text,''),
      coalesce(new.revalidated_to::text,''), coalesce(new.closed_by,''),
      coalesce(new.closed_at::text,''), coalesce(new.cancel_reason,''))
     is distinct from
     (old.title, coalesce(old.description,''), old.plant_id,
      coalesce(old.unit_id::text,''), old.type, coalesce(old.location,''),
      coalesce(old.holder_name,''), coalesce(old.valid_from::text,''),
      coalesce(old.valid_to::text,''), (old.jsa)::text,
      coalesce(old.issued_by,''), coalesce(old.issued_at::text,''),
      coalesce(old.revalidated_to::text,''), coalesce(old.closed_by,''),
      coalesce(old.closed_at::text,''), coalesce(old.cancel_reason,'')) then
    raise exception 'Only administrators can edit permit details.';
  end if;

  if new.status is distinct from old.status then
    if not (
      (new.status in ('Accepted','Suspended')
        and old.status in ('Issued','Accepted','Suspended')
        and not (old.status = 'Suspended' and new.status = 'Suspended'))
      or (new.status = 'Requested' and old.status in ('Issued','Accepted'))
    ) then
      raise exception 'Only administrators can make this status change.';
    end if;
  end if;

  return new;
end $$;

drop trigger if exists permits_role_guard on public.permits;
create trigger permits_role_guard
  before update on public.permits
  for each row execute function public.permits_guard();

-- ============================================================
-- 6. Guard: only administrators can change someone's role or status
-- ============================================================

create or replace function public.profiles_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then
    if new.role is distinct from old.role
       or new.status is distinct from old.status
       or new.email is distinct from old.email then
      raise exception 'Only administrators can change roles or approval.';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists profiles_role_guard on public.profiles;
create trigger profiles_role_guard
  before update on public.profiles
  for each row execute function public.profiles_guard();

-- ============================================================
-- 7. Security rules (RLS)
-- ============================================================

alter table public.profiles enable row level security;
alter table public.plants enable row level security;
alter table public.units enable row level security;
alter table public.permits enable row level security;
alter table public.signoffs enable row level security;
alter table public.isolations enable row level security;
alter table public.gas_tests enable row level security;
alter table public.gas_limits enable row level security;
alter table public.photos enable row level security;
alter table public.events enable row level security;
alter table public.safety_events enable row level security;
alter table public.ai_usage enable row level security;

-- profiles -----------------------------------------------------
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
  using (public.is_approved());

drop policy if exists profiles_update_self on public.profiles;
create policy profiles_update_self on public.profiles for update to authenticated
  using (id = auth.uid() or public.is_admin())
  with check (id = auth.uid() or public.is_admin());

-- plants / units / gas limits ----------------------------------
drop policy if exists plants_select on public.plants;
create policy plants_select on public.plants for select to authenticated
  using (public.is_approved());
drop policy if exists plants_write on public.plants;
create policy plants_write on public.plants for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists units_select on public.units;
create policy units_select on public.units for select to authenticated
  using (public.is_approved());
drop policy if exists units_write on public.units;
create policy units_write on public.units for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists gas_limits_select on public.gas_limits;
create policy gas_limits_select on public.gas_limits for select to authenticated
  using (public.is_approved());
drop policy if exists gas_limits_write on public.gas_limits;
create policy gas_limits_write on public.gas_limits for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- permits ------------------------------------------------------
drop policy if exists permits_select on public.permits;
create policy permits_select on public.permits for select to authenticated
  using (public.is_approved());
drop policy if exists permits_insert on public.permits;
create policy permits_insert on public.permits for insert to authenticated
  with check (public.is_admin());
drop policy if exists permits_update on public.permits;
create policy permits_update on public.permits for update to authenticated
  using (public.is_admin() or (public.can_act() and status in ('Issued','Accepted','Suspended')))
  with check (public.is_admin() or (public.can_act() and status in ('Issued','Accepted','Suspended')));
drop policy if exists permits_delete on public.permits;
create policy permits_delete on public.permits for delete to authenticated
  using (public.is_admin());

-- signoffs -----------------------------------------------------
drop policy if exists signoffs_select on public.signoffs;
create policy signoffs_select on public.signoffs for select to authenticated
  using (public.is_approved());
drop policy if exists signoffs_write on public.signoffs;
create policy signoffs_write on public.signoffs for all to authenticated
  using (public.can_act()) with check (public.can_act());

-- isolations ---------------------------------------------------
drop policy if exists isolations_select on public.isolations;
create policy isolations_select on public.isolations for select to authenticated
  using (public.is_approved());
drop policy if exists isolations_write on public.isolations;
create policy isolations_write on public.isolations for all to authenticated
  using (public.can_act()) with check (public.can_act());

-- gas tests ----------------------------------------------------
drop policy if exists gas_tests_select on public.gas_tests;
create policy gas_tests_select on public.gas_tests for select to authenticated
  using (public.is_approved());
drop policy if exists gas_tests_insert on public.gas_tests;
create policy gas_tests_insert on public.gas_tests for insert to authenticated
  with check (public.can_act());
drop policy if exists gas_tests_update on public.gas_tests;
create policy gas_tests_update on public.gas_tests for update to authenticated
  using (public.can_act()) with check (public.can_act());
drop policy if exists gas_tests_delete on public.gas_tests;
create policy gas_tests_delete on public.gas_tests for delete to authenticated
  using (public.is_admin());

-- photos -------------------------------------------------------
drop policy if exists photos_select on public.photos;
create policy photos_select on public.photos for select to authenticated
  using (public.is_approved());
drop policy if exists photos_insert on public.photos;
create policy photos_insert on public.photos for insert to authenticated
  with check (public.can_act());
drop policy if exists photos_update on public.photos;
create policy photos_update on public.photos for update to authenticated
  using (public.can_act()) with check (public.can_act());
drop policy if exists photos_delete on public.photos;
create policy photos_delete on public.photos for delete to authenticated
  using (public.is_admin() or uploaded_by = auth.uid());

-- events -------------------------------------------------------
drop policy if exists events_select on public.events;
create policy events_select on public.events for select to authenticated
  using (public.is_approved());
drop policy if exists events_insert on public.events;
create policy events_insert on public.events for insert to authenticated
  with check (public.is_approved());
drop policy if exists events_delete on public.events;
create policy events_delete on public.events for delete to authenticated
  using (public.is_admin());

-- safety events ------------------------------------------------
drop policy if exists safety_select on public.safety_events;
create policy safety_select on public.safety_events for select to authenticated
  using (public.is_approved());
drop policy if exists safety_insert on public.safety_events;
create policy safety_insert on public.safety_events for insert to authenticated
  with check (public.can_act());
drop policy if exists safety_update on public.safety_events;
create policy safety_update on public.safety_events for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists safety_delete on public.safety_events;
create policy safety_delete on public.safety_events for delete to authenticated
  using (public.is_admin());

-- ai usage: no client access; the edge function uses the service role
drop policy if exists ai_usage_select on public.ai_usage;
create policy ai_usage_select on public.ai_usage for select to authenticated
  using (false);

-- ============================================================
-- 8. Private photo bucket
-- ============================================================

insert into storage.buckets (id, name, public)
values ('photos', 'photos', false)
on conflict (id) do nothing;

drop policy if exists photos_bucket_read on storage.objects;
create policy photos_bucket_read on storage.objects for select to authenticated
  using (bucket_id = 'photos' and public.is_approved());

drop policy if exists photos_bucket_insert on storage.objects;
create policy photos_bucket_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and public.can_act());

drop policy if exists photos_bucket_delete on storage.objects;
create policy photos_bucket_delete on storage.objects for delete to authenticated
  using (bucket_id = 'photos' and (public.is_admin() or owner = auth.uid()));

-- ============================================================
-- 9. Live updates
-- ============================================================

alter publication supabase_realtime add table public.plants;
alter publication supabase_realtime add table public.units;
alter publication supabase_realtime add table public.permits;
alter publication supabase_realtime add table public.signoffs;
alter publication supabase_realtime add table public.isolations;
alter publication supabase_realtime add table public.gas_tests;
alter publication supabase_realtime add table public.photos;
alter publication supabase_realtime add table public.events;
alter publication supabase_realtime add table public.safety_events;
alter publication supabase_realtime add table public.profiles;

-- ============================================================
-- 10. Seed the three plants, their units and default gas limits
-- ============================================================

insert into public.plants (code, name, sort) values
  ('AF', 'Afam I', 1),
  ('OM', 'Omoku', 2),
  ('TA', 'Trans Amadi', 3);

insert into public.units (plant_id, name, sort)
select id, u.name, u.sort
from public.plants
join (values
  ('AF','GT1',1),('AF','GT2',2),('AF','GT3',3),('AF','GT4',4),('AF','ST1',5),
  ('OM','GT1',1),('OM','GT2',2),('OM','GT3',3),
  ('TA','GT1',1),('TA','GT2',2)
) as u(code, name, sort) on u.code = plants.code;

insert into public.gas_limits (plant_id)
select id from public.plants on conflict (plant_id) do nothing;
