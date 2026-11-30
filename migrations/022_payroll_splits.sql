-- 022: per-person payroll splits to a companion property (Troy 2026-11-30: "For Payroll ONLY on TPND, 41.11% of specific
-- people get allocated to Corp tenant"). A person ticked on the Payroll tab has pct of their from_code allocation moved
-- to to_code whenever the roster is read. Keyed by the roster's person key, so it survives a roster re-upload.
-- (Keep this file ASCII.)
create table if not exists payroll_splits (
  person_key text primary key,
  from_code text not null,
  to_code text not null,
  pct numeric not null,
  set_by text,
  set_at timestamptz not null default now()
);
