-- Av. de Mayo: cash-safe deposits are not sales or expenses.
create table public.mayo_safe_closures (
  id bigint generated always as identity primary key,
  terminal text not null check (length(terminal) between 1 and 100),
  opened_at timestamptz not null,
  closed_at timestamptz not null check (closed_at > opened_at),
  operator text not null check (length(operator) between 1 and 200),
  source_message_id text not null unique check (length(source_message_id) between 1 and 200),
  created_at timestamptz not null default now(),
  unique (terminal, opened_at)
);
create table public.mayo_safe_deposits (
  id bigint generated always as identity primary key,
  closure_id bigint not null references public.mayo_safe_closures(id),
  occurred_at timestamptz not null,
  amount numeric(14,2) not null check (amount > 0),
  concept text not null check (length(trim(concept)) between 1 and 300),
  created_at timestamptz not null default now(),
  unique (closure_id, occurred_at, amount, concept)
);
create index mayo_safe_deposits_occurred_at on public.mayo_safe_deposits (occurred_at);
create table public.mayo_safe_counts (
  id bigint generated always as identity primary key,
  counted_at timestamptz not null unique,
  counted_amount numeric(14,2) not null check (counted_amount >= 0),
  withdrawn_amount numeric(14,2) not null check (withdrawn_amount >= 0 and withdrawn_amount <= counted_amount),
  notes text not null default '' check (length(notes) <= 1000),
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  check (created_by is not null or (counted_amount = 0 and withdrawn_amount = 0))
);
-- The verified opening balance is seeded privately, never in source control.
create unique index mayo_safe_one_opening on public.mayo_safe_counts ((created_by is null)) where created_by is null;

-- Append only, prevent a stale or concurrent count from replacing a newer physical balance.
create function public.mayo_safe_check_count_order() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(92061229::bigint);
  if new.created_by is not null and not exists (select 1 from public.mayo_safe_counts where created_by is null) then
    raise exception 'Primero se debe registrar el saldo inicial.';
  end if;
  if new.counted_at > now() or exists (
    select 1 from public.mayo_safe_counts where counted_at >= new.counted_at
  ) then
    raise exception 'El arqueo debe ser posterior al último registrado y no puede estar en el futuro.';
  end if;
  return new;
end;
$$;
create trigger mayo_safe_counts_order before insert on public.mayo_safe_counts
  for each row execute function public.mayo_safe_check_count_order();
revoke execute on function public.mayo_safe_check_count_order() from public, anon, authenticated;

alter table public.mayo_safe_closures enable row level security;
alter table public.mayo_safe_deposits enable row level security;
alter table public.mayo_safe_counts enable row level security;
revoke all on public.mayo_safe_closures, public.mayo_safe_deposits, public.mayo_safe_counts from public, anon, authenticated;
grant select on public.mayo_safe_closures, public.mayo_safe_deposits, public.mayo_safe_counts to authenticated;
grant insert (counted_at, counted_amount, withdrawn_amount, notes, created_by) on public.mayo_safe_counts to authenticated;
grant usage on sequence public.mayo_safe_counts_id_seq to authenticated;
create policy mayo_safe_closures_admin_select on public.mayo_safe_closures for select to authenticated
  using ((select public.is_admin()));
create policy mayo_safe_deposits_admin_select on public.mayo_safe_deposits for select to authenticated
  using ((select public.is_admin()));
create policy mayo_safe_counts_admin_select on public.mayo_safe_counts for select to authenticated
  using ((select public.is_admin()));
create policy mayo_safe_counts_admin_insert on public.mayo_safe_counts for insert to authenticated
  with check ((select public.is_admin()) and created_by = (select auth.uid()));
