-- ADR-113: the accrual view is off until an organisation has a cut-over date (the first day of a month, chosen later). Additive.
create table if not exists accounting_cutover (
  org_id text primary key,
  starts_on date not null check (extract(day from starts_on) = 1),
  set_by text not null,
  set_at timestamptz not null default now()
);
alter table accounting_cutover enable row level security;
drop policy if exists tenant_isolation on accounting_cutover;
create policy tenant_isolation on accounting_cutover using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
-- who asked for a return, beside who approved it
alter table "SaleReturn" add column if not exists "requestedBy" text;
