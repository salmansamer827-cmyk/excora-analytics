'use strict';
require('dotenv').config();
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const WebSocket = require('ws');

const { BrokerStore } = require('./store');
const { BrokerEngine } = require('./engine');
const { hashPassword, verifyPassword, signJwt, verifyJwt, requireAuth, requireAdmin } = require('./auth');

const PORT = parseInt(process.env.PORT || '4000', 10);
const JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.JWT_SECRET) {
  console.warn('[WARN] JWT_SECRET not set in .env — using ephemeral secret for this session.');
}

const store = new BrokerStore(process.env.DATA_DIR || path.join(process.cwd(), 'data'));
const engine = new BrokerEngine(store);

const app = express();
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({
  origin: process.env.ALLOWED_ORIGINS && process.env.ALLOWED_ORIGINS !== '*'
    ? process.env.ALLOWED_ORIGINS.split(',').map(s => s.trim())
    : true,
  credentials: true
}));
app.use(express.json({ limit: '1mb' }));

// Serve built-in Admin & Risk Panel
app.use('/admin', express.static(path.join(__dirname, '..', 'public')));
app.get('/', (req, res) => res.json({ service: 'EXCORA Independent Broker Core', version: '1.0.0', status: 'ONLINE', adminPanel: '/admin/admin.html' }));
app.get('/health', (req, res) => res.json({ ok: true, time: new Date().toISOString(), instruments: store.state.instruments.length }));

// === PUBLIC MARKET QUOTES ===
app.get('/api/instruments', (req, res) => {
  const data = store.state.instruments.map(inst => ({
    symbol: inst.symbol,
    nameAr: inst.nameAr,
    assetClass: inst.assetClass,
    spreadBps: inst.spreadBps,
    maxLeverage: inst.maxLeverage,
    commissionBps: inst.commissionBps,
    enabled: inst.enabled,
    ...engine.getBidAsk(inst)
  }));
  res.json({ instruments: data });
});

// === AUTHENTICATION ===
app.post('/api/auth/register', (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const fullName = String(req.body?.fullName || '').trim();
  if (!email.includes('@') || password.length < 8) {
    return res.status(400).json({ error: 'INVALID_INPUT', message: 'أدخل بريداً صحيحاً وكلمة مرور من 8 أحرف على الأقل' });
  }
  if (store.state.users.some(u => u.email === email)) {
    return res.status(409).json({ error: 'EMAIL_EXISTS', message: 'البريد مسجل مسبقاً' });
  }
  const id = 'usr_' + crypto.randomUUID().slice(0, 12);
  const user = {
    id, email, fullName,
    passwordHash: hashPassword(password),
    role: 'user',
    kycStatus: 'unverified',
    isActive: true,
    createdAt: new Date().toISOString()
  };
  store.state.users.push(user);
  engine.ensureWallet(id);

  // Optional starter balance if configured > 0
  const starter = parseFloat(process.env.DEFAULT_DEMO_BALANCE || '0');
  if (starter > 0) engine.creditDeposit(id, starter, 'init', 'رصيد افتتاحي');
  else store.save();

  const token = signJwt({ sub: user.id, email: user.email, role: user.role }, JWT_SECRET);
  res.status(201).json({
    token,
    user: { id: user.id, email: user.email, fullName: user.fullName, role: user.role, kycStatus: user.kycStatus },
    account: engine.getAccountSummary(id)
  });
});

app.post('/api/auth/login', (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const user = store.state.users.find(u => u.email === email);
  if (!user || !user.isActive || !verifyPassword(password, user.passwordHash)) {
    return res.status(401).json({ error: 'INVALID_CREDENTIALS', message: 'بيانات الدخول غير صحيحة' });
  }
  const token = signJwt({ sub: user.id, email: user.email, role: user.role }, JWT_SECRET);
  res.json({
    token,
    user: { id: user.id, email: user.email, fullName: user.fullName, role: user.role, kycStatus: user.kycStatus },
    account: engine.getAccountSummary(user.id)
  });
});

// === TRADER ACCOUNT & EXECUTION ===
const auth = requireAuth(JWT_SECRET);

