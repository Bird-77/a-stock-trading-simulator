#!/usr/bin/env node
/**
 * 模拟炒股程序 - A股交易模拟器
 *
 * 交易周期: 2026年4月10日 ~ 2026年5月29日
 * 初始资金: ¥5,000 人民币
 * 计算日: 2026年5月30日
 *
 * 数据来源: 腾讯财经历史K线API (前复权)
 */

const https = require('https');
const readline = require('readline');
const fs = require('fs');
const path = require('path');

// ============================================================
// 配置
// ============================================================
const INITIAL_CAPITAL = 5000;
const START_DATE = '2026-04-10';
const END_DATE = '2026-05-29';
const EVAL_DATE = '2026-05-30';
const CACHE_FILE = path.join(__dirname, 'stock_data_cache.json');

// 交易手续费率 (印花税 0.1% 卖出时收取, 佣金 0.03% 最低5元, 过户费 0.001%)
const STAMP_TAX_RATE = 0.001;   // 印花税 (仅卖出)
const COMMISSION_RATE = 0.0003; // 佣金 (买卖双向)
const MIN_COMMISSION = 5;       // 最低佣金
const TRANSFER_FEE_RATE = 0.00001; // 过户费 (买卖双向, 仅上海)

// 股票池 (marketCode: sh=上海, sz=深圳)
// 考虑¥5000本金，加入部分低价股确保可交易
const STOCKS = [
  { code: '600036', marketCode: 'sh600036', name: '招商银行',  market: '1' },
  { code: '601899', marketCode: 'sh601899', name: '紫金矿业',  market: '1' },
  { code: '002415', marketCode: 'sz002415', name: '海康威视',  market: '0' },
  { code: '601318', marketCode: 'sh601318', name: '中国平安',  market: '1' },
  { code: '000725', marketCode: 'sz000725', name: '京东方A',   market: '0' },
  { code: '600010', marketCode: 'sh600010', name: '包钢股份',  market: '1' },
  { code: '000630', marketCode: 'sz000630', name: '铜陵有色',  market: '0' },
  { code: '601988', marketCode: 'sh601988', name: '中国银行',  market: '1' },
  { code: '600519', marketCode: 'sh600519', name: '贵州茅台',  market: '1' },
  { code: '300750', marketCode: 'sz300750', name: '宁德时代',  market: '0' },
];

// ============================================================
// 工具函数
// ============================================================
function formatMoney(n) {
  return '¥' + n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function formatDate(dateStr) {
  const d = new Date(dateStr);
  const weekdays = ['日', '一', '二', '三', '四', '五', '六'];
  return `${dateStr} 周${weekdays[d.getDay()]}`;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// HTTP GET 请求
function httpGet(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(data));
      res.on('error', reject);
    }).on('error', reject);
  });
}

