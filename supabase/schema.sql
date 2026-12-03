
create extension if not exists pgcrypto;

-- CUSTOMER PROFILES
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text,
  phone text,
  email text,
  role text not null default 'customer'
    check (role in ('customer','admin')),
  created_at timestamptz default now()
);

-- LIVESTOCK PROJECTS
create table public.projects (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text,
  minimum_amount numeric(12,2) not null,
  terms_summary text,
  terms_confirmed boolean default false,
  is_open boolean default false,
  created_at timestamptz default now()
);

-- CUSTOMER APPLICATIONS
create table public.applications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id),
  project_id uuid references public.projects(id),
  amount numeric(12,2) not null,
  status text default 'submitted',
  created_at timestamptz default now()
);

-- PAYMENT RECORDS
create table public.payments (
  id uuid primary key default gen_random_uuid(),
  application_id uuid references public.applications(id),
  user_id uuid references public.profiles(id),
  amount numeric(12,2) not null,
  reference text unique not null,
  status text default 'initialized',
  created_at timestamptz default now()
);

-- WITHDRAWAL REQUESTS
create table public.withdrawal_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id),
  amount numeric(12,2) not null,
  status text default 'pending',
  created_at timestamptz default now()
);

-- CUSTOMER NOTIFICATION LOGS
create table public.notification_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id),
  phone text,
  message text,
  status text default 'queued',
  created_at timestamptz default now()
);

-- AUTOMATIC CUSTOMER PROFILE CREATION
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles
    (id, full_name, phone, email)
  values (
    new.id,
    new.raw_user_meta_data->>'full_name',
    new.raw_user_meta_data->>'phone',
    new.email
  );
  return new;
end;
$$;

create trigger on_auth_user_created
after insert on auth.users
for each row execute procedure public.handle_new_user();

-- ADMIN CHECK
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin'
  );
$$;

-- ENABLE ROW LEVEL SECURITY
alter table public.profiles enable row level security;
alter table public.projects enable row level security;
alter table public.applications enable row level security;
alter table public.payments enable row level security;
alter table public.withdrawal_requests enable row level security;
alter table public.notification_logs enable row level security;

-- PROFILE ACCESS
create policy "Read own profile or admin"
on public.profiles for select
using (id = auth.uid() or public.is_admin());

-- PROJECT ACCESS
create policy "Read open projects"
on public.projects for select
using (is_open = true or public.is_admin());

create policy "Admin manages projects"
on public.projects for all
using (public.is_admin())
with check (public.is_admin());

-- APPLICATION ACCESS
create policy "Read own applications"
on public.applications for select
using (user_id = auth.uid() or public.is_admin());

create policy "Submit own applications"
on public.applications for insert
with check (user_id = auth.uid());

create policy "Admin updates applications"
on public.applications for update
using (public.is_admin())
with check (public.is_admin());

-- PAYMENT ACCESS
create policy "Read own payments"
on public.payments for select
using (user_id = auth.uid() or public.is_admin());

-- WITHDRAWAL ACCESS
create policy "Read own withdrawal requests"
on public.withdrawal_requests for select
using (user_id = auth.uid() or public.is_admin());

create policy "Submit own withdrawal requests"
on public.withdrawal_requests for insert
with check (user_id = auth.uid());

create policy "Admin updates withdrawal requests"
on public.withdrawal_requests for update
using (public.is_admin())
with check (public.is_admin());

-- NOTIFICATION ACCESS
create policy "Admin reads notifications"
on public.notification_logs for select
using (public.is_admin());

-- After creating your own account, promote it to admin
-- from the Supabase SQL Editor using:
-- update public.profiles
-- set role = 'admin'
-- where email = 'YOUR_ADMIN_EMAIL';
