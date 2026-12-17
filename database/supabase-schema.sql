create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text unique,
  username text unique not null,
  full_name text not null,
  role text not null default 'viewer' check (role in ('admin', 'sre', 'devops', 'viewer')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own"
on public.profiles
for select
to authenticated
using (auth.uid() = id);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own"
on public.profiles
for update
to authenticated
using (auth.uid() = id)
with check (auth.uid() = id);

-- Após criar o usuário em Authentication > Users, insira o perfil trocando o UUID:
-- insert into public.profiles (id, email, username, full_name, role)
-- values ('UUID_DO_USUARIO_AUTH', 'admin@empresa.com', 'admin', 'Administrador', 'admin');