// ============================================================
// 数据获取 - 从腾讯财经API拉取历史K线
// ============================================================
async function fetchStockData(stock) {
  // 腾讯K线API: param=marketCode,day,start,end,limit,qfq
  const url = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=` +
    `${stock.marketCode},day,${START_DATE},${END_DATE},200,qfq`;

  try {
    const raw = await httpGet(url);
    const json = JSON.parse(raw);

    // 数据在 data[marketCode].qfqday 或 data[marketCode].day
    const stockData = json.data?.[stock.marketCode];
    if (!stockData) {
      console.log(`  ⚠ ${stock.name}(${stock.code}): 无数据`);
      return [];
    }

    const klines = stockData.qfqday || stockData.day || [];
    // 过滤时间范围
    const records = klines
      .filter(row => row[0] >= START_DATE && row[0] <= END_DATE)
      .map(row => ({
        date: row[0],                  // 日期
        open: parseFloat(row[1]),      // 开盘
        close: parseFloat(row[2]),     // 收盘
        high: parseFloat(row[3]),      // 最高
        low: parseFloat(row[4]),       // 最低
        volume: parseFloat(row[5]),    // 成交量(手)
      }));

    console.log(`  ✓ ${stock.name}(${stock.code}): ${records.length} 条记录`);
    return records;
  } catch (err) {
    console.log(`  ✗ ${stock.name}(${stock.code}): 获取失败 - ${err.message}`);
    return [];
  }
}

async function fetchAllData() {
  console.log('\n📡 正在从腾讯财经获取历史股票数据...');
  console.log(`   时间范围: ${START_DATE} ~ ${END_DATE}\n`);

  const allData = {};
  for (const stock of STOCKS) {
    const data = await fetchStockData(stock);
    allData[stock.code] = {
      name: stock.name,
      market: stock.market,
      code: stock.code,
      data: data,
    };
    await sleep(200); // 避免请求过快
  }

  return allData;
}

// ============================================================
// 构建交易日历
// ============================================================
function buildTradingCalendar(allData) {
  const dateSet = new Set();
  for (const stockCode of Object.keys(allData)) {
    for (const record of allData[stockCode].data) {
      dateSet.add(record.date);
    }
  }
  const dates = Array.from(dateSet).sort();
  return dates.filter(d => d >= START_DATE && d <= END_DATE);
}

// 获取某天某股票的价格 (返回收盘价, 若无数据返回null)
function getPrice(allData, stockCode, date) {
  const stockInfo = allData[stockCode];
  if (!stockInfo) return null;
  const record = stockInfo.data.find(r => r.date === date);
  return record ? record.close : null;
}

// 获取某天所有可用股票的价格
function getDailyPrices(allData, date) {
  const prices = {};
  for (const stockCode of Object.keys(allData)) {
    const price = getPrice(allData, stockCode, date);
    if (price !== null && price > 0) {
      prices[stockCode] = {
        name: allData[stockCode].name,
        code: stockCode,
        price: price,
      };
    }
  }
  return prices;
}

// ============================================================
// 交易计算
// ============================================================
function calcBuyCost(price, shares, market) {
  const amount = price * shares;
  const commission = Math.max(amount * COMMISSION_RATE, MIN_COMMISSION);
  const transferFee = market === '1' ? amount * TRANSFER_FEE_RATE : 0;
  return {
    amount: amount,
    commission: commission,
    transferFee: transferFee,
    total: amount + commission + transferFee,
  };
}

function calcSellProceeds(price, shares, market) {
  const amount = price * shares;
  const stampTax = amount * STAMP_TAX_RATE;
  const commission = Math.max(amount * COMMISSION_RATE, MIN_COMMISSION);
  const transferFee = market === '1' ? amount * TRANSFER_FEE_RATE : 0;
  return {
    amount: amount,
    stampTax: stampTax,
    commission: commission,
    transferFee: transferFee,
    total: amount - stampTax - commission - transferFee,
  };
}

// ============================================================
// 持仓管理
// ============================================================
class Portfolio {
  constructor(initialCash) {
    this.cash = initialCash;
    this.holdings = {};  // { stockCode: { shares, avgCost } }
    this.transactions = [];
  }

  getStockHolding(stockCode) {
    return this.holdings[stockCode] || { shares: 0, avgCost: 0 };
  }

  buy(stockCode, stockName, price, shares, market, date) {
    const cost = calcBuyCost(price, shares, market);
    if (this.cash < cost.total) {
      return { success: false, reason: '现金不足', cost: cost };
    }

    this.cash -= cost.total;

    const holding = this.getStockHolding(stockCode);
    const totalCost = holding.avgCost * holding.shares + cost.total;
    const totalShares = holding.shares + shares;
    this.holdings[stockCode] = {
      shares: totalShares,
      avgCost: totalShares > 0 ? totalCost / totalShares : 0,
    };

    const txn = {
      id: this.transactions.length + 1,
      date: date,
      type: '买入',
      stockCode: stockCode,
      stockName: stockName,
      price: price,
      shares: shares,
      amount: cost.amount,
      commission: cost.commission,
      transferFee: cost.transferFee,
      stampTax: 0,
      netAmount: -cost.total,
      cashAfter: this.cash,
    };
    this.transactions.push(txn);
    return { success: true, txn: txn };
  }

  sell(stockCode, stockName, price, shares, market, date) {
    const holding = this.getStockHolding(stockCode);
    if (holding.shares < shares) {
      return { success: false, reason: `持仓不足 (持有 ${holding.shares} 股)` };
    }

    const proceeds = calcSellProceeds(price, shares, market);
    this.cash += proceeds.total;

    holding.shares -= shares;
    if (holding.shares <= 0) {
      delete this.holdings[stockCode];
    } else {
      this.holdings[stockCode] = holding;
    }

    const txn = {
      id: this.transactions.length + 1,
      date: date,
      type: '卖出',
      stockCode: stockCode,
      stockName: stockName,
      price: price,
      shares: shares,
      amount: proceeds.amount,
      commission: proceeds.commission,
      transferFee: proceeds.transferFee,
      stampTax: proceeds.stampTax,
      netAmount: proceeds.total,
      cashAfter: this.cash,
    };
    this.transactions.push(txn);
    return { success: true, txn: txn };
  }

  getTotalValue(allData, date) {
    let stockValue = 0;
    for (const stockCode of Object.keys(this.holdings)) {
      const price = getPrice(allData, stockCode, date);
      if (price !== null) {
        stockValue += price * this.holdings[stockCode].shares;
      }
    }
    return {
      cash: this.cash,
      stockValue: stockValue,
      total: this.cash + stockValue,
    };
  }

  getHoldingsSummary(allData, date) {
    const holdings = [];
    for (const stockCode of Object.keys(this.holdings)) {
      const h = this.holdings[stockCode];
      if (h.shares <= 0) continue;
      const currentPrice = getPrice(allData, stockCode, date);
      const marketValue = currentPrice !== null ? currentPrice * h.shares : 0;
      const costBasis = h.avgCost * h.shares;
      const profit = marketValue - costBasis;
      const profitPct = costBasis > 0 ? (profit / costBasis * 100) : 0;
      holdings.push({
        stockCode: stockCode,
        stockName: allData[stockCode]?.name || stockCode,
        shares: h.shares,
        avgCost: h.avgCost,
        currentPrice: currentPrice,
        costBasis: costBasis,
        marketValue: marketValue,
        profit: profit,
        profitPct: profitPct,
      });
    }
    return holdings;
  }
}

// ============================================================
// 交互界面
// ============================================================
const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

function ask(question) {
  return new Promise(resolve => rl.question(question, resolve));
}

function printSeparator(char = '─', len = 70) {
  console.log(char.repeat(len));
}

function printHeader() {
  console.clear();
  console.log('\n' + '='.repeat(70));
  console.log('  🏦  A股模拟炒股系统');
  console.log('='.repeat(70));
  console.log(`  初始资金: ${formatMoney(INITIAL_CAPITAL)}`);
  console.log(`  交易周期: ${START_DATE} ~ ${END_DATE}`);
  console.log(`  收益计算日: ${EVAL_DATE}`);
  console.log('='.repeat(70));
}

function printStockPrices(prices) {
  console.log('\n📊 今日股票行情 (收盘价):');
  printSeparator();
  console.log('  代码      名称        价格(¥)');
  printSeparator('  -', 50);
  const sorted = Object.values(prices).sort((a, b) => a.code.localeCompare(b.code));
  for (const s of sorted) {
    const codeDisplay = s.code.startsWith('6') ? `SH${s.code}` : `SZ${s.code}`;
    console.log(`  ${codeDisplay}  ${s.name.padEnd(8, ' ')}  ${formatMoney(s.price)}`);
  }
  printSeparator();
}

function printPortfolio(portfolio, allData, date) {
  const value = portfolio.getTotalValue(allData, date);
  const holdings = portfolio.getHoldingsSummary(allData, date);

  console.log('\n💼 当前持仓:');
  printSeparator();
  console.log(`  现金: ${formatMoney(value.cash)}`);
  console.log(`  股票市值: ${formatMoney(value.stockValue)}`);
  console.log(`  总资产: ${formatMoney(value.total)}`);
  console.log(`  总盈亏: ${formatMoney(value.total - INITIAL_CAPITAL)} (${((value.total - INITIAL_CAPITAL) / INITIAL_CAPITAL * 100).toFixed(2)}%)`);

  if (holdings.length > 0) {
    console.log('\n  持仓明细:');
    printSeparator('  -', 60);
    for (const h of holdings) {
      const sign = h.profit >= 0 ? '+' : '';
      console.log(`  ${h.stockName}(${h.stockCode}) | 持有:${h.shares}股 | 成本:${formatMoney(h.avgCost)} | 现价:${formatMoney(h.currentPrice)} | 盈亏:${sign}${formatMoney(h.profit)} (${sign}${h.profitPct.toFixed(2)}%)`);
    }
  }
  printSeparator();
}

// ============================================================
// 主模拟流程
// ============================================================
async function runSimulation(allData, tradingDays) {
  const portfolio = new Portfolio(INITIAL_CAPITAL);
  let currentDayIndex = 0;
  let skipToEnd = false;

  console.log(`\n📅 共有 ${tradingDays.length} 个交易日\n`);

  for (let i = 0; i < tradingDays.length; i++) {
    if (skipToEnd) break;

    const date = tradingDays[i];
    currentDayIndex = i;

    // 检查这天是否有可交易的数据
    const prices = getDailyPrices(allData, date);
    const availableStocks = Object.keys(prices);

    if (availableStocks.length === 0) continue;

    printHeader();
    console.log(`\n📅 当前日期: ${formatDate(date)}  (第 ${i + 1}/${tradingDays.length} 天)`);
    printStockPrices(prices);
    printPortfolio(portfolio, allData, date);

    console.log('\n🎯 操作选项:');
    console.log('  [B] 买入股票');
    console.log('  [S] 卖出股票');
    console.log('  [N] 进入下一个交易日');
    console.log('  [J] 跳到指定日期');
    console.log('  [E] 跳到最后一个交易日');
    console.log('  [Q] 退出模拟并计算收益');
    console.log('  [H] 查看交易历史');

    const choice = (await ask('\n👉 请选择操作: ')).trim().toUpperCase();

    switch (choice) {
      case 'B': {
        // 买入
        console.log('\n可买入的股票:');
        const sorted = Object.values(prices).sort((a, b) => a.code.localeCompare(b.code));
        sorted.forEach((s, idx) => {
          const maxShares = Math.floor(portfolio.cash / s.price);
          console.log(`  [${idx + 1}] ${s.code} ${s.name} - ${formatMoney(s.price)} (最多可买${maxShares >= 100 ? Math.floor(maxShares/100)*100 : 0}股/100股整倍数)`);
        });

        const stockChoice = await ask('请选择股票编号 (0=返回): ');
        const stockIdx = parseInt(stockChoice) - 1;
        if (isNaN(stockIdx) || stockIdx < 0 || stockIdx >= sorted.length) break;

        const selected = sorted[stockIdx];
        const maxShares = Math.floor(portfolio.cash / selected.price);
        const maxLots = Math.floor(maxShares / 100);

        if (maxLots <= 0) {
          console.log(`\n⚠ 资金不足，无法买入 ${selected.name}`);
          await ask('\n按回车继续...');
          break;
        }

        console.log(`\n${selected.name}(${selected.code}) 当前价格: ${formatMoney(selected.price)}`);
        console.log(`可用资金: ${formatMoney(portfolio.cash)}`);
        console.log(`最多可买: ${maxLots * 100} 股 (${maxLots}手, A股100股起买, 100股整数倍)`);

        const sharesInput = await ask(`请输入买入股数 (100的整数倍, 0=返回): `);
        const shares = parseInt(sharesInput);
        if (isNaN(shares) || shares <= 0) break;
        if (shares % 100 !== 0) {
          console.log('\n⚠ A股必须以100股(1手)为整数倍买入!');
          await ask('\n按回车继续...');
          break;
        }

        const market = allData[selected.code]?.market || '0';
        const result = portfolio.buy(selected.code, selected.name, selected.price, shares, market, date);

        if (result.success) {
          console.log(`\n✅ 买入成功!`);
          console.log(`   ${selected.name}: ${shares}股 @ ${formatMoney(selected.price)}`);
          console.log(`   成交金额: ${formatMoney(result.txn.amount)}`);
          console.log(`   佣金: ${formatMoney(result.txn.commission)}`);
          console.log(`   过户费: ${formatMoney(result.txn.transferFee || 0)}`);
          console.log(`   总支出: ${formatMoney(Math.abs(result.txn.netAmount))}`);
          console.log(`   剩余现金: ${formatMoney(portfolio.cash)}`);
        } else {
          console.log(`\n❌ 买入失败: ${result.reason}`);
        }
        await ask('\n按回车继续...');
        break;
      }

      case 'S': {
        // 卖出
        const holdings = portfolio.getHoldingsSummary(allData, date);
        if (holdings.length === 0) {
          console.log('\n⚠ 当前没有持仓可以卖出');
          await ask('\n按回车继续...');
          break;
        }

        console.log('\n可卖出的持仓:');
        holdings.forEach((h, idx) => {
          const sign = h.profit >= 0 ? '+' : '';
          console.log(`  [${idx + 1}] ${h.stockName}(${h.stockCode}) - 持有${h.shares}股 | 成本${formatMoney(h.avgCost)} | 现价${formatMoney(h.currentPrice)} | 盈亏${sign}${formatMoney(h.profit)}`);
        });

        const stockChoice = await ask('请选择要卖出的股票编号 (0=返回): ');
        const stockIdx = parseInt(stockChoice) - 1;
        if (isNaN(stockIdx) || stockIdx < 0 || stockIdx >= holdings.length) break;

        const selected = holdings[stockIdx];
        console.log(`\n${selected.stockName}(${selected.stockCode}) 当前价格: ${formatMoney(selected.currentPrice)}`);
        console.log(`持有: ${selected.shares}股 | 成本: ${formatMoney(selected.avgCost)}`);

        const sharesInput = await ask(`请输入卖出股数 (最大${selected.shares}股, 100的整数倍, 0=返回): `);
        const shares = parseInt(sharesInput);
        if (isNaN(shares) || shares <= 0) break;
        if (shares % 100 !== 0) {
          console.log('\n⚠ A股必须以100股(1手)为整数倍卖出!');
          await ask('\n按回车继续...');
          break;
        }
        if (shares > selected.shares) {
          console.log(`\n⚠ 持仓不足，当前仅持有 ${selected.shares} 股`);
          await ask('\n按回车继续...');
          break;
        }

        const market = allData[selected.stockCode]?.market || '0';
        const result = portfolio.sell(selected.stockCode, selected.stockName, selected.currentPrice, shares, market, date);

        if (result.success) {
          console.log(`\n✅ 卖出成功!`);
          console.log(`   ${selected.stockName}: ${shares}股 @ ${formatMoney(selected.currentPrice)}`);
          console.log(`   成交金额: ${formatMoney(result.txn.amount)}`);
          console.log(`   印花税: ${formatMoney(result.txn.stampTax)}`);
          console.log(`   佣金: ${formatMoney(result.txn.commission)}`);
          console.log(`   过户费: ${formatMoney(result.txn.transferFee || 0)}`);
          console.log(`   实际到账: ${formatMoney(result.txn.netAmount)}`);
          console.log(`   剩余现金: ${formatMoney(portfolio.cash)}`);

          // 计算这笔交易的盈亏
          const profitPerShare = selected.currentPrice - selected.avgCost;
          const totalProfit = profitPerShare * shares;
          const sign = totalProfit >= 0 ? '+' : '';
          console.log(`   📈 本笔盈亏: ${sign}${formatMoney(totalProfit)}`);
        } else {
          console.log(`\n❌ 卖出失败: ${result.reason}`);
        }
        await ask('\n按回车继续...');
        break;
      }

      case 'N':
        // 进入下一个交易日
        continue;

      case 'J': {
        // 跳转到指定日期
        console.log('\n可用的交易日:');
        tradingDays.forEach((d, idx) => {
          console.log(`  [${idx + 1}] ${formatDate(d)}`);
        });
        const dayInput = await ask(`请输入交易日序号 (1-${tradingDays.length}, 0=返回): `);
        const dayIdx = parseInt(dayInput) - 1;
        if (isNaN(dayIdx) || dayIdx < 0 || dayIdx >= tradingDays.length) break;
        i = dayIdx - 1; // loop will increment
        console.log(`\n跳转到 ${tradingDays[dayIdx]} 周${['日','一','二','三','四','五','六'][new Date(tradingDays[dayIdx]).getDay()]}`);
        await ask('\n按回车继续...');
        break;
      }

      case 'E':
        skipToEnd = true;
        break;

      case 'H': {
        // 查看交易历史
        console.log('\n📋 交易历史:');
        if (portfolio.transactions.length === 0) {
          console.log('  暂无交易记录');
        } else {
          printSeparator();
          for (const t of portfolio.transactions) {
            console.log(`  #${t.id} ${t.date} ${t.type} ${t.stockName}(${t.stockCode}) ${t.shares}股 @ ${formatMoney(t.price)} | ${t.type === '买入' ? '支出' : '收入'}: ${formatMoney(Math.abs(t.netAmount))} | 余额: ${formatMoney(t.cashAfter)}`);
          }
          printSeparator();
        }
        await ask('\n按回车继续...');
        break;
      }

      case 'Q':
        skipToEnd = true;
        break;

      default:
        console.log('\n⚠ 无效操作，请重新选择');
        await ask('\n按回车继续...');
        break;
    }
  }

  // 最终计算日 - 2026年5月30日
  return { portfolio, lastDate: tradingDays[tradingDays.length - 1] || END_DATE };
}

