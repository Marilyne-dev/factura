-- Factura: free-tier quota, atomic invoice writes, API throttling and tenant isolation.
-- Apply after reviewing the existing Supabase policies and checking the duplicate queries below.

begin;

alter table public.invoices
  add column if not exists payment_method text;

create table if not exists public.invoice_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  usage_month date not null,
  invoice_count integer not null default 0 check (invoice_count >= 0),
  primary key (user_id, usage_month)
);

create table if not exists public.api_rate_limits (
  key_hash text primary key,
  window_started_at timestamptz not null,
  request_count integer not null default 0 check (request_count >= 0),
  updated_at timestamptz not null default now()
);

-- Prevent duplicate invoice numbers within one account and duplicate public payment links.
do $$
begin
  if exists (
    select 1 from public.invoices
    group by user_id, invoice_number having count(*) > 1
  ) then
    raise exception 'Duplicate invoice numbers exist; resolve them before applying this migration.';
  end if;
  if exists (
    select 1 from public.invoices
    where payment_token is not null
    group by payment_token having count(*) > 1
  ) then
    raise exception 'Duplicate payment tokens exist; resolve them before applying this migration.';
  end if;
end $$;

create unique index if not exists invoices_user_invoice_number_uidx
  on public.invoices (user_id, invoice_number);
create unique index if not exists invoices_payment_token_uidx
  on public.invoices (payment_token) where payment_token is not null;

-- Persist free-tier usage so deleting an invoice cannot reset the monthly quota.
create or replace function public.enforce_invoice_monthly_quota()
returns trigger
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_count integer;
  v_month date := date_trunc('month', now() at time zone 'UTC')::date;
begin
  if auth.uid() is null or auth.uid() <> new.user_id then
    if coalesce(auth.role(), '') = 'service_role' then
      return new;
    end if;
    raise exception 'Invoice owner does not match the authenticated user.' using errcode = '42501';
  end if;

  insert into public.invoice_usage (user_id, usage_month, invoice_count)
  values (new.user_id, v_month, 1)
  on conflict (user_id, usage_month) do update
    set invoice_count = public.invoice_usage.invoice_count + 1
    where public.invoice_usage.invoice_count < 5
  returning invoice_count into v_count;

  if v_count is null then
    raise exception 'FREE_MONTHLY_QUOTA_REACHED' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists invoices_monthly_quota on public.invoices;
create trigger invoices_monthly_quota
before insert on public.invoices
for each row execute function public.enforce_invoice_monthly_quota();

-- Create invoices and their lines atomically, computing totals on the database side.
create or replace function public.create_invoice_with_items(
  p_client_id uuid,
  p_invoice_number text,
  p_issue_date date,
  p_due_date date,
  p_tax_rate numeric,
  p_notes text,
  p_status text,
  p_items jsonb
)
returns public.invoices
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_invoice public.invoices;
  v_subtotal numeric;
  v_tax_amount numeric;
begin
  if v_user_id is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;
  if p_status not in ('draft', 'sent') then
    raise exception 'Invalid invoice status.' using errcode = '22023';
  end if;
  if p_issue_date is null or p_due_date is null or p_due_date < p_issue_date then
    raise exception 'Invalid invoice dates.' using errcode = '22023';
  end if;
  if p_tax_rate is null or p_tax_rate < 0 or p_tax_rate > 100 then
    raise exception 'Invalid tax rate.' using errcode = '22023';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'Invoice lines must be an array.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) < 1 or jsonb_array_length(p_items) > 100 then
    raise exception 'Invoice must contain between 1 and 100 lines.' using errcode = '22023';
  end if;
  if exists (
    select 1
    from jsonb_to_recordset(p_items) as item(description text, quantity numeric, unit_price numeric)
    where nullif(trim(item.description), '') is null
      or item.quantity is null or item.quantity <= 0
      or item.unit_price is null or item.unit_price < 0
  ) then
    raise exception 'Invalid invoice line.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.clients where id = p_client_id and user_id = v_user_id) then
    raise exception 'Client not found.' using errcode = '42501';
  end if;

  select round(coalesce(sum(item.quantity * item.unit_price), 0), 0)
    into v_subtotal
  from jsonb_to_recordset(p_items) as item(description text, quantity numeric, unit_price numeric);
  v_tax_amount := round(v_subtotal * p_tax_rate / 100, 0);

  insert into public.invoices (
    user_id, client_id, invoice_number, status, issue_date, due_date,
    subtotal, tax_rate, tax_amount, total_amount, notes, sent_at
  ) values (
    v_user_id, p_client_id, p_invoice_number, p_status, p_issue_date, p_due_date,
    v_subtotal, p_tax_rate, v_tax_amount, v_subtotal + v_tax_amount,
    nullif(p_notes, ''), case when p_status = 'sent' then now() else null end
  ) returning * into v_invoice;

  insert into public.invoice_items (invoice_id, description, quantity, unit_price, position)
  select v_invoice.id, trim(item.description), item.quantity, item.unit_price,
         coalesce(item.position, row_number() over ())::integer
  from jsonb_to_recordset(p_items) as item(description text, quantity numeric, unit_price numeric, position integer);

  return v_invoice;
