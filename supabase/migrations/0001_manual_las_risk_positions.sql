-- Create manual_las_risk_positions table for LAS Risk Monitor
create table if not exists public.manual_las_risk_positions (
  id uuid primary key default gen_random_uuid(),
  borrower_name text not null,
  loan_code text default '',
  security_name text not null,
  isin text default '',
  symbol text default '',
  shares_pledged numeric not null default 0,
  price_at_disbursement numeric not null default 0,
  current_price numeric not null default 0,
  disbursement_date text not null,
  maturity_date text,
  outstanding_amount numeric not null default 0,
  disbursed_amount numeric not null default 0,
  required_cover numeric not null default 3.5,
  pledgor_name text default '—',
  pledged_holdings jsonb default '[]'::jsonb,
  remarks text default '',
  last_price_updated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Enable Row Level Security (adjust policies as needed for your auth setup)
alter table public.manual_las_risk_positions enable row level security;

create policy "Allow full access to manual_las_risk_positions"
  on public.manual_las_risk_positions
  for all
  using (true)
  with check (true);

-- Grant table access to Supabase API roles
grant usage on schema public to anon, authenticated;
grant all on table public.manual_las_risk_positions to anon, authenticated;