// ============================================================
// 最终报告
// ============================================================
function printFinalReport(portfolio, allData) {
  console.clear();
  console.log('\n' + '='.repeat(70));
  console.log('  📊  模拟炒股 - 最终收益报告');
  console.log('='.repeat(70));

  const value = portfolio.getTotalValue(allData, EVAL_DATE);
  const totalProfit = value.total - INITIAL_CAPITAL;
  const totalProfitPct = (totalProfit / INITIAL_CAPITAL) * 100;
  const holdings = portfolio.getHoldingsSummary(allData, EVAL_DATE);

  console.log(`\n📅 评估日期: ${formatDate(EVAL_DATE)}`);
  console.log(`💰 初始资金: ${formatMoney(INITIAL_CAPITAL)}`);
  console.log(`💵 最终现金: ${formatMoney(value.cash)}`);
  console.log(`📈 股票市值: ${formatMoney(value.stockValue)}`);
  printSeparator('━');
  console.log(`🏆 总资产:    ${formatMoney(value.total)}`);
  const sign = totalProfit >= 0 ? '📈 盈利' : '📉 亏损';
  const absSign = totalProfit >= 0 ? '+' : '';
  console.log(`${sign}:    ${absSign}${formatMoney(totalProfit)} (${absSign}${totalProfitPct.toFixed(2)}%)`);
  printSeparator('━');

  // 持股明细
  if (holdings.length > 0) {
    console.log('\n📦 最终持仓:');
    printSeparator();
    for (const h of holdings) {
      const sign = h.profit >= 0 ? '+' : '';
      console.log(`  ${h.stockName}(${h.stockCode})`);
      console.log(`    持股: ${h.shares}股 | 成本价: ${formatMoney(h.avgCost)} | 现价: ${formatMoney(h.currentPrice || 0)}`);
      console.log(`    市值: ${formatMoney(h.marketValue)} | 盈亏: ${sign}${formatMoney(h.profit)} (${sign}${h.profitPct.toFixed(2)}%)`);
    }
    printSeparator();
  }

  // 全部交易记录
  console.log('\n📋 全部交易记录:');
  let totalBuyAmount = 0;
  let totalSellAmount = 0;
  let totalCommission = 0;
  let totalStampTax = 0;
  let totalTransferFee = 0;

  if (portfolio.transactions.length === 0) {
    console.log('  无任何交易');
  } else {
    printSeparator();

    for (const t of portfolio.transactions) {
      const typeLabel = t.type === '买入' ? '🟢买' : '🔴卖';
      const amtLabel = t.type === '买入' ? '支出' : '收入';
      console.log(`  #${String(t.id).padStart(3, '0')} ${t.date} ${typeLabel} ${t.stockName.padEnd(6, ' ')}(${t.stockCode}) ${String(t.shares).padStart(4, ' ')}股 @ ${formatMoney(t.price).padStart(10, ' ')} | ${amtLabel}: ${formatMoney(Math.abs(t.netAmount))}`);
      console.log(`       佣金:${formatMoney(t.commission)} 印花税:${formatMoney(t.stampTax)} 过户费:${formatMoney(t.transferFee || 0)}`);

      if (t.type === '买入') {
        totalBuyAmount += Math.abs(t.netAmount);
      } else {
        totalSellAmount += t.netAmount;
      }
      totalCommission += t.commission;
      totalStampTax += t.stampTax;
      totalTransferFee += t.transferFee || 0;
    }
    printSeparator();
    console.log(`  总买入金额: ${formatMoney(totalBuyAmount)}`);
    console.log(`  总卖出金额: ${formatMoney(totalSellAmount)}`);
    console.log(`  总佣金: ${formatMoney(totalCommission)}`);
    console.log(`  总印花税: ${formatMoney(totalStampTax)}`);
    console.log(`  总过户费: ${formatMoney(totalTransferFee)}`);
    const netTradeResult = totalSellAmount - totalBuyAmount;
    const tradeSign = netTradeResult >= 0 ? '+' : '';
    console.log(`  交易净现金流: ${tradeSign}${formatMoney(netTradeResult)}`);
  }

  // 收益分析
  printSeparator('━');
  console.log('\n📈 收益分析:');
  console.log(`  初始现金: ${formatMoney(INITIAL_CAPITAL)}`);
  console.log(`  当前现金: ${formatMoney(value.cash)}`);
  console.log(`  未实现股票市值: ${formatMoney(value.stockValue)}`);
  if (portfolio.transactions.length > 0) {
    const realizedPL = totalSellAmount - totalBuyAmount;
    const sign = realizedPL >= 0 ? '+' : '';
    console.log(`  已实现盈亏: ${sign}${formatMoney(realizedPL)}`);
  }
  console.log(`  总收益率: ${totalProfit >= 0 ? '+' : ''}${totalProfitPct.toFixed(2)}%`);

  console.log('\n' + '='.repeat(70));
  console.log('  模拟炒股结束，感谢参与！');
  console.log('='.repeat(70) + '\n');
}

