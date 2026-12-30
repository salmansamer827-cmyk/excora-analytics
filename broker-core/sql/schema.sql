-- EXCORA Independent Broker Core — PostgreSQL Double-Entry Ledger Schema
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  kyc_status TEXT NOT NULL DEFAULT 'unverified' CHECK (kyc_status IN ('unverified', 'pending', 'verified', 'rejected')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS wallets (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  currency TEXT NOT NULL DEFAULT 'USD',
  balance NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (balance >= 0),
  locked_margin NUMERIC(20, 6) NOT NULL DEFAULT 0 CHECK (locked_margin >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ledger_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entry_type TEXT NOT NULL CHECK (entry_type IN (
    'DEPOSIT', 'WITHDRAWAL', 'MARGIN_LOCK', 'MARGIN_RELEASE',
    'REALIZED_PNL', 'COMMISSION', 'SWAP', 'ADJUSTMENT'
  )),
  amount NUMERIC(20, 6) NOT NULL,
  balance_after NUMERIC(20, 6) NOT NULL,
  ref_id TEXT,
  note TEXT DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ledger_user_created ON ledger_entries(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS instruments (
  symbol TEXT PRIMARY KEY,
  name_ar TEXT NOT NULL,
  asset_class TEXT NOT NULL CHECK (asset_class IN ('crypto', 'forex', 'commodities', 'indices', 'stocks')),
  spread_bps NUMERIC(10, 4) NOT NULL DEFAULT 2.0,
  max_leverage INT NOT NULL DEFAULT 100,
  commission_bps NUMERIC(10, 4) NOT NULL DEFAULT 4.0,
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL REFERENCES instruments(symbol),
  side TEXT NOT NULL CHECK (side IN ('Long', 'Short')),
  order_type TEXT NOT NULL CHECK (order_type IN ('Market', 'Limit', 'Stop')),
  margin_mode TEXT NOT NULL DEFAULT 'Isolated' CHECK (margin_mode IN ('Isolated', 'Cross')),
  margin NUMERIC(20, 6) NOT NULL CHECK (margin > 0),
  leverage INT NOT NULL CHECK (leverage BETWEEN 1 AND 100),
  notional NUMERIC(20, 6) NOT NULL CHECK (notional > 0),
  trigger_price NUMERIC(20, 8),
  sl NUMERIC(20, 8),
  tp NUMERIC(20, 8),
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'FILLED', 'CANCELLED', 'REJECTED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS positions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL REFERENCES instruments(symbol),
  side TEXT NOT NULL CHECK (side IN ('Long', 'Short')),
  margin_mode TEXT NOT NULL DEFAULT 'Isolated' CHECK (margin_mode IN ('Isolated', 'Cross')),
  margin NUMERIC(20, 6) NOT NULL CHECK (margin > 0),
  leverage INT NOT NULL CHECK (leverage BETWEEN 1 AND 100),
  notional NUMERIC(20, 6) NOT NULL CHECK (notional > 0),
  entry_price NUMERIC(20, 8) NOT NULL,
  exit_price NUMERIC(20, 8),
  sl NUMERIC(20, 8),
  tp NUMERIC(20, 8),
  liq_price NUMERIC(20, 8),
  realized_pnl NUMERIC(20, 6) DEFAULT 0,
  commission NUMERIC(20, 6) DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED', 'LIQUIDATED')),
  close_reason TEXT DEFAULT '',
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_positions_user_status ON positions(user_id, status);

CREATE TABLE IF NOT EXISTS funding_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  req_type TEXT NOT NULL CHECK (req_type IN ('DEPOSIT', 'WITHDRAWAL')),
  amount NUMERIC(20, 6) NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL DEFAULT 'Manual',
  reference TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  reviewed_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_at TIMESTAMPTZ
);
