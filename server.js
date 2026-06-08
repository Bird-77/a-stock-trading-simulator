/**
 * A股模拟炒股系统 - Web 可视化版
 * Express 后端服务器
 */
const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ============================================================
// 配置
// ============================================================
const INITIAL_CAPITAL = 5000;
const START_DATE = '2026-04-10';
const END_DATE = '2026-05-29';
const EVAL_DATE = '2026-05-30';
const CACHE_FILE = path.join(__dirname, 'stock_data_cache.json');

const STAMP_TAX_RATE = 0.001;
const COMMISSION_RATE = 0.0003;
const MIN_COMMISSION = 5;
const TRANSFER_FEE_RATE = 0.00001;

// ============================================================
// 加载数据
// ============================================================
let allData = {};
let tradingDays = [];

function loadData() {
  if (!fs.existsSync(CACHE_FILE)) {
    console.error('❌ 未找到数据缓存文件，请先运行 simulator.js 获取数据');
    return false;
  }
  allData = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));

  // 构建交易日历
  const dateSet = new Set();
  for (const code of Object.keys(allData)) {
    for (const r of allData[code].data) {
      dateSet.add(r.date);
    }
  }
  tradingDays = Array.from(dateSet).sort().filter(d => d >= START_DATE && d <= END_DATE);
  console.log(`✅ 数据加载完成: ${Object.keys(allData).length} 只股票, ${tradingDays.length} 个交易日`);
  return true;
}

// ============================================================
// 模拟状态 (服务端管理)
// ============================================================
let portfolio = {
  cash: INITIAL_CAPITAL,
  holdings: {},     // { stockCode: { shares, avgCost } }
  transactions: [],
  currentDateIndex: 0,
  networthHistory: [], // [{date, cash, stockValue, total}]
};

function resetPortfolio() {
  portfolio = {
    cash: INITIAL_CAPITAL,
    holdings: {},
    transactions: [],
    currentDateIndex: 0,
    networthHistory: [],
  };
}

function getPrice(stockCode, date) {
  const info = allData[stockCode];
  if (!info) return null;
  const record = info.data.find(r => r.date === date);
  return record ? record.close : null;
}

function getPortfolioValue(date) {
  let stockValue = 0;
  for (const code of Object.keys(portfolio.holdings)) {
    const price = getPrice(code, date);
    if (price) {
      stockValue += price * portfolio.holdings[code].shares;
    }
  }
  return {
    cash: portfolio.cash,
    stockValue,
    total: portfolio.cash + stockValue,
  };
}

function calcBuyCost(price, shares, market) {
  const amount = price * shares;
  const commission = Math.max(amount * COMMISSION_RATE, MIN_COMMISSION);
  const transferFee = market === '1' ? amount * TRANSFER_FEE_RATE : 0;
  return { amount, commission, transferFee, total: amount + commission + transferFee };
}

function calcSellProceeds(price, shares, market) {
  const amount = price * shares;
  const stampTax = amount * STAMP_TAX_RATE;
  const commission = Math.max(amount * COMMISSION_RATE, MIN_COMMISSION);
  const transferFee = market === '1' ? amount * TRANSFER_FEE_RATE : 0;
  return { amount, stampTax, commission, transferFee, total: amount - stampTax - commission - transferFee };
}

// ============================================================
// API 路由
// ============================================================

// 获取所有股票信息
app.get('/api/stocks', (req, res) => {
  const stocks = Object.keys(allData).map(code => ({
    code,
    name: allData[code].name,
    market: allData[code].market,
  }));
  res.json(stocks);
});

// 获取交易日列表
app.get('/api/trading-days', (req, res) => {
  res.json({
    days: tradingDays,
    startDate: START_DATE,
    endDate: END_DATE,
    evalDate: EVAL_DATE,
  });
});

// 获取某日的行情
app.get('/api/prices/:date', (req, res) => {
  const { date } = req.params;
  const prices = {};
  for (const code of Object.keys(allData)) {
    const price = getPrice(code, date);
    if (price) {
      prices[code] = {
        code,
        name: allData[code].name,
        price,
      };
    }
  }
  res.json({ date, prices });
});

// 获取某只股票的全部历史数据 (用于图表)
app.get('/api/stock-history/:code', (req, res) => {
  const { code } = req.params;
  const info = allData[code];
  if (!info) return res.status(404).json({ error: '股票不存在' });
  res.json({
    code,
    name: info.name,
    data: info.data,
  });
});

// 获取所有股票的历史数据 (用于多线图)
app.get('/api/all-history', (req, res) => {
  const result = {};
  for (const code of Object.keys(allData)) {
    result[code] = {
      name: allData[code].name,
      data: allData[code].data,
    };
  }
  res.json(result);
});