// ============================================================
// 自动交易策略 (--auto 模式)
//   策略: 趋势跟随+回调买入
//   - 筛选处于上升趋势的股票 (10日涨幅 > 0)
//   - 在回调日买入 (当日跌幅 > 1%)
//   - 盈利5%止盈 或 亏损3%止损
//   - 最后交易日全部清仓
// ============================================================
function calcReturn(prices, idx, lookback) {
  if (idx < lookback) return null;
  const past = prices[idx - lookback];
  const current = prices[idx];
  if (!past || past === 0) return null;
  return (current - past) / past;
}

async function runAutoStrategy(allData, tradingDays) {
  const portfolio = new Portfolio(INITIAL_CAPITAL);
  const TAKE_PROFIT = 0.05;   // 止盈 5%
  const STOP_LOSS = -0.03;    // 止损 -3%
  const MAX_POSITIONS = 3;    // 最多同时持有3只股票
  const MIN_CASH_RESERVE = 200; // 保留最少现金

  console.log('\n🤖 自动交易模式启动...');
  console.log('   策略: 趋势跟随 + 回调买入');
  console.log('   规则: 上升趋势(10日涨幅>0)的股票在回调日(当日跌>1%)买入');
  console.log('         盈利+5%止盈 | 亏损-3%止损 | 最多持有3只 | 最后一日清仓');
  printSeparator('━');

  let tradesLog = [];

  for (let di = 0; di < tradingDays.length; di++) {
    const date = tradingDays[di];
    const isLastDay = (di === tradingDays.length - 1);

    // === 先检查止盈止损 ===
    const holdings = portfolio.getHoldingsSummary(allData, date);
    for (const h of holdings) {
      const profitPct = h.profitPct / 100;
      const info = allData[h.stockCode];
      let sellReason = null;

      if (isLastDay) {
        sellReason = '期末清仓';
      } else if (profitPct >= TAKE_PROFIT) {
        sellReason = `止盈 (+${(profitPct*100).toFixed(1)}%)`;
      } else if (profitPct <= STOP_LOSS) {
        sellReason = `止损 (${(profitPct*100).toFixed(1)}%)`;
      }

      if (sellReason && h.shares >= 100) {
        const lots = Math.floor(h.shares / 100) * 100;
        if (lots > 0) {
          const result = portfolio.sell(h.stockCode, info.name, h.currentPrice, lots, info.market, date);
          if (result.success) {
            const tradeProfit = (h.currentPrice - h.avgCost) * lots;
            const sign = tradeProfit >= 0 ? '+' : '';
            tradesLog.push(`  🔴 ${date} 卖出 ${info.name}: ${lots}股 @ ${formatMoney(h.currentPrice)} | ${sellReason} | 盈亏:${sign}${formatMoney(tradeProfit)}`);
            console.log(tradesLog[tradesLog.length - 1]);
          }
        }
      }
    }

    // === 买入决策 (非最后一天) ===
    if (!isLastDay) {
      const currentHoldingsCount = Object.keys(portfolio.holdings).length;
      const slots = MAX_POSITIONS - currentHoldingsCount;
      if (slots > 0 && portfolio.cash > MIN_CASH_RESERVE + 200) {
        // 筛选可买入的股票
        const candidates = [];
        const usableCash = portfolio.cash - MIN_CASH_RESERVE;
        const cashPerSlot = usableCash / slots;

        for (const stockCode of Object.keys(allData)) {
          // 跳过已持有的
          if (portfolio.holdings[stockCode]) continue;

          const data = allData[stockCode].data;
          // 找到当前日期在数据中的索引
          const idx = data.findIndex(r => r.date === date);
          if (idx < 10) continue; // 需要至少10天历史

          const closes = data.map(r => r.close);
          const ret10d = calcReturn(closes, idx, 10);   // 10日趋势
          const ret1d = calcReturn(closes, idx, 1);      // 当日涨跌

          if (ret10d === null || ret1d === null) continue;

          // 确保买得起至少100股
          const minCost = closes[idx] * 100 * 1.01; // 预留1%手续费
          if (minCost > cashPerSlot) continue;

          // 条件: 中期上升趋势 + 短期回调
          if (ret10d > 0.01 && ret1d < -0.01) {
            candidates.push({
              stockCode,
              name: allData[stockCode].name,
              price: closes[idx],
              ret10d,
              ret1d,
              market: allData[stockCode].market,
            });
          }
        }

        // 按回调幅度排序(跌最多的优先)
        candidates.sort((a, b) => a.ret1d - b.ret1d);

        // 买入top候选
        for (let c = 0; c < Math.min(slots, candidates.length); c++) {
          const cand = candidates[c];
          const allocCash = usableCash / (slots - c); // 动态分配剩余资金
          const maxShares = Math.floor(allocCash / cand.price / 100) * 100;

          if (maxShares >= 100) {
            const result = portfolio.buy(cand.stockCode, cand.name, cand.price, maxShares, cand.market, date);
            if (result.success) {
              console.log(`  🟢 ${date} 买入 ${cand.name}: ${maxShares}股 @ ${formatMoney(cand.price)} | 10日趋势:${(cand.ret10d*100).toFixed(1)}% | 当日跌:${(cand.ret1d*100).toFixed(1)}% | 支出 ${formatMoney(Math.abs(result.txn.netAmount))}`);
            }
          }
        }
      }
    }

    // === 每日状态 (每5天或首尾日显示) ===
    if (di === 0 || di === tradingDays.length - 1 || di % 5 === 0) {
      const val = portfolio.getTotalValue(allData, date);
      const holdCount = Object.keys(portfolio.holdings).length;
      const profit = val.total - INITIAL_CAPITAL;
      const sign = profit >= 0 ? '+' : '';
      console.log(`\n📅 ${formatDate(date)} (第${di+1}/${tradingDays.length}天) | 💰现金:${formatMoney(val.cash)} | 📈市值:${formatMoney(val.stockValue)} | 🏆总资产:${formatMoney(val.total)} (${sign}${(profit/INITIAL_CAPITAL*100).toFixed(1)}%) | 持仓${holdCount}只`);
    }
  }

  return portfolio;
}

