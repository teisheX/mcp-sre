create extension if not exists pgcrypto;

create table if not exists public.users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  username text not null unique,
  full_name text not null,
  role text not null default 'viewer' check (role in ('admin', 'sre', 'devops', 'viewer')),
  password_hash text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  last_login timestamptz
);

create index if not exists users_username_idx on public.users (lower(username));
create index if not exists users_email_idx on public.users (lower(email));