// 获取当前持仓状态
app.get('/api/portfolio', (req, res) => {
  const date = tradingDays[portfolio.currentDateIndex] || END_DATE;
  const value = getPortfolioValue(date);

  // 持仓明细
  const holdingsDetail = [];
  for (const code of Object.keys(portfolio.holdings)) {
    const h = portfolio.holdings[code];
    if (h.shares <= 0) continue;
    const currentPrice = getPrice(code, date);
    const marketValue = currentPrice ? currentPrice * h.shares : 0;
    const costBasis = h.avgCost * h.shares;
    holdingsDetail.push({
      code,
      name: allData[code]?.name || code,
      shares: h.shares,
      avgCost: h.avgCost,
      currentPrice,
      costBasis,
      marketValue,
      profit: marketValue - costBasis,
      profitPct: costBasis > 0 ? ((marketValue - costBasis) / costBasis * 100) : 0,
    });
  }

  res.json({
    cash: value.cash,
    stockValue: value.stockValue,
    total: value.total,
    initialCapital: INITIAL_CAPITAL,
    totalProfit: value.total - INITIAL_CAPITAL,
    totalProfitPct: (value.total - INITIAL_CAPITAL) / INITIAL_CAPITAL * 100,
    currentDate: date,
    currentDateIndex: portfolio.currentDateIndex,
    totalDays: tradingDays.length,
    holdings: holdingsDetail,
  });
});

// 获取净资产历史 (用于收益曲线)
app.get('/api/networth-history', (req, res) => {
  res.json(portfolio.networthHistory);
});

// 获取交易记录
app.get('/api/transactions', (req, res) => {
  res.json(portfolio.transactions);
});

// 获取当前日期
app.get('/api/current-date', (req, res) => {
  res.json({
    date: tradingDays[portfolio.currentDateIndex] || END_DATE,
    index: portfolio.currentDateIndex,
    total: tradingDays.length,
    isEnd: portfolio.currentDateIndex >= tradingDays.length - 1,
  });
});

// 跳转到指定日期
app.post('/api/goto-date', (req, res) => {
  const { index } = req.body;
  const idx = Math.max(0, Math.min(tradingDays.length - 1, index));
  portfolio.currentDateIndex = idx;
  const date = tradingDays[idx];
  const value = getPortfolioValue(date);

  // 记录净值历史
  const existingIdx = portfolio.networthHistory.findIndex(h => h.date === date);
  const point = { date, cash: value.cash, stockValue: value.stockValue, total: value.total };
  if (existingIdx >= 0) {
    portfolio.networthHistory[existingIdx] = point;
  } else {
    portfolio.networthHistory.push(point);
    portfolio.networthHistory.sort((a, b) => a.date.localeCompare(b.date));
  }

  res.json({
    date,
    index: idx,
    ...value,
  });
});

// 前进一天
app.post('/api/next-day', (req, res) => {
  if (portfolio.currentDateIndex < tradingDays.length - 1) {
    portfolio.currentDateIndex++;
  }
  const date = tradingDays[portfolio.currentDateIndex];
  const value = getPortfolioValue(date);

  // 记录净值
  const point = { date, cash: value.cash, stockValue: value.stockValue, total: value.total };
  const existingIdx = portfolio.networthHistory.findIndex(h => h.date === date);
  if (existingIdx >= 0) {
    portfolio.networthHistory[existingIdx] = point;
  } else {
    portfolio.networthHistory.push(point);
    portfolio.networthHistory.sort((a, b) => a.date.localeCompare(b.date));
  }

  res.json({
    date,
    index: portfolio.currentDateIndex,
    ...value,
  });
});

// 买入
app.post('/api/buy', (req, res) => {
  const { stockCode, shares } = req.body;
  const date = tradingDays[portfolio.currentDateIndex];

  if (!date) return res.status(400).json({ error: '无效日期' });

  const price = getPrice(stockCode, date);
  if (!price) return res.status(400).json({ error: '无法获取价格' });

  const info = allData[stockCode];
  if (!info) return res.status(400).json({ error: '股票不存在' });

  if (shares % 100 !== 0 || shares < 100) {
    return res.status(400).json({ error: 'A股需100股(1手)整数倍买入' });
  }

  const cost = calcBuyCost(price, shares, info.market);
  if (portfolio.cash < cost.total) {
    return res.status(400).json({ error: `现金不足! 需要 ¥${cost.total.toFixed(2)}，当前现金 ¥${portfolio.cash.toFixed(2)}` });
  }

  portfolio.cash -= cost.total;
  const holding = portfolio.holdings[stockCode] || { shares: 0, avgCost: 0 };
  const totalCost = holding.avgCost * holding.shares + cost.total;
  const totalShares = holding.shares + shares;
  portfolio.holdings[stockCode] = { shares: totalShares, avgCost: totalCost / totalShares };

  const txn = {
    id: portfolio.transactions.length + 1,
    date,
    type: '买入',
    stockCode,
    stockName: info.name,
    price,
    shares,
    amount: cost.amount,
    commission: cost.commission,
    transferFee: cost.transferFee,
    stampTax: 0,
    netAmount: -cost.total,
    cashAfter: portfolio.cash,
  };
  portfolio.transactions.push(txn);

  res.json({ success: true, transaction: txn });
});