// ============================================================
// 程序入口
// ============================================================
async function main() {
  const args = process.argv.slice(2);
  const isAuto = args.includes('--auto') || args.includes('-a');

  console.clear();
  console.log('\n╔══════════════════════════════════════════════════════════════════╗');
  console.log('║            🏦  A股模拟炒股系统 v1.0                            ║');
  console.log('║                                                                ║');
  console.log('║  初始资金: ¥5,000.00   交易周期: 2026.04.10 ~ 2026.05.29      ║');
  console.log('║  股票池: 招商银行, 紫金矿业, 海康威视, 中国平安, 京东方A      ║');
  console.log('║          包钢股份, 铜陵有色, 中国银行, 贵州茅台, 宁德时代      ║');
  console.log('║  数据来源: 腾讯财经历史K线 (前复权)                           ║');
  if (isAuto) {
    console.log('║  运行模式: 🤖 自动交易 (双均线交叉策略)                       ║');
  }
  console.log('╚══════════════════════════════════════════════════════════════════╝');

  // 1. 获取数据
  let allData;
  // 尝试从缓存加载
  if (fs.existsSync(CACHE_FILE)) {
    console.log('\n📂 发现缓存数据文件，正在加载...');
    try {
      allData = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf-8'));
      console.log('✅ 缓存数据加载成功');
    } catch (e) {
      console.log('⚠ 缓存数据损坏，将重新获取');
      allData = null;
    }
  }

  if (!allData) {
    allData = await fetchAllData();
    // 保存缓存
    try {
      fs.writeFileSync(CACHE_FILE, JSON.stringify(allData, null, 2));
      console.log('\n💾 数据已缓存至 stock_data_cache.json');
    } catch (e) {
      // 忽略缓存写入失败
    }
  }

  // 2. 构建交易日历
  const tradingDays = buildTradingCalendar(allData);
  if (tradingDays.length === 0) {
    console.log('\n❌ 错误: 在指定时间段内没有找到任何交易日数据');
    console.log('   请检查网络连接或股票代码是否正确');
    process.exit(1);
  }

  // 3. 检查各股票数据完整性
  console.log('\n📊 数据概览:');
  for (const stockCode of Object.keys(allData).sort()) {
    const info = allData[stockCode];
    const days = info.data ? info.data.length : 0;
    const firstPrice = info.data?.[0]?.close;
    const lastPrice = info.data?.[info.data.length - 1]?.close;
    const change = firstPrice && lastPrice ? ((lastPrice - firstPrice) / firstPrice * 100) : 0;
    const changeStr = change >= 0 ? `+${change.toFixed(2)}%` : `${change.toFixed(2)}%`;
    console.log(`  ${info.name.padEnd(8)}(${stockCode}): ${days}天 | ${formatMoney(firstPrice)} → ${formatMoney(lastPrice)} | ${changeStr}`);
  }
  console.log(`  总计: ${tradingDays.length} 个交易日`);

  // 4. 运行模拟
  let portfolio;
  if (isAuto) {
    portfolio = await runAutoStrategy(allData, tradingDays);
    printFinalReport(portfolio, allData);
  } else {
    console.log('\n' + '='.repeat(70));
    console.log('  模拟开始! 每个交易日你可以查看行情并做出交易决策');
    console.log('  规则: A股100股(1手)起买，以100股为整数倍交易');
    console.log('  费用: 印花税0.1%(仅卖出) | 佣金0.03%(最低5元) | 过户费0.001%');
    console.log('='.repeat(70));

    await ask('\n按回车开始模拟...');
    const result = await runSimulation(allData, tradingDays);
    portfolio = result.portfolio;
    printFinalReport(portfolio, allData);
  }

  rl.close();
}

// 运行
main().catch(err => {
  console.error('\n❌ 程序出错:', err.message);
  console.error(err.stack);
  rl.close();
  process.exit(1);
});
