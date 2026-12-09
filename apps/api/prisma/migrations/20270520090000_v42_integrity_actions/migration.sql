-- V4.2: till-session integrity and the Business Action Center. Additive only.

-- One OPEN shift per branch. A trigger (not a unique index) so that existing rows never block the migration; the advisory lock serialises parallel opens.
CREATE OR REPLACE FUNCTION kx_shift_single_open() RETURNS trigger AS $$
BEGIN
  IF NEW.status = 'OPEN' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('shift:' || NEW."branchId", 0));
    IF EXISTS (SELECT 1 FROM "Shift" WHERE "branchId" = NEW."branchId" AND status = 'OPEN' AND id <> NEW.id) THEN
      RAISE EXCEPTION 'SHIFT_ALREADY_OPEN';
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER shift_single_open BEFORE INSERT OR UPDATE OF status ON "Shift" FOR EACH ROW EXECUTE FUNCTION kx_shift_single_open();

-- No sale may attach to a closed shift (its cash count is final). FOR SHARE waits for a close in progress.
CREATE OR REPLACE FUNCTION kx_sale_shift_open() RETURNS trigger AS $$
DECLARE st "ShiftStatus";
BEGIN
  IF NEW."shiftId" IS NOT NULL THEN
    SELECT status INTO st FROM "Shift" WHERE id = NEW."shiftId" FOR SHARE;
    IF st = 'CLOSED' THEN
      RAISE EXCEPTION 'SHIFT_CLOSED';
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER sale_shift_open BEFORE INSERT ON "Sale" FOR EACH ROW EXECUTE FUNCTION kx_sale_shift_open();

-- Business Action Center: the shared @kiorex/engines 0.22.0 store (fiActionStore.FI_ACTION_DDL + FI_ACTION_RLS), copied verbatim.

create table if not exists fi_action (
  org_id text not null, id text not null, dedupe_key text not null, status text not null, version int not null check (version > 0),
  realised_minor bigint, recommender_id text, approver_id text, body jsonb not null, updated_at timestamptz not null default now(),
  primary key (org_id, id),
  constraint fi_action_one_per_finding unique (org_id, dedupe_key),
  constraint fi_action_realised_only_verified check (realised_minor is null or status = 'VERIFIED'),
  constraint fi_action_maker_checker check (approver_id is null or approver_id is distinct from recommender_id)
);
create table if not exists fi_action_event (
  org_id text not null, action_id text not null, seq int not null, type text not null, actor_id text not null, at timestamptz not null,
  from_status text, to_status text, data jsonb not null default '{}',
  primary key (org_id, action_id, seq),
  foreign key (org_id, action_id) references fi_action (org_id, id)
);
create or replace function fi_action_event_append_only() returns trigger language plpgsql as $$ begin raise exception 'fi_action_event is append-only'; end $$;
drop trigger if exists fi_action_event_no_change on fi_action_event;
create trigger fi_action_event_no_change before update or delete on fi_action_event for each row execute function fi_action_event_append_only();

alter table fi_action enable row level security;
drop policy if exists tenant_isolation on fi_action;
create policy tenant_isolation on fi_action using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));

alter table fi_action_event enable row level security;
drop policy if exists tenant_isolation on fi_action_event;
create policy tenant_isolation on fi_action_event using (org_id = current_setting('app.org_id', true)) with check (org_id = current_setting('app.org_id', true));