end;
$$;

create or replace function public.update_invoice_draft_with_items(
  p_invoice_id uuid,
  p_client_id uuid,
  p_issue_date date,
  p_due_date date,
  p_tax_rate numeric,
  p_notes text,
  p_items jsonb
)
returns public.invoices
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_invoice public.invoices;
  v_subtotal numeric;
  v_tax_amount numeric;
begin
  if v_user_id is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;
  if p_issue_date is null or p_due_date is null or p_due_date < p_issue_date then
    raise exception 'Invalid invoice dates.' using errcode = '22023';
  end if;
  if p_tax_rate is null or p_tax_rate < 0 or p_tax_rate > 100 then
    raise exception 'Invalid tax rate.' using errcode = '22023';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'Invoice lines must be an array.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) < 1 or jsonb_array_length(p_items) > 100 then
    raise exception 'Invoice must contain between 1 and 100 lines.' using errcode = '22023';
  end if;
  if exists (
    select 1
    from jsonb_to_recordset(p_items) as item(description text, quantity numeric, unit_price numeric)
    where nullif(trim(item.description), '') is null
      or item.quantity is null or item.quantity <= 0
      or item.unit_price is null or item.unit_price < 0
  ) then
    raise exception 'Invalid invoice line.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.clients where id = p_client_id and user_id = v_user_id) then
    raise exception 'Client not found.' using errcode = '42501';
  end if;

  select * into v_invoice
  from public.invoices
  where id = p_invoice_id and user_id = v_user_id and status = 'draft'
  for update;
  if not found then
    raise exception 'Only your draft invoices can be edited.' using errcode = '42501';
  end if;

  select round(coalesce(sum(item.quantity * item.unit_price), 0), 0)
    into v_subtotal
  from jsonb_to_recordset(p_items) as item(description text, quantity numeric, unit_price numeric);
  v_tax_amount := round(v_subtotal * p_tax_rate / 100, 0);

  update public.invoices set
    client_id = p_client_id,
    issue_date = p_issue_date,
    due_date = p_due_date,
    subtotal = v_subtotal,
    tax_rate = p_tax_rate,
    tax_amount = v_tax_amount,
    total_amount = v_subtotal + v_tax_amount,
    notes = nullif(p_notes, ''),
    updated_at = now()
  where id = p_invoice_id and user_id = v_user_id
  returning * into v_invoice;

  delete from public.invoice_items where invoice_id = p_invoice_id;
  insert into public.invoice_items (invoice_id, description, quantity, unit_price, position)
  select p_invoice_id, trim(item.description), item.quantity, item.unit_price,
         coalesce(item.position, row_number() over ())::integer
  from jsonb_to_recordset(p_items) as item(description text, quantity numeric, unit_price numeric, position integer);

  return v_invoice;
end;
$$;