// 卖出
app.post('/api/sell', (req, res) => {
  const { stockCode, shares } = req.body;
  const date = tradingDays[portfolio.currentDateIndex];

  if (!date) return res.status(400).json({ error: '无效日期' });

  const price = getPrice(stockCode, date);
  if (!price) return res.status(400).json({ error: '无法获取价格' });

  const info = allData[stockCode];
  if (!info) return res.status(400).json({ error: '股票不存在' });

  const holding = portfolio.holdings[stockCode];
  if (!holding || holding.shares < shares) {
    return res.status(400).json({ error: `持仓不足 (当前持有 ${holding ? holding.shares : 0} 股)` });
  }

  if (shares % 100 !== 0 || shares < 100) {
    return res.status(400).json({ error: 'A股需100股(1手)整数倍卖出' });
  }

  const proceeds = calcSellProceeds(price, shares, info.market);
  portfolio.cash += proceeds.total;

  holding.shares -= shares;
  if (holding.shares <= 0) {
    delete portfolio.holdings[stockCode];
  }

  const profitPerShare = price - holding.avgCost;
  const totalProfit = profitPerShare * shares;

  const txn = {
    id: portfolio.transactions.length + 1,
    date,
    type: '卖出',
    stockCode,
    stockName: info.name,
    price,
    shares,
    amount: proceeds.amount,
    commission: proceeds.commission,
    transferFee: proceeds.transferFee,
    stampTax: proceeds.stampTax,
    netAmount: proceeds.total,
    cashAfter: portfolio.cash,
    profit: totalProfit,
  };
  portfolio.transactions.push(txn);

  res.json({ success: true, transaction: txn, profit: totalProfit });
});

// 重置模拟
app.post('/api/reset', (req, res) => {
  resetPortfolio();
  res.json({ success: true, message: '模拟已重置' });
});

// 获取最终报告
app.get('/api/final-report', (req, res) => {
  const value = getPortfolioValue(EVAL_DATE);
  const totalBuyAmount = portfolio.transactions
    .filter(t => t.type === '买入')
    .reduce((sum, t) => sum + Math.abs(t.netAmount), 0);
  const totalSellAmount = portfolio.transactions
    .filter(t => t.type === '卖出')
    .reduce((sum, t) => sum + t.netAmount, 0);
  const totalCommission = portfolio.transactions.reduce((sum, t) => sum + t.commission, 0);
  const totalStampTax = portfolio.transactions.reduce((sum, t) => sum + t.stampTax, 0);
  const totalTransferFee = portfolio.transactions.reduce((sum, t) => sum + (t.transferFee || 0), 0);

  // 最终持仓
  const holdingsDetail = [];
  for (const code of Object.keys(portfolio.holdings)) {
    const h = portfolio.holdings[code];
    if (h.shares <= 0) continue;
    const currentPrice = getPrice(code, EVAL_DATE);
    const marketValue = currentPrice ? currentPrice * h.shares : 0;
    holdingsDetail.push({
      code,
      name: allData[code]?.name || code,
      shares: h.shares,
      avgCost: h.avgCost,
      currentPrice,
      marketValue,
      profit: marketValue - h.avgCost * h.shares,
    });
  }

  res.json({
    evalDate: EVAL_DATE,
    initialCapital: INITIAL_CAPITAL,
    finalCash: value.cash,
    stockValue: value.stockValue,
    totalValue: value.total,
    totalProfit: value.total - INITIAL_CAPITAL,
    totalProfitPct: (value.total - INITIAL_CAPITAL) / INITIAL_CAPITAL * 100,
    holdings: holdingsDetail,
    transactions: portfolio.transactions,
    summary: {
      totalBuyAmount,
      totalSellAmount,
      totalCommission,
      totalStampTax,
      totalTransferFee,
      netCashFlow: totalSellAmount - totalBuyAmount,
    },
  });
});

