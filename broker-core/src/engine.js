'use strict';
const crypto = require('crypto');

const round6 = (n) => Math.round((Number(n) + Number.EPSILON) * 1e6) / 1e6;
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

class BrokerEngine {
  constructor(store) {
    this.store = store;
  }

  getInstrument(symbol) {
    const norm = String(symbol || '').trim().toUpperCase();
    return this.store.state.instruments.find(i => i.symbol === norm) || null;
  }

  getBidAsk(inst) {
    const p = Number(inst.lastPrice);
    const half = p * (Number(inst.spreadBps || 2) / 20000);
    return { mid: p, bid: p - half, ask: p + half, spread: half * 2 };
  }

  ensureWallet(userId) {
    if (!this.store.state.wallets[userId]) {
      this.store.state.wallets[userId] = { userId, currency: 'USD', balance: 0, lockedMargin: 0 };
    }
    return this.store.state.wallets[userId];
  }

  recordLedger(userId, entryType, amount, refId = '', note = '') {
    const w = this.ensureWallet(userId);
    const entry = {
      id: 'ldg_' + crypto.randomUUID().slice(0, 12),
      userId,
      entryType,
      amount: round6(amount),
      balanceAfter: round6(w.balance),
      refId,
      note,
      createdAt: new Date().toISOString()
    };
    this.store.state.ledger.unshift(entry);
    if (this.store.state.ledger.length > 5000) this.store.state.ledger.length = 5000;
    return entry;
  }

  calcLiqPrice(entry, leverage, side) {
    const e = Number(entry);
    const lev = Number(leverage);
    if (!Number.isFinite(e) || e <= 0 || lev <= 1) return null;
    const buffer = (1 / lev) * 0.9;
    return side === 'Long' ? e * (1 - buffer) : e * (1 + buffer);
  }

  calcFloatingPnl(pos) {
    const inst = this.getInstrument(pos.symbol);
    const ba = inst ? this.getBidAsk(inst) : { bid: pos.entryPrice, ask: pos.entryPrice, mid: pos.entryPrice };
    const mark = pos.side === 'Long' ? ba.bid : ba.ask;
    const diff = pos.side === 'Long' ? (mark - pos.entryPrice) : (pos.entryPrice - mark);
    const pnl = pos.entryPrice > 0 ? (diff / pos.entryPrice) * pos.notional : 0;
    const roi = pos.margin > 0 ? (pnl / pos.margin) * 100 : 0;
    return { mark, pnl: round2(pnl), roi: round2(roi) };
  }

  getAccountSummary(userId) {
    const w = this.ensureWallet(userId);
    const openPositions = this.store.state.positions.filter(p => p.userId === userId && p.status === 'OPEN');
    let floatingPnl = 0;
    for (const p of openPositions) {
      floatingPnl += this.calcFloatingPnl(p).pnl;
    }
    const equity = round2(w.balance + floatingPnl);
    const freeMargin = round2(Math.max(0, equity - w.lockedMargin));
    const marginLevel = w.lockedMargin > 0 ? round2((equity / w.lockedMargin) * 100) : null;
    return {
      currency: w.currency,
      balance: round2(w.balance),
      lockedMargin: round2(w.lockedMargin),
      floatingPnl: round2(floatingPnl),
      equity,
      freeMargin,
      marginLevel,
      openCount: openPositions.length
    };
  }

  creditDeposit(userId, amount, refId = '', note = 'إيداع معتمد') {
    const amt = round6(amount);
    if (!Number.isFinite(amt) || amt <= 0) throw new Error('INVALID_AMOUNT');
    const w = this.ensureWallet(userId);
    w.balance = round6(w.balance + amt);
    this.recordLedger(userId, 'DEPOSIT', amt, refId, note);
    this.store.save();
    return w;
  }

  debitWithdrawal(userId, amount, refId = '', note = 'سحب معتمد') {
    const amt = round6(amount);
    if (!Number.isFinite(amt) || amt <= 0) throw new Error('INVALID_AMOUNT');
    const summary = this.getAccountSummary(userId);
    if (amt > summary.freeMargin + 0.0001) throw new Error('INSUFFICIENT_FREE_MARGIN');
    const w = this.ensureWallet(userId);
    w.balance = round6(w.balance - amt);
    this.recordLedger(userId, 'WITHDRAWAL', -amt, refId, note);
    this.store.save();
    return w;
  }