create or replace function public.consume_api_rate_limit(
  p_key_hash text,
  p_max_requests integer,
  p_window_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = public, auth, pg_temp
as $$
declare
  v_count integer;
  v_now timestamptz := now();
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service role required.' using errcode = '42501';
  end if;
  if p_key_hash is null or length(p_key_hash) < 32 or p_max_requests < 1 or p_window_seconds < 1 then
    raise exception 'Invalid rate limit parameters.' using errcode = '22023';
  end if;
  if random() < 0.01 then
    delete from public.api_rate_limits where updated_at < v_now - interval '7 days';
  end if;

  insert into public.api_rate_limits (key_hash, window_started_at, request_count, updated_at)
  values (p_key_hash, v_now, 1, v_now)
  on conflict (key_hash) do update set
    request_count = case
      when public.api_rate_limits.window_started_at <= v_now - make_interval(secs => p_window_seconds) then 1
      else public.api_rate_limits.request_count + 1
    end,
    window_started_at = case
      when public.api_rate_limits.window_started_at <= v_now - make_interval(secs => p_window_seconds) then v_now
      else public.api_rate_limits.window_started_at
    end,
    updated_at = v_now
  returning request_count into v_count;
  return v_count <= p_max_requests;
end;
$$;

-- Replace policies on application tables with owner-scoped policies.
do $$
declare r record;
begin
  for r in select schemaname, tablename, policyname from pg_policies
    where schemaname = 'public'
      and tablename = any (array['companies','clients','invoices','invoice_items','integration_settings','reminders','reminders_log','activity_log','invoice_usage','api_rate_limits'])
  loop
    execute format('drop policy if exists %I on %I.%I', r.policyname, r.schemaname, r.tablename);
  end loop;
end $$;

alter table public.companies enable row level security;
alter table public.clients enable row level security;
alter table public.invoices enable row level security;
alter table public.invoice_items enable row level security;
alter table public.integration_settings enable row level security;
alter table public.reminders enable row level security;
alter table public.reminders_log enable row level security;
alter table public.activity_log enable row level security;
alter table public.invoice_usage enable row level security;
alter table public.api_rate_limits enable row level security;

create policy companies_owner_all on public.companies for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy clients_owner_all on public.clients for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy invoices_owner_all on public.invoices for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and exists (
    select 1 from public.clients c where c.id = invoices.client_id and c.user_id = auth.uid()
  ));
create policy invoice_items_owner_all on public.invoice_items for all to authenticated
  using (exists (select 1 from public.invoices i where i.id = invoice_id and i.user_id = auth.uid()))
  with check (exists (select 1 from public.invoices i where i.id = invoice_id and i.user_id = auth.uid()));
create policy integration_settings_owner_all on public.integration_settings for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy reminders_owner_all on public.reminders for all to authenticated
  using (exists (select 1 from public.invoices i where i.id = invoice_id and i.user_id = auth.uid()))
  with check (exists (select 1 from public.invoices i where i.id = invoice_id and i.user_id = auth.uid()));
create policy reminders_log_owner_select on public.reminders_log for select to authenticated using (user_id = auth.uid());
create policy reminders_log_owner_insert on public.reminders_log for insert to authenticated with check (
  user_id = auth.uid()
  and (invoice_id is null or exists (select 1 from public.invoices i where i.id = invoice_id and i.user_id = auth.uid()))
  and (client_id is null or exists (select 1 from public.clients c where c.id = client_id and c.user_id = auth.uid()))
);
create policy activity_log_owner_select on public.activity_log for select to authenticated
  using (exists (select 1 from public.companies c where c.id = company_id and c.user_id = auth.uid()));
create policy activity_log_owner_insert on public.activity_log for insert to authenticated
  with check (exists (select 1 from public.companies c where c.id = company_id and c.user_id = auth.uid()));
create policy invoice_usage_owner_select on public.invoice_usage for select to authenticated using (user_id = auth.uid());
-- api_rate_limits is server-only; no policies are granted to anon/authenticated.

revoke all on table public.invoice_usage, public.api_rate_limits from anon, authenticated;
grant select on table public.invoice_usage to service_role;
grant all on table public.api_rate_limits to service_role;

-- Company logo uploads use the authenticated user's ID as the first storage path segment.
drop policy if exists company_logos_owner_select on storage.objects;
drop policy if exists company_logos_owner_insert on storage.objects;
drop policy if exists company_logos_owner_update on storage.objects;
create policy company_logos_owner_select on storage.objects for select to authenticated
  using (bucket_id = 'company-logos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy company_logos_owner_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'company-logos' and (storage.foldername(name))[1] = auth.uid()::text);
create policy company_logos_owner_update on storage.objects for update to authenticated
  using (bucket_id = 'company-logos' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'company-logos' and (storage.foldername(name))[1] = auth.uid()::text);

revoke all on function public.consume_api_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_api_rate_limit(text, integer, integer) to service_role;
revoke all on function public.create_invoice_with_items(uuid, text, date, date, numeric, text, text, jsonb) from public, anon;
grant execute on function public.create_invoice_with_items(uuid, text, date, date, numeric, text, text, jsonb) to authenticated;
revoke all on function public.update_invoice_draft_with_items(uuid, uuid, date, date, numeric, text, jsonb) from public, anon;
grant execute on function public.update_invoice_draft_with_items(uuid, uuid, date, date, numeric, text, jsonb) to authenticated;

commit;