// 获取技术指标 (MACD, RSI, MA)
app.get('/api/indicators/:code', (req, res) => {
  const { code } = req.params;
  const info = allData[code];
  if (!info) return res.status(404).json({ error: '股票不存在' });

  const closes = info.data.map(r => r.close);
  const dates = info.data.map(r => r.date);

  // EMA 计算
  function calcEMA(data, period) {
    const ema = [];
    const k = 2 / (period + 1);
    for (let i = 0; i < data.length; i++) {
      if (i === 0) { ema.push(data[0]); }
      else { ema.push(data[i] * k + ema[i - 1] * (1 - k)); }
    }
    return ema;
  }

  // MACD (12, 26, 9)
  const ema12 = calcEMA(closes, 12);
  const ema26 = calcEMA(closes, 26);
  const dif = ema12.map((v, i) => v - ema26[i]);
  const dea = calcEMA(dif, 9);
  const macd = dif.map((v, i) => (v - dea[i]) * 2);

  // RSI (14)
  const rsi = [];
  for (let i = 0; i < closes.length; i++) {
    if (i < 14) { rsi.push(null); continue; }
    let gain = 0, loss = 0;
    for (let j = i - 13; j <= i; j++) {
      const diff = closes[j] - closes[j - 1];
      if (diff > 0) gain += diff; else loss -= diff;
    }
    const avgGain = gain / 14;
    const avgLoss = loss / 14;
    rsi.push(avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss));
  }

  // MA (5, 10, 20)
  function calcMA(data, period) {
    const ma = [];
    for (let i = 0; i < data.length; i++) {
      if (i < period - 1) { ma.push(null); continue; }
      let sum = 0;
      for (let j = i - period + 1; j <= i; j++) sum += data[j];
      ma.push(sum / period);
    }
    return ma;
  }

  const ma5 = calcMA(closes, 5);
  const ma10 = calcMA(closes, 10);
  const ma20 = calcMA(closes, 20);

  // 布林带 (20, 2)
  const bollMid = ma20;
  const bollUpper = [];
  const bollLower = [];
  for (let i = 0; i < closes.length; i++) {
    if (i < 19) { bollUpper.push(null); bollLower.push(null); continue; }
    let sum = 0;
    const slice = closes.slice(i - 19, i + 1);
    const mean = slice.reduce((a, b) => a + b, 0) / 20;
    const variance = slice.reduce((s, v) => s + (v - mean) ** 2, 0) / 20;
    const std = Math.sqrt(variance);
    bollUpper.push(mean + 2 * std);
    bollLower.push(mean - 2 * std);
  }

  res.json({
    code,
    name: info.name,
    dates,
    closes,
    macd: { dif, dea, macd },
    rsi,
    ma: { ma5, ma10, ma20 },
    boll: { mid: bollMid, upper: bollUpper, lower: bollLower },
  });
});