  placeOrder(userId, payload) {
    const inst = this.getInstrument(payload.symbol);
    if (!inst || !inst.enabled) throw new Error('INSTRUMENT_UNAVAILABLE');

    const side = payload.side === 'Short' ? 'Short' : 'Long';
    const orderType = ['Market', 'Limit', 'Stop'].includes(payload.orderType) ? payload.orderType : 'Market';
    const marginMode = payload.marginMode === 'Cross' ? 'Cross' : 'Isolated';
    const margin = round2(payload.margin);
    const leverage = Math.max(1, Math.min(inst.maxLeverage || 100, parseInt(payload.leverage, 10) || 1));

    if (!Number.isFinite(margin) || margin < 1) throw new Error('INVALID_MARGIN');

    const summary = this.getAccountSummary(userId);
    const notional = round2(margin * leverage);
    const commission = round2(notional * (Number(inst.commissionBps || 4) / 10000));
    if (margin + commission > summary.freeMargin + 0.0001) {
      throw new Error('INSUFFICIENT_FREE_MARGIN');
    }

    const sl = payload.sl != null && Number(payload.sl) > 0 ? Number(payload.sl) : null;
    const tp = payload.tp != null && Number(payload.tp) > 0 ? Number(payload.tp) : null;

    if (orderType === 'Market') {
      const ba = this.getBidAsk(inst);
      const fillPrice = side === 'Long' ? ba.ask : ba.bid;
      const pos = this._openPositionInternal(userId, inst, side, marginMode, margin, leverage, notional, fillPrice, commission, sl, tp);
      this.store.save();
      return { kind: 'position', data: pos };
    }

    const triggerPrice = Number(payload.triggerPrice);
    if (!Number.isFinite(triggerPrice) || triggerPrice <= 0) throw new Error('INVALID_TRIGGER_PRICE');

    const order = {
      id: 'ord_' + crypto.randomUUID().slice(0, 12),
      userId,
      symbol: inst.symbol,
      side,
      orderType,
      marginMode,
      margin,
      leverage,
      notional,
      triggerPrice,
      sl,
      tp,
      status: 'PENDING',
      createdAt: new Date().toISOString()
    };
    this.store.state.orders.unshift(order);
    this.store.save();
    return { kind: 'order', data: order };
  }

  _openPositionInternal(userId, inst, side, marginMode, margin, leverage, notional, entryPrice, commission, sl, tp) {
    const w = this.ensureWallet(userId);
    w.balance = round6(w.balance - commission);
    w.lockedMargin = round6(w.lockedMargin + margin);

    const pos = {
      id: 'pos_' + crypto.randomUUID().slice(0, 12),
      userId,
      symbol: inst.symbol,
      side,
      marginMode,
      margin,
      leverage,
      notional,
      entryPrice,
      exitPrice: null,
      sl,
      tp,
      liqPrice: this.calcLiqPrice(entryPrice, leverage, side),
      commission,
      realizedPnl: 0,
      status: 'OPEN',
      closeReason: '',
      openedAt: new Date().toISOString(),
      closedAt: null
    };

    this.recordLedger(userId, 'COMMISSION', -commission, pos.id, `عمولة فتح ${inst.symbol}`);
    this.recordLedger(userId, 'MARGIN_LOCK', -margin, pos.id, `حجز هامش ${inst.symbol} (${leverage}x)`);
    this.store.state.positions.unshift(pos);
    return pos;
  }

  closePosition(userId, posId, reason = 'إغلاق يدوي', forceAdmin = false) {
    const pos = this.store.state.positions.find(p => p.id === posId && p.status === 'OPEN');
    if (!pos) throw new Error('POSITION_NOT_FOUND');
    if (!forceAdmin && pos.userId !== userId) throw new Error('FORBIDDEN');

    const { mark, pnl } = this.calcFloatingPnl(pos);
    const w = this.ensureWallet(pos.userId);
    w.lockedMargin = round6(Math.max(0, w.lockedMargin - pos.margin));
    // Cap isolated loss at margin
    const finalPnl = pos.marginMode === 'Isolated' ? Math.max(-pos.margin, pnl) : pnl;
    w.balance = round6(Math.max(0, w.balance + finalPnl));

    pos.exitPrice = mark;
    pos.realizedPnl = round2(finalPnl);
    pos.status = reason === 'LIQUIDATED' ? 'LIQUIDATED' : 'CLOSED';
    pos.closeReason = reason;
    pos.closedAt = new Date().toISOString();

    this.recordLedger(pos.userId, 'MARGIN_RELEASE', pos.margin, pos.id, `تحرير هامش ${pos.symbol}`);
    this.recordLedger(pos.userId, 'REALIZED_PNL', finalPnl, pos.id, `${reason} · ${pos.symbol}`);
    this.store.save();
    return pos;
  }