app.get('/api/account', auth, (req, res) => {
  const user = store.state.users.find(u => u.id === req.user.sub);
  if (!user) return res.status(404).json({ error: 'USER_NOT_FOUND' });
  res.json({
    user: { id: user.id, email: user.email, fullName: user.fullName, role: user.role, kycStatus: user.kycStatus },
    account: engine.getAccountSummary(user.id)
  });
});

app.get('/api/positions', auth, (req, res) => {
  const open = store.state.positions
    .filter(p => p.userId === req.user.sub && p.status === 'OPEN')
    .map(p => ({ ...p, ...engine.calcFloatingPnl(p) }));
  const history = store.state.positions
    .filter(p => p.userId === req.user.sub && p.status !== 'OPEN')
    .slice(0, 100);
  res.json({ open, history });
});

app.get('/api/orders', auth, (req, res) => {
  const orders = store.state.orders.filter(o => o.userId === req.user.sub).slice(0, 100);
  res.json({ orders });
});

app.get('/api/ledger', auth, (req, res) => {
  const entries = store.state.ledger.filter(l => l.userId === req.user.sub).slice(0, 200);
  res.json({ entries });
});

app.post('/api/orders', auth, (req, res) => {
  try {
    const result = engine.placeOrder(req.user.sub, req.body || {});
    broadcastUser(req.user.sub, { type: 'ACCOUNT_UPDATE', account: engine.getAccountSummary(req.user.sub) });
    res.status(201).json({ ...result, account: engine.getAccountSummary(req.user.sub) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/api/positions/:id/close', auth, (req, res) => {
  try {
    const pos = engine.closePosition(req.user.sub, req.params.id, 'إغلاق يدوي');
    broadcastUser(req.user.sub, { type: 'ACCOUNT_UPDATE', account: engine.getAccountSummary(req.user.sub) });
    res.json({ position: pos, account: engine.getAccountSummary(req.user.sub) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.delete('/api/orders/:id', auth, (req, res) => {
  try {
    const order = engine.cancelOrder(req.user.sub, req.params.id);
    res.json({ order });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Funding request (Deposit / Withdrawal — approved by Admin)
app.post('/api/funding/request', auth, (req, res) => {
  const reqType = req.body?.reqType === 'WITHDRAWAL' ? 'WITHDRAWAL' : 'DEPOSIT';
  const amount = Number(req.body?.amount);
  const method = String(req.body?.method || 'Manual').slice(0, 40);
  const reference = String(req.body?.reference || '').slice(0, 120);
  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ error: 'INVALID_AMOUNT' });
  }
  const f = {
    id: 'fnd_' + crypto.randomUUID().slice(0, 12),
    userId: req.user.sub,
    reqType, amount, method, reference,
    status: 'PENDING',
    reviewedBy: null,
    createdAt: new Date().toISOString(),
    reviewedAt: null
  };
  store.state.fundingRequests.unshift(f);
  store.save();
  res.status(201).json({ request: f });
});

app.get('/api/funding/my', auth, (req, res) => {
  res.json({ requests: store.state.fundingRequests.filter(r => r.userId === req.user.sub) });
});

// === ADMIN & RISK MANAGEMENT PANEL API ===
app.get('/api/admin/overview', auth, requireAdmin, (req, res) => {
  res.json({
    ...engine.getPlatformExposure(),
    instruments: store.state.instruments,
    pendingRequests: store.state.fundingRequests.filter(r => r.status === 'PENDING').slice(0, 50)
  });
});

app.get('/api/admin/users', auth, requireAdmin, (req, res) => {
  const list = store.state.users.map(u => ({
    id: u.id, email: u.email, fullName: u.fullName, role: u.role, kycStatus: u.kycStatus, isActive: u.isActive,
    account: engine.getAccountSummary(u.id)
  }));
  res.json({ users: list });
});

app.patch('/api/admin/instruments/:symbol', auth, requireAdmin, (req, res) => {
  const inst = engine.getInstrument(decodeURIComponent(req.params.symbol));
  if (!inst) return res.status(404).json({ error: 'NOT_FOUND' });
  if (req.body.spreadBps != null) inst.spreadBps = Math.max(0.1, Number(req.body.spreadBps));
  if (req.body.maxLeverage != null) inst.maxLeverage = Math.max(1, Math.min(100, parseInt(req.body.maxLeverage, 10)));
  if (req.body.commissionBps != null) inst.commissionBps = Math.max(0, Number(req.body.commissionBps));
  if (req.body.enabled != null) inst.enabled = Boolean(req.body.enabled);
  store.save();
  res.json({ instrument: inst });
});

app.post('/api/admin/funding/:id/review', auth, requireAdmin, (req, res) => {
  const f = store.state.fundingRequests.find(r => r.id === req.params.id && r.status === 'PENDING');
  if (!f) return res.status(404).json({ error: 'REQUEST_NOT_FOUND' });
  const decision = req.body?.decision === 'APPROVE' ? 'APPROVE' : 'REJECT';
  try {
    if (decision === 'APPROVE') {
      if (f.reqType === 'DEPOSIT') engine.creditDeposit(f.userId, f.amount, f.id, `إيداع ${f.method}`);
      else engine.debitWithdrawal(f.userId, f.amount, f.id, `سحب ${f.method}`);
      f.status = 'APPROVED';
    } else {
      f.status = 'REJECTED';
    }
    f.reviewedBy = req.user.sub;
    f.reviewedAt = new Date().toISOString();
    store.save();
    broadcastUser(f.userId, { type: 'ACCOUNT_UPDATE', account: engine.getAccountSummary(f.userId) });
    res.json({ request: f });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// === HTTP + WEBSOCKET SERVER ===
const server = http.createServer(app);
const wss = new WebSocket.Server({ server, path: '/ws' });
const wsClients = new Set();

function broadcastAll(msg) {
  const raw = JSON.stringify(msg);
  for (const c of wsClients) {
    if (c.readyState === WebSocket.OPEN) c.send(raw);
  }
}

function broadcastUser(userId, msg) {
  const raw = JSON.stringify(msg);
  for (const c of wsClients) {
    if (c.readyState === WebSocket.OPEN && c.userId === userId) c.send(raw);
  }
}

wss.on('connection', (ws, req) => {
  ws.userId = null;
  wsClients.add(ws);
  ws.send(JSON.stringify({
    type: 'HELLO',
    quotes: store.state.instruments.map(i => ({ symbol: i.symbol, ...engine.getBidAsk(i) }))
  }));
  ws.on('message', (data) => {
    try {
      const m = JSON.parse(data.toString());
      if (m.type === 'AUTH' && m.token) {
        const p = verifyJwt(m.token, JWT_SECRET);
        if (p) {
          ws.userId = p.sub;
          ws.send(JSON.stringify({ type: 'AUTH_OK', account: engine.getAccountSummary(p.sub) }));
        }
      }
    } catch {}
  });
  ws.on('close', () => wsClients.delete(ws));
});

// === LIVE PRICE FEED (Binance Public WS → Broker Matching Engine) ===
function startBinancePriceFeed() {
  const pairs = store.state.instruments.filter(i => i.binance).map(i => `${i.binance.toLowerCase()}@miniTicker`);
  if (!pairs.length) return;
  const url = `wss://stream.binance.com:9443/stream?streams=${pairs.join('/')}`;
  const bws = new WebSocket(url);

  bws.on('open', () => console.log(`[FEED] Connected to Binance WS (${pairs.length} pairs)`));
  bws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      const d = msg.data;
      if (!d || !d.s || !d.c) return;
      const inst = store.state.instruments.find(i => i.binance === d.s);
      if (!inst) return;
      const events = engine.updatePrice(inst.symbol, parseFloat(d.c));
      broadcastAll({ type: 'TICK', symbol: inst.symbol, ...engine.getBidAsk(inst) });
      for (const ev of events) {
        broadcastUser(ev.userId, { ...ev, account: engine.getAccountSummary(ev.userId) });
      }
    } catch {}
  });
  bws.on('close', () => {
    console.warn('[FEED] Binance WS closed — reconnecting in 5s');
    setTimeout(startBinancePriceFeed, 5000);
  });
  bws.on('error', () => bws.close());
}

server.listen(PORT, () => {
  console.log(`🚀 EXCORA Broker Core running on http://localhost:${PORT}`);
  console.log(`🛡️ Admin & Risk Panel: http://localhost:${PORT}/admin/admin.html`);
  if (process.env.DISABLE_LIVE_FEED !== '1') startBinancePriceFeed();
});