// 获取评估指标
app.get('/api/metrics', (req, res) => {
  // 收集所有交易
  const completedTrades = [];
  let buyTrade = null;
  for (const t of portfolio.transactions) {
    if (t.type === '买入') {
      if (buyTrade) {
        // 之前的买入还没配对，跳过
      }
      buyTrade = t;
    } else if (t.type === '卖出' && buyTrade) {
      completedTrades.push({
        buyDate: buyTrade.date,
        sellDate: t.date,
        stockName: t.stockName,
        buyPrice: buyTrade.price,
        sellPrice: t.price,
        shares: Math.min(buyTrade.shares, t.shares),
        profit: t.profit || (t.price - buyTrade.price) * Math.min(buyTrade.shares, t.shares),
        profitPct: ((t.price - buyTrade.price) / buyTrade.price * 100),
      });
      buyTrade = null;
    }
  }

  const totalTrades = completedTrades.length;
  const winTrades = completedTrades.filter(t => t.profit > 0).length;
  const lossTrades = completedTrades.filter(t => t.profit <= 0).length;
  const winRate = totalTrades > 0 ? (winTrades / totalTrades * 100) : 0;
  const avgProfit = totalTrades > 0 ? completedTrades.reduce((s, t) => s + t.profit, 0) / totalTrades : 0;
  const avgWinPct = totalTrades > 0 ? completedTrades.reduce((s, t) => s + t.profitPct, 0) / totalTrades : 0;
  const totalProfit = completedTrades.reduce((s, t) => s + t.profit, 0);
  const totalLoss = completedTrades.filter(t => t.profit <= 0).reduce((s, t) => s - t.profit, 0);
  const totalGain = completedTrades.filter(t => t.profit > 0).reduce((s, t) => s + t.profit, 0);
  const profitFactor = totalLoss > 0 ? totalGain / totalLoss : (totalGain > 0 ? Infinity : 0);

  // 最大回撤计算 (基于净值历史)
  let maxDrawdown = 0;
  let maxDrawdownStart = '';
  let maxDrawdownEnd = '';
  const history = portfolio.networthHistory;
  if (history.length > 1) {
    let peak = history[0].total;
    let peakDate = history[0].date;
    for (const h of history) {
      if (h.total > peak) {
        peak = h.total;
        peakDate = h.date;
      }
      const dd = (peak - h.total) / peak;
      if (dd > maxDrawdown) {
        maxDrawdown = dd;
        maxDrawdownStart = peakDate;
        maxDrawdownEnd = h.date;
      }
    }
  }

  // 夏普比率 (简化: 假设无风险利率为0)
  let sharpeRatio = 0;
  if (history.length > 1) {
    const dailyReturns = [];
    for (let i = 1; i < history.length; i++) {
      const prev = history[i - 1].total;
      if (prev > 0) {
        dailyReturns.push((history[i].total - prev) / prev);
      }
    }
    if (dailyReturns.length > 0) {
      const meanReturn = dailyReturns.reduce((a, b) => a + b, 0) / dailyReturns.length;
      const variance = dailyReturns.reduce((s, r) => s + (r - meanReturn) ** 2, 0) / dailyReturns.length;
      const stdReturn = Math.sqrt(variance);
      sharpeRatio = stdReturn > 0 ? (meanReturn / stdReturn) * Math.sqrt(252) : 0;
    }
  }

  // 线性回归趋势预测 (对总资产)
  let trendSlope = 0;
  let trendR2 = 0;
  if (history.length > 2) {
    const n = history.length;
    const xValues = history.map((_, i) => i);
    const yValues = history.map(h => h.total);
    const sumX = xValues.reduce((a, b) => a + b, 0);
    const sumY = yValues.reduce((a, b) => a + b, 0);
    const sumXY = xValues.reduce((s, x, i) => s + x * yValues[i], 0);
    const sumX2 = xValues.reduce((s, x) => s + x * x, 0);
    const sumY2 = yValues.reduce((s, y) => s + y * y, 0);
    const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);
    const intercept = (sumY - slope * sumX) / n;
    trendSlope = slope;

    // R²
    const yMean = sumY / n;
    const ssRes = yValues.reduce((s, y, i) => s + (y - (slope * xValues[i] + intercept)) ** 2, 0);
    const ssTot = yValues.reduce((s, y) => s + (y - yMean) ** 2, 0);
    trendR2 = ssTot > 0 ? 1 - ssRes / ssTot : 0;
  }

  res.json({
    trades: completedTrades,
    summary: {
      totalTrades,
      winTrades,
      lossTrades,
      winRate,
      avgProfit,
      avgProfitPct: avgWinPct,
      totalProfit,
      profitFactor,
      maxDrawdown,
      maxDrawdownPct: (maxDrawdown * 100),
      maxDrawdownStart,
      maxDrawdownEnd,
      sharpeRatio,
      trendSlope,
      trendR2,
    },
    initialCapital: INITIAL_CAPITAL,
    currentValue: history.length > 0 ? history[history.length - 1].total : INITIAL_CAPITAL,
  });
});

// 获取K线数据 (用于蜡烛图)
app.get('/api/kline/:code', (req, res) => {
  const { code } = req.params;
  const info = allData[code];
  if (!info) return res.status(404).json({ error: '股票不存在' });
  const klineData = info.data.map(r => [r.open, r.close, r.low, r.high]);
  res.json({
    code,
    name: info.name,
    dates: info.data.map(r => r.date),
    kline: klineData,
    volumes: info.data.map(r => r.volume),
  });
});

// ============================================================
// 启动服务
// ============================================================
const PORT = process.env.PORT || 3000;

if (!loadData()) {
  console.log('💡 请先运行: node simulator.js  来获取股票数据');
  process.exit(1);
}

app.listen(PORT, () => {
  console.log(`\n╔══════════════════════════════════════════════════════╗`);
  console.log(`║  🏦 A股模拟炒股系统 - Web可视化版                  ║`);
  console.log(`║                                                    ║`);
  console.log(`║  服务器已启动: http://localhost:${PORT}              ║`);
  console.log(`║  初始资金: ¥${INITIAL_CAPITAL}                          ║`);
  console.log(`║  交易日: ${tradingDays.length} 天 (${START_DATE} ~ ${END_DATE})  ║`);
  console.log(`╚══════════════════════════════════════════════════════╝\n`);
});