  cancelOrder(userId, orderId) {
    const o = this.store.state.orders.find(x => x.id === orderId && x.userId === userId && x.status === 'PENDING');
    if (!o) throw new Error('ORDER_NOT_FOUND');
    o.status = 'CANCELLED';
    this.store.save();
    return o;
  }

  updatePrice(symbol, price) {
    const inst = this.getInstrument(symbol);
    if (!inst) return [];
    const p = Number(price);
    if (!Number.isFinite(p) || p <= 0) return [];
    inst.lastPrice = p;

    const events = [];

    // 1. Trigger pending orders
    const pending = this.store.state.orders.filter(o => o.symbol === inst.symbol && o.status === 'PENDING');
    for (const o of pending) {
      const hit =
        (o.orderType === 'Limit' && o.side === 'Long' && p <= o.triggerPrice) ||
        (o.orderType === 'Limit' && o.side === 'Short' && p >= o.triggerPrice) ||
        (o.orderType === 'Stop' && o.side === 'Long' && p >= o.triggerPrice) ||
        (o.orderType === 'Stop' && o.side === 'Short' && p <= o.triggerPrice);
      if (hit) {
        const summary = this.getAccountSummary(o.userId);
        const commission = round2(o.notional * (Number(inst.commissionBps || 4) / 10000));
        if (o.margin + commission <= summary.freeMargin + 0.0001) {
          o.status = 'FILLED';
          const ba = this.getBidAsk(inst);
          const pos = this._openPositionInternal(o.userId, inst, o.side, o.marginMode, o.margin, o.leverage, o.notional, o.side === 'Long' ? ba.ask : ba.bid, commission, o.sl, o.tp);
          events.push({ type: 'ORDER_FILLED', userId: o.userId, order: o, position: pos });
        } else {
          o.status = 'REJECTED';
          events.push({ type: 'ORDER_REJECTED', userId: o.userId, order: o });
        }
      }
    }

    // 2. Check SL / TP / Liquidation on open positions
    const open = this.store.state.positions.filter(pos => pos.symbol === inst.symbol && pos.status === 'OPEN');
    for (const pos of open) {
      if (pos.sl != null && ((pos.side === 'Long' && p <= pos.sl) || (pos.side === 'Short' && p >= pos.sl))) {
        events.push({ type: 'POSITION_CLOSED', userId: pos.userId, position: this.closePosition(pos.userId, pos.id, 'وقف خسارة SL', true) });
      } else if (pos.tp != null && ((pos.side === 'Long' && p >= pos.tp) || (pos.side === 'Short' && p <= pos.tp))) {
        events.push({ type: 'POSITION_CLOSED', userId: pos.userId, position: this.closePosition(pos.userId, pos.id, 'جني أرباح TP', true) });
      } else if (pos.liqPrice != null && ((pos.side === 'Long' && p <= pos.liqPrice) || (pos.side === 'Short' && p >= pos.liqPrice))) {
        events.push({ type: 'POSITION_LIQUIDATED', userId: pos.userId, position: this.closePosition(pos.userId, pos.id, 'LIQUIDATED', true) });
      }
    }

    if (events.length) this.store.save();
    return events;
  }

  getPlatformExposure() {
    const bySymbol = {};
    let totalUserBalances = 0;
    let totalLockedMargin = 0;
    for (const w of Object.values(this.store.state.wallets)) {
      totalUserBalances += Number(w.balance) || 0;
      totalLockedMargin += Number(w.lockedMargin) || 0;
    }
    for (const pos of this.store.state.positions) {
      if (pos.status !== 'OPEN') continue;
      if (!bySymbol[pos.symbol]) bySymbol[pos.symbol] = { symbol: pos.symbol, longNotional: 0, shortNotional: 0, netNotional: 0, openCount: 0, unrealizedPnl: 0 };
      const b = bySymbol[pos.symbol];
      if (pos.side === 'Long') b.longNotional += pos.notional;
      else b.shortNotional += pos.notional;
      b.netNotional = round2(b.longNotional - b.shortNotional);
      b.openCount += 1;
      b.unrealizedPnl = round2(b.unrealizedPnl + this.calcFloatingPnl(pos).pnl);
    }
    return {
      totalUsers: this.store.state.users.length,
      totalUserBalances: round2(totalUserBalances),
      totalLockedMargin: round2(totalLockedMargin),
      pendingFunding: this.store.state.fundingRequests.filter(r => r.status === 'PENDING').length,
      openPositions: this.store.state.positions.filter(p => p.status === 'OPEN').length,
      exposure: Object.values(bySymbol)
    };
  }
}

module.exports = { BrokerEngine };
