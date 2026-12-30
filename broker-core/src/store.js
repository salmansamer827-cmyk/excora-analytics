'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { hashPassword } = require('./auth');

const DEFAULT_INSTRUMENTS = [
  { symbol: 'BTC/USDT', nameAr: 'بتكوين', assetClass: 'crypto', binance: 'BTCUSDT', spreadBps: 1.5, maxLeverage: 100, commissionBps: 4, enabled: true, lastPrice: 95000 },
  { symbol: 'ETH/USDT', nameAr: 'إيثيريوم', assetClass: 'crypto', binance: 'ETHUSDT', spreadBps: 1.8, maxLeverage: 100, commissionBps: 4, enabled: true, lastPrice: 3400 },
  { symbol: 'SOL/USDT', nameAr: 'سولانا', assetClass: 'crypto', binance: 'SOLUSDT', spreadBps: 2.5, maxLeverage: 50, commissionBps: 4, enabled: true, lastPrice: 205 },
  { symbol: 'BNB/USDT', nameAr: 'بينانس كوين', assetClass: 'crypto', binance: 'BNBUSDT', spreadBps: 2.2, maxLeverage: 50, commissionBps: 4, enabled: true, lastPrice: 690 },
  { symbol: 'XRP/USDT', nameAr: 'ريبل', assetClass: 'crypto', binance: 'XRPUSDT', spreadBps: 2.5, maxLeverage: 50, commissionBps: 4, enabled: true, lastPrice: 2.15 },
  { symbol: 'XAU/USD', nameAr: 'الذهب', assetClass: 'commodities', binance: 'PAXGUSDT', spreadBps: 2.2, maxLeverage: 100, commissionBps: 3, enabled: true, lastPrice: 2650 },
  { symbol: 'EUR/USD', nameAr: 'اليورو / دولار', assetClass: 'forex', binance: 'EURUSDT', spreadBps: 1.0, maxLeverage: 100, commissionBps: 2, enabled: true, lastPrice: 1.045 },
  { symbol: 'GBP/USD', nameAr: 'الإسترليني / دولار', assetClass: 'forex', binance: null, spreadBps: 1.4, maxLeverage: 100, commissionBps: 2, enabled: true, lastPrice: 1.258 }
];

function createEmptyState() {
  return {
    meta: { schemaVersion: 1, createdAt: new Date().toISOString() },
    users: [],
    wallets: {},
    ledger: [],
    instruments: DEFAULT_INSTRUMENTS.map(i => ({ ...i })),
    orders: [],
    positions: [],
    fundingRequests: []
  };
}

class BrokerStore {
  constructor(dataDir) {
    this.dataDir = dataDir || path.join(process.cwd(), 'data');
    this.filePath = path.join(this.dataDir, 'broker_state.json');
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.state = this._load();
    this._ensureAdmin();
  }

  _load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        if (parsed && Array.isArray(parsed.users) && Array.isArray(parsed.instruments)) {
          return parsed;
        }
      }
    } catch (e) {
      console.error('[STORE] Failed reading state file, starting fresh:', e.message);
    }
    return createEmptyState();
  }

  save() {
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  _ensureAdmin() {
    const email = (process.env.ADMIN_EMAIL || 'admin@excora.local').toLowerCase();
    const existing = this.state.users.find(u => u.email === email);
    if (!existing) {
      const id = 'usr_' + crypto.randomUUID().slice(0, 12);
      this.state.users.push({
        id,
        email,
        fullName: 'EXCORA Admin',
        passwordHash: hashPassword(process.env.ADMIN_PASSWORD || 'ChangeMe!Strong2026'),
        role: 'admin',
        kycStatus: 'verified',
        isActive: true,
        createdAt: new Date().toISOString()
      });
      this.state.wallets[id] = { userId: id, currency: 'USD', balance: 0, lockedMargin: 0 };
      this.save();
    }
  }
}

module.exports = { BrokerStore, DEFAULT_INSTRUMENTS };
