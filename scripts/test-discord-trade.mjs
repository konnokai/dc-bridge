// 模擬股票交易規則的離線回歸：不需要 Discord、不需要 DSH、不需要網路。
//   node scripts/test-discord-trade.mjs
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { openTradeDb } from '../src/core/discord-trade-db.mjs';
import {
  createTradeService,
  feeCents,
  formatTwd,
  limitPrices,
  marketState,
  pickPlayerIdentity,
  playerAccountId,
  taxCents,
  tickCents,
} from '../src/core/discord-trade.mjs';
import { isOrdinaryStockCode, listSymbols, resolveSymbol } from '../src/core/trade-symbols.mjs';
// 守衛的 web 上限會讀 state/discord-trade-limits.json；測試指到不存在的檔案，不受本機設定影響。
process.env.DC_TRADE_LIMITS_FILE = path.join(os.tmpdir(), 'dc-bridge-test-trade-limits-missing.json');
const { apply: applyToolRestrict } = await import('../plugins/dc-agent-presets/dc-tool-restrict.mjs');
import { createQuoteProvider } from '../src/core/quote-provider.mjs';

let failures = 0;
function ok(cond, label) {
  if (cond) console.log(`✅ ${label}`);
  else { failures += 1; console.error(`❌ ${label}`); }
}

const TRADE = {
  enabled: true,
  allowedGuilds: [],
  allowedChannels: [],
  startingCash: 1_000_000,
  maxOrderPct: 30,
  reserveBufferPct: 5,
  fees: { twFeeRate: 0.001425, twTaxRate: 0.003, twEtfTaxRate: 0.001, minFee: 0 },
  slippageRate: 0,
  fx: { source: 'daily', spreadRate: 0.001 },
  settlement: { twCheckMinutes: 10, twSettleAfter: '00:00' },
  bot: {
    enabled: true,
    market: 'TW',
    announceChannelId: '',
    preset: 'dc-trader',
    maxTurnsPerDay: 1,
    maxTradesPerDay: 1,
    minIntervalMin: 60,
    maxOutputTokens: 500,
    maxTokensPerDay: 20_000,
    maxWebSearchesPerTurn: 3,
    maxWebFetchesPerTurn: 2,
    review: { enabled: true, after: '19:10' },
  },
};

function harness({ holidays = new Set(), config = TRADE, listed = {} } = {}) {
  const db = openTradeDb(':memory:');
  let clock = new Date('2026-11-05T02:00:00.000Z'); // 台北 10:00，盤中
  let quote = {
    symbol: '2330',
    name: '台積電',
    exchange: 'TWSE',
    source: 'test',
    date: '2026-11-05',
    closeCents: 100_000,
    changeCents: 0,
    referenceCents: 100_000,
    asOf: '2026-11-05 13:30',
  };
  let lookupCalls = 0;
  const quotes = {
    async getLatest() { return quote; },
    async getForDate(_entry, date) { return quote.date === date ? quote : null; },
    async getHolidays() { return new Set(); },
    // 官方行情裡有、但商品主檔沒收錄的標的；模擬 quote-provider 的反查。
    async lookup(query) {
      lookupCalls += 1;
      return listed[String(query ?? '').trim()] ?? null;
    },
    async search(query) {
      const needle = String(query ?? '').trim().toLowerCase();
      if (!needle) return [];
      return Object.values(listed).filter((row) => row.symbol.toLowerCase().includes(needle)
        || row.name.toLowerCase().includes(needle));
    },
    status() { return []; },
  };
  const service = createTradeService({ db, config, quotes, now: () => clock, holidays, botId: '999' });
  return {
    db,
    service,
    quotes,
    lookupCalls: () => lookupCalls,
    setClock: (iso) => { clock = new Date(iso); },
    setQuote: (patch) => { quote = { ...quote, ...patch }; },
  };
}

const BUY = {
  actorKind: 'player',
  actorId: '42',
  side: 'buy',
  symbol: '2330',
  quantity: 10,
  requestId: 'msg:m1',
  messageId: 'm1',
  guildId: 'g1',
  channelId: 'c1',
};

console.log('## 1. 商品主檔與報價');
{
  ok(resolveSymbol('2330').match?.symbol === '2330', '代號精確命中');
  ok(resolveSymbol('台積').match?.symbol === '2330', '別名命中');
  ok(resolveSymbol('台').candidates.length > 1, '多個候選時回清單');
  ok(resolveSymbol('不存在的股票').candidates.length === 0, '查不到就沒有候選');
  const fan = resolveSymbol('6196').match;
  ok(fan?.name === '帆宣' && fan?.exchange === 'TWSE', '6196 帆宣在商品主檔（上市）');
  ok(resolveSymbol('3042').match?.name === '晶技', '3042 晶技在商品主檔（上市）');
  ok(resolveSymbol('6510').match?.exchange === 'TPEx', '6510 精測在商品主檔（上櫃）');
}

console.log('## 1b. 可交易商品清單');
{
  ok(listSymbols().length > 50, '主檔清單不是空的');
  ok(listSymbols('台積').some((item) => item.symbol === '2330'), '主檔清單可用名稱／別名篩選');
  ok(listSymbols('1519').length === 1 && listSymbols('1519')[0].name === '華城', '1519 華城在主檔清單裡');
  ok(listSymbols('1503').length === 1 && listSymbols('1503')[0].name === '士電', '1503 士電在主檔清單裡');
  ok(listSymbols('8888').length === 0, '主檔沒有的代號回空清單');
  ok(isOrdinaryStockCode('2330') && isOrdinaryStockCode('6770'), '4 位數代號是一般股票');
  ok(!isOrdinaryStockCode('0050') && !isOrdinaryStockCode('00940'), '00 開頭 ETF 不是一般股票');
  ok(!isOrdinaryStockCode('9105') && !isOrdinaryStockCode('910322') && !isOrdinaryStockCode('2881A'), 'TDR 與特別股不是一般股票');

  const filtered = await harness().service.symbols('0050');
  ok(filtered.items.length === 1 && filtered.items[0].type === 'etf', 'service 查 ETF');
  const all = await harness().service.symbols();
  ok(all.query === '' && all.etfs.length > 0, '不帶查詢回可交易範圍與 ETF 清單');
  const official = await harness({ listed: { 6770: { symbol: '6770', name: '力積電', exchange: 'TWSE' } } }).service.symbols('6770');
  ok(official.items.some((item) => item.symbol === '6770'), '官方行情的一般股票也列得出來');
  const outside = await harness({ listed: { '00940': { symbol: '00940', name: '元大臺灣價值高息', exchange: 'TWSE' } } }).service.symbols('00940');
  ok(outside.items.length === 0 && outside.unlisted.length === 1 && outside.unlistedTotal === 1, '主檔外的 ETF 列在 unlisted');
}

console.log('## 1c. 官方行情的一般股票可以直接下單');
{
  const miss = harness({ listed: { 6770: { symbol: '6770', name: '力積電', exchange: 'TWSE' } } });
  const result = await miss.service.quote('6770');
  ok(result.entry?.symbol === '6770' && result.tradable === true, '主檔沒收的一般股票，查價直接視為可交易');
  const partialName = await miss.service.quote('力積');
  ok(partialName.entry?.symbol === '6770', '官方行情的一般股票可用部分名稱查價');
  const order = await miss.service.placeOrder({ ...BUY, symbol: '6770', requestId: 'msg:m9', messageId: 'm9' });
  ok(order.order.symbol === '6770', '主檔沒收的一般股票可以排隊下單');
  miss.setClock('2026-11-05T06:05:00.000Z');
  const settled = await miss.service.settleDue();
  ok(settled[0]?.type === 'filled', '主檔沒收的一般股票收盤照樣成交');

  const dup = harness({ listed: { 6770: { symbol: '6770', name: '力積電', exchange: 'TWSE' } } });
  await dup.service.placeOrder({ ...BUY, symbol: '6770', requestId: 'msg:dup', messageId: 'dup' });
  dup.quotes.lookup = () => { throw new Error('boom'); };
  const again = await dup.service.placeOrder({ ...BUY, symbol: '6770', requestId: 'msg:dup', messageId: 'dup' });
  ok(again.duplicate === true, '行情斷線時重送的單仍回原本那筆');

  const etf = harness({ listed: { '00940': { symbol: '00940', name: '元大臺灣價值高息', exchange: 'TWSE' } } });
  const etfQuote = await etf.service.quote('00940');
  ok(!etfQuote.entry && etfQuote.unlisted?.symbol === '00940', '主檔外的 ETF 不當成一般股票');
  ok(/不在可交易範圍/.test(etfQuote.unlisted?.note), '說明 ETF 要走主檔');
  await assert.rejects(
    etf.service.placeOrder({ ...BUY, symbol: '00940', requestId: 'msg:m9b', messageId: 'm9b' }),
    (error) => error.code === 'SYMBOL_NOT_COLLECTED' && /不在可交易範圍/.test(error.message),
  );
  ok(true, '主檔外的 ETF 下單回 SYMBOL_NOT_COLLECTED');

  await assert.rejects(
    miss.service.placeOrder({ ...BUY, symbol: '8888', requestId: 'msg:m10', messageId: 'm10' }),
    (error) => error.code === 'BAD_SYMBOL',
  );
  ok(true, '查不到的代號仍是 BAD_SYMBOL');

  const hit = harness({ listed: { 2330: { symbol: '2330', name: '台積電', exchange: 'TWSE' } } });
  await hit.service.quote('2330');
  ok(hit.lookupCalls() === 0, '主檔命中不反查官方行情');
  await hit.service.quote('台積');
  ok(hit.lookupCalls() === 0, '別名命中也不反查');

  const broken = harness();
  broken.quotes.lookup = () => { throw new Error('boom'); };
  await assert.rejects(
    broken.service.placeOrder({ ...BUY, symbol: '6770', requestId: 'msg:m11', messageId: 'm11' }),
    (error) => error.code === 'BAD_SYMBOL',
  );
  ok(true, '反查失敗時照樣回 BAD_SYMBOL，不會擋住流程');

  const fan = harness();
  const fanOrder = await fan.service.placeOrder({ ...BUY, symbol: '6196', requestId: 'msg:m6196', messageId: 'm6196' });
  ok(fanOrder.order.symbol === '6196', '6196 指定代號可以排隊下單');
}

console.log('## 2. 費用、tick 與漲跌停');
{
  ok(tickCents(999) === 1, '未滿 10 元 tick 0.01');
  ok(tickCents(100_000) === 500, '1000 元以上 tick 5 元');
  const limit = limitPrices(100_000);
  ok(limit.up === 110_000 && limit.down === 90_000, '漲跌停價對齊 tick');
  const ten = limitPrices(1_020); // 10.20 元
  ok(ten.up === 1_120 && ten.down === 918, '漲跌停的 tick 用漲跌停價自己的級距（10.20）');
  const nine = limitPrices(960); // 9.60 元
  ok(nine.up === 1_055 && nine.down === 864, '漲跌停的 tick 用漲跌停價自己的級距（9.60）');
  ok(feeCents(1_000_000, 1425) === 1_425, '手續費無條件進位到分');
  ok(feeCents(1, 1425) === 1, '極小金額至少 1 分');
  ok(feeCents(0, 1425) === 0, '零金額不收費');
  ok(feeCents(100, 1425, 2_000) === 2_000, '最低手續費生效');
  ok(taxCents(500_000, 3000) === 1_500, '證交稅計算');
  ok(formatTwd(100_000) === 'NT$1,000.00', '金額顯示到分');
}

console.log('## 2b. ETF 規則');
{
  const etf = resolveSymbol('0050').match;
  ok(etf?.type === 'etf' && etf?.limitPct === 10, '0050 在商品主檔（ETF，漲跌幅 10%）');
  ok(resolveSymbol('00631L').match?.limitPct === 20, '00631L 槓桿 ETF 漲跌幅 20%');
  ok(resolveSymbol('元大台灣50').match?.symbol === '0050', 'ETF 中文名查得到');
  ok(tickCents(4_999, 'etf') === 1 && tickCents(5_000, 'etf') === 5, 'ETF tick：未滿 50 元 0.01、50 元以上 0.05');
  const lev = limitPrices(100_000, { type: 'etf', limitPct: 20 });
  ok(lev.up === 120_000 && lev.down === 80_000, '槓桿 ETF 漲跌停用 20%');
  // 0050 收盤 99.70：ETF tick 0.05 → 109.65／89.75；一般股票規則會算出 109.50／89.80。
  const fifty = limitPrices(9_970, resolveSymbol('0050').match);
  ok(fifty.up === 10_965 && fifty.down === 8_975, 'ETF 漲跌停用 ETF 的 tick 級距');
  ok(limitPrices(100_000).up === 110_000, '沒給 entry 時仍是一般股票 10%');

  const buyHarness = harness();
  buyHarness.setQuote({ closeCents: 10_000, changeCents: 0, referenceCents: 10_000 });
  const buy = await buyHarness.service.placeOrder({ ...BUY, symbol: '0050', quantity: 1000, requestId: 'msg:e1', messageId: 'e1' });
  ok(buy.order.tax_rate_ppm === 1000, 'ETF 賣出稅率 0.1% 記在訂單上');
  ok(buy.order.reserved_cents === 11_000_000 + 15_675, `ETF 買單用 ETF 漲停價保留（${buy.order.reserved_cents}）`);
  buyHarness.setClock('2026-11-05T06:05:00.000Z');
  const filledBuy = await buyHarness.service.settleDue();
  ok(filledBuy[0]?.type === 'filled', 'ETF 買單收盤成交');

  buyHarness.setClock('2026-11-05T02:30:00.000Z');
  const sell = await buyHarness.service.placeOrder({ ...BUY, symbol: '0050', side: 'sell', quantity: 1000, requestId: 'msg:e2', messageId: 'e2' });
  ok(sell.order.tax_rate_ppm === 1000, 'ETF 賣單沿用 0.1%');
  buyHarness.setClock('2026-11-05T06:05:00.000Z');
  const filledSell = await buyHarness.service.settleDue();
  ok(filledSell[0]?.type === 'filled' && filledSell[0].order.tax_cents === 10_000, 'ETF 賣出稅金 0.1%（10 萬 × 0.1% = 100 元）');

  const up15 = harness();
  up15.setQuote({ closeCents: 115_000, changeCents: 15_000, referenceCents: 100_000 });
  const levOrder = await up15.service.placeOrder({ ...BUY, symbol: '00631L', quantity: 100, requestId: 'msg:e3', messageId: 'e3' });
  ok(levOrder.order.reserved_cents === 12_000_000 + 17_100, `槓桿 ETF 保留額用 20% 漲停價（${levOrder.order.reserved_cents}）`);
  up15.setClock('2026-11-05T06:05:00.000Z');
  const events = await up15.service.settleDue();
  ok(events[0]?.type === 'filled', '槓桿 ETF 漲 15% 不算漲停，買單照樣成交');
}

console.log('## 3. 市場狀態');
{
  ok(marketState(new Date('2026-11-05T02:00:00Z')).open === true, '台北 10:00 盤中');
  ok(marketState(new Date('2026-11-05T05:40:00Z')).open === false, '台北 13:40 已收盤');
  ok(marketState(new Date('2026-11-07T02:00:00Z')).open === false, '週六休市');
  ok(marketState(new Date('2026-11-07T02:00:00Z')).nextOpen === '2026-11-09 09:00', '週六休市時給下一次開盤');
  ok(marketState(new Date('2026-11-05T05:40:00Z')).nextOpen === '2026-11-06 09:00', '收盤後給下一次開盤');
  const newYear = marketState(new Date('2026-12-31T05:40:00Z'));
  ok(newYear.nextOpen === '2027-01-04 09:00', '跨年跳過 01-01 休市');
  ok(marketState(new Date('2026-11-05T02:00:00Z'), new Set(['2026-11-05'])).open === false, '行事曆休市');
  const gap = marketState(new Date('2026-11-05T06:10:00Z')); // 14:10
  ok(gap.canOrder === false && gap.nextOrderAt === '2026-11-05 14:50', '13:30–14:50 不能下單，下一段是 14:50');
  const evening = marketState(new Date('2026-11-05T07:00:00Z')); // 15:00
  ok(evening.canOrder === true && evening.orderDate === '2026-11-06', '14:50 後可以預約下一交易日');
  const early = marketState(new Date('2026-11-05T00:30:00Z')); // 08:30
  ok(early.canOrder === true && early.orderDate === '2026-11-05', '09:00 前是當日預約單');
  const weekend = marketState(new Date('2026-11-07T03:00:00Z')); // 週六 11:00
  ok(weekend.canOrder === true && weekend.orderDate === '2026-11-09', '週末預約單排到週一');
  ok(marketState(new Date('2026-11-05T00:59:00Z')).canOrder === true, '08:59 仍是預約單');
  ok(marketState(new Date('2026-11-05T01:00:00Z')).phase === 'open', '09:00 開盤');
  ok(marketState(new Date('2026-11-05T05:29:00Z')).phase === 'open', '13:29 盤中');
  ok(marketState(new Date('2026-11-05T05:30:00Z')).canOrder === false, '13:30 起停止下單');
  ok(marketState(new Date('2026-11-05T06:49:00Z')).canOrder === false, '14:49 還不能下單');
  ok(marketState(new Date('2026-11-05T06:50:00Z')).orderDate === '2026-11-06', '14:50 開始預約');
  ok(marketState(new Date('2026-11-06T15:59:00Z')).orderDate === '2026-11-09', '週五 23:59 預約排到週一');
  ok(marketState(new Date('2026-12-31T07:00:00Z')).orderDate === '2027-01-04', '跨年預約跳過 01-01');
}

console.log('## 4. 排隊買入');
const h = harness();
{
  const result = await h.service.placeOrder(BUY);
  const order = result.order;
  const account = h.db.getAccount(playerAccountId('42'));
  ok(result.duplicate === false && order.status === 'pending', '建立 pending 訂單');
  ok(order.qty === 10 && order.reserved_cents > 1_000_000, '買單用漲停價保留現金');
  ok(account.reserved_cents === order.reserved_cents, '帳戶保留現金與訂單一致');
  ok(account.cash_cents === 100_000_000, '排隊不扣現金');
  ok(h.db.getPosition(playerAccountId('42'), '2330') === null, '排隊不增加持倉');
  const again = await h.service.placeOrder(BUY);
  ok(again.duplicate === true && again.order.id === order.id, '同一筆訊息重送回原訂單');
}

console.log('## 4b. 預約單');
{
  const pre = harness();
  pre.setClock('2026-11-05T07:00:00.000Z'); // 台北 15:00，已收盤
  const result = await pre.service.placeOrder(BUY);
  ok(result.order.trade_date === '2026-11-06', '15:00 的預約單排到下一交易日');
  pre.setQuote({ date: '2026-11-06' }); // 來源先偷跑週五資料，也不能提早結算
  pre.setClock('2026-11-05T11:05:00.000Z'); // 當天 19:05
  const tonight = await pre.service.settleDue();
  ok(tonight.length === 0 && pre.db.findOrderByRequest('msg:m1').status === 'pending', '當天晚上不結算下一交易日的預約單');
  pre.setClock('2026-11-06T11:05:00.000Z'); // 隔天 19:05
  const events = await pre.service.settleDue();
  ok(events[0]?.type === 'filled', '下一交易日收盤後才成交');
  ok(pre.db.findOrderByRequest('msg:m1').status === 'filled', '預約單成交狀態正確');

  const replay = harness();
  replay.setClock('2026-11-05T05:29:00.000Z'); // 13:29 下單
  const firstOrder = await replay.service.placeOrder(BUY);
  replay.setClock('2026-11-05T05:35:00.000Z'); // 13:35 重送同一則
  const again = await replay.service.placeOrder(BUY);
  ok(again.duplicate === true && again.order.id === firstOrder.order.id, '重送已存在的單不會被時間窗擋下');

  const early = harness();
  early.setClock('2026-11-05T00:30:00.000Z'); // 台北 08:30
  ok((await early.service.placeOrder(BUY)).order.trade_date === '2026-11-05', '早上 09:00 前是當日預約單');

  const closed = harness();
  closed.setClock('2026-11-05T06:10:00.000Z'); // 台北 14:10
  await assert.rejects(closed.service.placeOrder(BUY), /14:50/);
  ok(true, '13:30–14:50 不能下單，訊息指向 14:50');

  const weekend = harness();
  weekend.setClock('2026-11-07T03:00:00.000Z'); // 週六 11:00
  ok((await weekend.service.placeOrder(BUY)).order.trade_date === '2026-11-09', '週末預約單排到週一');

  const ref = harness();
  ref.setClock('2026-11-05T07:00:00.000Z'); // 週四 15:00，預約週五
  ref.setQuote({ date: '2026-11-05', closeCents: 109_000, changeCents: 9_000, referenceCents: 100_000 });
  const refOrder = await ref.service.placeOrder(BUY);
  ok(refOrder.order.trade_date === '2026-11-06', '預約單記在週五');
  ok(refOrder.order.reserved_cents === 1_196_703, `保留額用週五的參考價（${refOrder.order.reserved_cents}）`);

  const stalePre = harness();
  stalePre.setClock('2026-11-05T07:00:00.000Z');
  stalePre.setQuote({ date: '2026-11-03', closeCents: 100_000, changeCents: 0, referenceCents: 100_000 });
  await assert.rejects(stalePre.service.placeOrder(BUY), /資料太舊/);
  ok(true, '預約單的報價基準看下一個交易日（只到週二就拒絕）');

  const typhoonSet = new Set();
  const typhoon = harness({ holidays: typhoonSet });
  typhoon.setClock('2026-11-05T07:00:00.000Z');
  ok((await typhoon.service.placeOrder(BUY)).order.trade_date === '2026-11-06', '週四晚上先預約週五');
  typhoonSet.add('2026-11-06'); // 週五當天才宣布颱風假
  typhoon.setClock('2026-11-06T11:05:00.000Z'); // 週五 19:05
  const typhoonEvents = await typhoon.service.settleDue();
  ok(typhoonEvents[0]?.type === 'rejected' && /休市/.test(typhoonEvents[0].order.reject_reason), '預約日後來變休市就失效');
  ok(typhoon.db.getAccount(playerAccountId('42')).reserved_cents === 0, '休市失效後釋放保留');
}

console.log('## 4c. 取消訂單');
{
  const cancelBuy = harness();
  const accountId = playerAccountId('42');
  const placed = await cancelBuy.service.placeOrder(BUY);
  const cancelled = await cancelBuy.service.cancelOrder({ accountId, orderId: placed.order.id.toLowerCase() });
  ok(cancelled.status === 'rejected' && /玩家取消/.test(cancelled.reject_reason), '取消後狀態是未成交並記原因（編號不分大小寫）');
  ok(cancelBuy.db.getAccount(accountId).reserved_cents === 0, '取消買單釋放保留現金');
  ok(cancelBuy.db.getPosition(accountId, '2330') === null, '取消買單不建立持股');
  await assert.rejects(
    cancelBuy.service.cancelOrder({ accountId, orderId: placed.order.id }),
    (error) => error.code === 'ORDER_NOT_PENDING',
  );
  ok(true, '同一筆不能取消兩次');
  cancelBuy.setClock('2026-11-05T06:05:00.000Z');
  const afterCancel = await cancelBuy.service.settleDue();
  ok(afterCancel.length === 0, '取消的單不會再被結算');

  const cancelSell = harness();
  await cancelSell.service.placeOrder(BUY);
  cancelSell.setClock('2026-11-05T06:05:00.000Z');
  await cancelSell.service.settleDue();
  cancelSell.setClock('2026-11-05T02:30:00.000Z');
  const sell = await cancelSell.service.placeOrder({ ...BUY, side: 'sell', quantity: 5, requestId: 'msg:s1', messageId: 's1' });
  ok(cancelSell.db.getPosition(accountId, '2330').reserved_qty === 5, '賣單先保留股票');
  await cancelSell.service.cancelOrder({ accountId, orderId: sell.order.id });
  ok(cancelSell.db.getPosition(accountId, '2330').reserved_qty === 0, '取消賣單釋放保留股票');
  ok(cancelSell.db.getPosition(accountId, '2330').qty === 10, '取消賣單不影響持股');

  const filled = cancelSell.db.findOrderByRequest('msg:m1');
  await assert.rejects(
    cancelSell.service.cancelOrder({ accountId, orderId: filled.id }),
    (error) => error.code === 'ORDER_NOT_PENDING',
  );
  ok(true, '已成交的單不能取消');

  const late = harness();
  const lateOrder = await late.service.placeOrder(BUY);
  late.setClock('2026-11-05T06:00:00.000Z'); // 台北 14:00，當天已收盤
  await assert.rejects(
    late.service.cancelOrder({ accountId, orderId: lateOrder.order.id }),
    (error) => error.code === 'ORDER_LOCKED',
  );
  ok(true, '當天收盤後不能取消（不能看完收盤價才決定）');

  const pre = harness();
  pre.setClock('2026-11-05T07:00:00.000Z'); // 15:00，預約 11/06
  const preOrder = await pre.service.placeOrder(BUY);
  const preCancelled = await pre.service.cancelOrder({ accountId, orderId: preOrder.order.id });
  ok(preCancelled.status === 'rejected', '還沒到交易日的預約單可以取消');

  const lockedPre = harness();
  lockedPre.setClock('2026-11-05T07:00:00.000Z');
  const nextOrder = await lockedPre.service.placeOrder(BUY);
  lockedPre.setClock('2026-11-06T06:00:00.000Z'); // 預約日 11/06 的 14:00
  await assert.rejects(
    lockedPre.service.cancelOrder({ accountId, orderId: nextOrder.order.id }),
    (error) => error.code === 'ORDER_LOCKED',
  );
  ok(true, '預約日收盤後也不能取消');

  const holidaySet = new Set();
  const holidayCancel = harness({ holidays: holidaySet });
  holidayCancel.setClock('2026-11-05T07:00:00.000Z'); // 15:00，預約 11/06
  const holidayOrder = await holidayCancel.service.placeOrder(BUY);
  holidaySet.add('2026-11-06'); // 隔天才宣布颱風假
  holidayCancel.setClock('2026-11-06T06:00:00.000Z'); // 11/06 14:00
  const holidayCancelled = await holidayCancel.service.cancelOrder({ accountId, orderId: holidayOrder.order.id });
  ok(holidayCancelled.status === 'rejected', '宣布休市後，當天仍可取消（沒有收盤價可看）');

  await assert.rejects(
    cancelSell.service.cancelOrder({ accountId: playerAccountId('43'), orderId: cancelSell.db.findOrderByRequest('msg:s1').id }),
    (error) => error.code === 'BAD_ORDER',
  );
  ok(true, '不能取消別人的訂單');

  await assert.rejects(
    cancelSell.service.cancelOrder({ accountId, orderId: 'ORD-NOPE' }),
    (error) => error.code === 'BAD_ORDER',
  );
  ok(true, '查不到的訂單編號會被拒絕');
}

console.log('## 4d. 查單筆訂單');
{
  const query = harness();
  const accountId = playerAccountId('42');
  const placed = await query.service.placeOrder(BUY);
  const found = await query.service.getOrder({ accountId, orderId: placed.order.id.toLowerCase() });
  ok(found.id === placed.order.id && found.status === 'pending', '查自己的單（編號不分大小寫）');
  await assert.rejects(
    async () => query.service.getOrder({ accountId: playerAccountId('43'), orderId: placed.order.id }),
    (error) => error.code === 'BAD_ORDER',
  );
  ok(true, '查不到別人的單');
  await assert.rejects(
    async () => query.service.getOrder({ accountId, orderId: 'ORD-NOPE' }),
    (error) => error.code === 'BAD_ORDER',
  );
  ok(true, '查不到的編號會被拒絕');

  for (let i = 0; i < 6; i += 1) {
    query.setClock(`2026-11-05T02:${String(10 + i).padStart(2, '0')}:00.000Z`);
    await query.service.placeOrder({ ...BUY, symbol: '0050', quantity: 1, requestId: `msg:q${i}`, messageId: `q${i}` });
  }
  const portfolio = await query.service.portfolio(accountId);
  ok(!portfolio.orders.some((order) => order.id === placed.order.id), '查詢前確認舊單不在最近 5 筆');
  const old = await query.service.getOrder({ accountId, orderId: placed.order.id });
  ok(old.id === placed.order.id, '最近 5 筆以外的舊單也查得到');
}

console.log('## 5. 收盤結算（買）');
{
  h.setClock('2026-11-05T06:05:00.000Z'); // 台北 14:05
  const events = await h.service.settleDue();
  const account = h.db.getAccount(playerAccountId('42'));
  const position = h.db.getPosition(playerAccountId('42'), '2330');
  ok(events.length === 1 && events[0].type === 'filled', '收盤資料到了才成交');
  ok(account.cash_cents === 98_998_575, `現金扣成交金額與手續費（${account.cash_cents}）`);
  ok(account.reserved_cents === 0, '成交後釋放保留現金');
  ok(position.qty === 10 && position.cost_basis_cents === 1_001_425, '持倉成本含手續費');
  ok((await h.service.settleDue()).length === 0, '已成交的單不會重複結算');
}

console.log('## 5b. 19:00 前不結算');
{
  const late = harness({ config: { ...TRADE, settlement: { twCheckMinutes: 10, twSettleAfter: '19:00' } } });
  await late.service.placeOrder(BUY);
  late.setClock('2026-11-05T06:05:00.000Z'); // 台北 14:05，資料已可用
  const early = await late.service.settleDue();
  ok(early.length === 0, '19:00 前就算有資料也不結算');
  late.setClock('2026-11-05T11:05:00.000Z'); // 台北 19:05
  const evening = await late.service.settleDue();
  ok(evening[0]?.type === 'filled', '19:00 後才結算');
}

console.log('## 6. 資產與損益');
{
  const portfolio = await h.service.portfolio(playerAccountId('42'));
  ok(portfolio.navCents === 99_998_575, '淨值 = 現金 + 持股市值');
  ok(portfolio.unrealizedCents === -1_425, '未實現損益扣掉買進成本');
  ok(portfolio.realizedCents === 0, '還沒賣出，已實現為 0');
  ok(portfolio.returnPct < 0, '報酬率為負（手續費）');
}

console.log('## 6b. 待結算訂單一定看得到');
{
  const stuck = harness();
  const accountId = playerAccountId('42');
  const stuckOrder = (await stuck.service.placeOrder(BUY)).order;
  // 同一天其他標的都成交，只有 2330 一直等不到當日收盤資料。
  for (let i = 0; i < 6; i += 1) {
    stuck.setClock(`2026-11-05T02:${String(10 + i).padStart(2, '0')}:00.000Z`);
    await stuck.service.placeOrder({ ...BUY, symbol: '0050', quantity: 1, requestId: `msg:p${i}`, messageId: `p${i}` });
  }
  const realGetForDate = stuck.quotes.getForDate;
  stuck.quotes.getForDate = async (entry, date) => (entry.symbol === '2330' ? null : realGetForDate(entry, date));
  stuck.quotes.dataDate = async () => '2026-11-04';
  stuck.setClock('2026-11-05T06:05:00.000Z');
  const events = await stuck.service.settleDue();
  ok(events.filter((event) => event.type === 'filled').length === 6, '其他標的照常成交');
  ok(stuck.db.findOrderByRequest('msg:m1').status === 'pending', '2330 的單還在 pending');
  const portfolio = await stuck.service.portfolio(accountId);
  ok(portfolio.orders.length === 5 && !portfolio.orders.some((order) => order.id === stuckOrder.id), '最近訂單只留 5 筆，卡住的單不在裡面');
  ok(portfolio.pendingOrders.some((order) => order.id === stuckOrder.id), '待結算訂單另外列出，不受最近 5 筆限制');
}

console.log('## 7. 賣出與已實現損益');
{
  h.setClock('2026-11-05T02:30:00.000Z'); // 回到盤中才能排隊賣單
  const result = await h.service.placeOrder({ ...BUY, side: 'sell', quantity: 5, requestId: 'msg:m2', messageId: 'm2' });
  ok(result.order.status === 'pending' && result.order.reserved_qty === 5, '賣單保留股票');
  h.setClock('2026-11-05T06:06:00.000Z');
  const events = await h.service.settleDue();
  const position = h.db.getPosition(playerAccountId('42'), '2330');
  ok(events[0]?.type === 'filled', '賣單成交');
  ok(position.qty === 5 && position.reserved_qty === 0, '賣出後股數正確');
  const portfolio = await h.service.portfolio(playerAccountId('42'));
  ok(portfolio.realizedCents === -2_926, `已實現損益正確（${portfolio.realizedCents}）`);
}

console.log('## 8. 限制');
{
  h.setClock('2026-11-05T02:40:00.000Z');
  await assert.rejects(
    h.service.placeOrder({ ...BUY, quantity: 400, requestId: 'msg:m3', messageId: 'm3' }),
    /30%/,
  );
  ok(true, '單筆超過 30% 淨值被拒絕');
  const h10 = harness();
  await assert.rejects(
    h10.service.placeOrder({ ...BUY, actorId: '99', quantity: 400, requestId: 'msg:m10', messageId: 'm10' }),
    /30%/,
  );
  ok(h10.db.getAccount(playerAccountId('99')) === null, '被拒絕的單不會留下空帳戶');

  await assert.rejects(
    h.service.placeOrder({ ...BUY, side: 'sell', quantity: 100, requestId: 'msg:m4', messageId: 'm4' }),
    /持股不足/,
  );
  ok(true, '賣出超過可用持股被拒絕');

  await assert.rejects(
    h.service.placeOrder({ ...BUY, quantity: 0, requestId: 'msg:m5', messageId: 'm5' }),
    /股數/,
  );
  ok(true, '股數 0 被拒絕');

  await assert.rejects(
    h.service.placeOrder({ ...BUY, symbol: '9999', requestId: 'msg:m6', messageId: 'm6' }),
    /查不到這個股票/,
  );
  ok(true, '查不到的代號被拒絕');
}

console.log('## 9. 反向 pending 與休市');
{
  const buy = await h.service.placeOrder({ ...BUY, quantity: 1, requestId: 'msg:m7', messageId: 'm7' });
  ok(buy.order.status === 'pending', '先排一筆買單');
  await assert.rejects(
    h.service.placeOrder({ ...BUY, side: 'sell', quantity: 1, requestId: 'msg:m8', messageId: 'm8' }),
    /反向/,
  );
  ok(true, '同標的同日反向單被拒絕');
  h.setClock('2026-11-05T05:40:00.000Z'); // 13:40
  await assert.rejects(
    h.service.placeOrder({ ...BUY, quantity: 1, requestId: 'msg:m9', messageId: 'm9' }),
    /不能下單/,
  );
  ok(true, '收盤後不接受新單');
}

console.log('## 9b. 盤中參考價用前一日收盤');
{
  const h7 = harness();
  // 昨天從 1000 漲到 1090；今天的參考價是 1090，今天漲停 1195（不是昨天的 1100）。
  h7.setQuote({ date: '2026-11-04', closeCents: 109_000, changeCents: 9_000, referenceCents: 100_000 });
  const placed = await h7.service.placeOrder(BUY);
  const reserved = placed.order.reserved_cents;
  ok(reserved > 1_101_568, `保留額用今天的參考價估算（${reserved} > 昨天的 1101568）`);
  // 今天收 1150，高於昨天算出來的漲停 1100，但低於今天的漲停 1195 → 應該成交。
  h7.setQuote({ date: '2026-11-05', closeCents: 115_000, changeCents: 6_000, referenceCents: 109_000 });
  h7.setClock('2026-11-05T06:05:00.000Z');
  const events = await h7.service.settleDue();
  ok(events[0]?.type === 'filled', '收盤價高於昨天的漲停價仍然成交（沒有用錯參考價）');
}

console.log('## 9b2. 連假後與資料落後');
{
  const holidays = new Set(['2026-02-12', '2026-02-13', '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19', '2026-02-20']);
  const holidayHarness = harness({ holidays });
  holidayHarness.setClock('2026-02-23T02:00:00.000Z'); // 春節後第一個交易日
  holidayHarness.setQuote({ date: '2026-02-11', closeCents: 100_000, changeCents: 0, referenceCents: 100_000 });
  const placed = await holidayHarness.service.placeOrder(BUY);
  ok(placed.order.status === 'pending', '連假後用節前收盤價可以下單');

  const stale = harness();
  stale.setClock('2026-11-06T02:00:00.000Z');
  stale.setQuote({ date: '2026-11-02', closeCents: 100_000, changeCents: 0, referenceCents: 100_000 });
  await assert.rejects(stale.service.placeOrder(BUY), /資料太舊/);
  ok(true, '落後超過兩個交易日就拒絕');

  const extra = harness({ config: { ...TRADE, extraHolidays: ['2026-11-05'] } });
  const extraState = await extra.service.state();
  ok(extraState.phase === 'holiday', 'config 的 extraHolidays 算休市日');
  ok(extraState.canOrder === true && extraState.orderDate === '2026-11-06', '臨時休市日照樣可以預約下一交易日');
}

console.log('## 9b3. 名稱比對與 rollback');
{
  const partial = harness();
  await assert.rejects(
    partial.service.placeOrder({ ...BUY, symbol: '環球', requestId: 'msg:partial', messageId: 'partial' }),
    /查不到這個股票/,
  );
  ok(true, '下單只接受代號、完整名稱或唯一別名');

  const sell = harness();
  await assert.rejects(
    sell.service.placeOrder({ ...BUY, actorId: '97', side: 'sell', quantity: 1, requestId: 'msg:sell-new', messageId: 'sell-new' }),
    /持股不足/,
  );
  ok(sell.db.getAccount(playerAccountId('97')) === null, '交易內失敗不會留下空帳戶');
}

console.log('## 9c. 盤中不結算');
{
  const h8 = harness();
  await h8.service.placeOrder(BUY);
  const events = await h8.service.settleDue();
  ok(events.length === 0, '盤中就算來源先有今天的資料也不結算');
  ok(h8.db.findOrderByRequest('msg:m1').status === 'pending', '訂單仍是 pending');
}

console.log('## 9d. 停牌／當天沒資料');
{
  const h9 = harness();
  await h9.service.placeOrder(BUY);
  h9.quotes.getForDate = async () => null;
  h9.quotes.dataDate = async () => '2026-11-06';
  h9.setClock('2026-11-06T06:05:00.000Z');
  const events = await h9.service.settleDue();
  ok(events[0]?.type === 'rejected' && /逾期/.test(events[0].order.reject_reason), '來源日期已前進但這檔沒資料 → 拒絕');
  ok(h9.db.getAccount(playerAccountId('42')).reserved_cents === 0, '拒絕後釋放保留');
}

console.log('## 9e. 來源停擺時按時間逾期');
{
  const stalled = harness();
  await stalled.service.placeOrder(BUY); // trade_date 11/05
  stalled.quotes.getForDate = async () => null;
  stalled.quotes.dataDate = async () => '2026-11-04'; // 來源停擺，資料日期不前進
  stalled.setClock('2026-11-06T11:05:00.000Z'); // 11/06 19:05，才過一個交易日
  const first = await stalled.service.settleDue();
  ok(first.length === 0 && stalled.db.findOrderByRequest('msg:m1').status === 'pending', '來源停擺但還沒超過一個交易日就繼續等');
  stalled.setClock('2026-11-09T11:05:00.000Z'); // 週一 19:05，11/06 已過完
  const second = await stalled.service.settleDue();
  ok(second[0]?.type === 'rejected' && /逾期/.test(second[0].order.reject_reason), '來源停擺超過一個交易日就拒絕');
  ok(stalled.db.getAccount(playerAccountId('42')).reserved_cents === 0, '逾期拒絕後釋放保留，現金不會永久卡住');
}

console.log('## 9f. 補結算不誤殺');
{
  const late = harness();
  await late.service.placeOrder(BUY); // trade_date 11/05
  late.setClock('2026-11-09T11:05:00.000Z'); // 週一 19:05，前兩晚停機沒結算
  const events = await late.service.settleDue();
  ok(events[0]?.type === 'filled', 'D+2 才補結算、來源有 D 的資料時照樣成交');
  ok(late.db.getAccount(playerAccountId('42')).reserved_cents === 0, '補結算成交後釋放保留');
}

console.log('## 10. 漲停與逾期');
{
  const h2 = harness();
  await h2.service.placeOrder(BUY);
  h2.setQuote({ closeCents: 110_000 });
  h2.setClock('2026-11-05T06:05:00.000Z');
  const events = await h2.service.settleDue();
  ok(events[0]?.type === 'rejected' && /漲停/.test(events[0].order.reject_reason), '收盤漲停買單不成交');
  ok(h2.db.getAccount(playerAccountId('42')).reserved_cents === 0, '漲停拒絕後釋放保留');

  const hNoLimit = harness();
  await hNoLimit.service.placeOrder(BUY);
  hNoLimit.setQuote({ closeCents: 130_000, changeCents: 30_000, referenceCents: 100_000 });
  hNoLimit.setClock('2026-11-05T06:05:00.000Z');
  const noLimit = await hNoLimit.service.settleDue();
  ok(noLimit[0]?.type === 'filled', '收盤超過 10% 不當成漲停（新上市無漲跌幅限制）');

  const h3 = harness();
  await h3.service.placeOrder(BUY);
  h3.setClock('2026-11-06T06:05:00.000Z'); // 隔天收盤後
  h3.setQuote({ date: '2026-11-06' });
  const stale = await h3.service.settleDue();
  ok(stale[0]?.type === 'rejected' && /逾期/.test(stale[0].order.reject_reason), '超過一個交易日未結算就拒絕');
  ok(h3.db.getAccount(playerAccountId('42')).reserved_cents === 0, '逾期拒絕後釋放保留');
}

console.log('## 11. 排行榜');
{
  const h4 = harness();
  await h4.service.placeOrder(BUY);
  h4.setClock('2026-11-05T06:05:00.000Z');
  await h4.service.settleDue();
  h4.db.ensureAccount(playerAccountId('7'), { kind: 'player', startingCashCents: 100_000_000, now: '2026-11-05T00:00:00.000Z' });
  h4.db.touchGuild(playerAccountId('7'), 'g1', '2026-11-05T00:00:00.000Z');
  const board = await h4.service.leaderboard({ guildId: 'g1' });
  ok(board.rows.length === 3, '排行榜含兩個玩家與 Bot');
  ok(board.rows[0].accountId === playerAccountId('7'), '報酬率 0 的玩家排第一');
  ok(board.rows.some((row) => row.kind === 'bot'), 'Bot 也在榜上');
}

console.log('## 12. Bot 下單與停用');
{
  const h5 = harness();
  const result = await h5.service.placeOrder({
    actorKind: 'bot', actorId: '999', side: 'buy', symbol: '2330', quantity: 1,
    requestId: 'run:br-1', reason: '測試',
  });
  ok(result.order.account_id === 'bot:999', 'Bot 訂單記在自己的帳戶');
  const first = await h5.service.placeOrder({
    actorKind: 'bot', actorId: '999', side: 'buy', symbol: '2330', quantity: 1,
    requestId: 'run:br-2',
  });
  ok(first.order.status === 'pending', '第二輪 Bot 可以再下一筆（排程次數由上層管）');

  const disabled = createTradeService({
    db: openTradeDb(':memory:'),
    config: { ...TRADE, enabled: false },
    quotes: h5.quotes,
    now: () => new Date('2026-11-05T02:00:00.000Z'),
  });
  await assert.rejects(disabled.placeOrder(BUY), /沒有開啟/);
  ok(true, '功能關閉時拒絕下單');
}

console.log('## 13. /forget');
{
  const h6 = harness();
  await h6.service.placeOrder(BUY);
  ok(h6.service.forgetAccount('42') === true, '刪除玩家交易資料');
  ok(h6.db.getAccount(playerAccountId('42')) === null, '帳戶已刪除');
  ok(h6.db.getAccount('bot:999') !== null, 'Bot 帳戶不受影響');
}

console.log('## 14. 下單身分');
{
  const users = [{ userId: '42', name: '小明' }, { userId: '43', name: '小美' }];
  const directs = [{ id: 'm1', userId: '42' }, { id: 'm2', userId: '43' }];
  const lookup = (ref) => ({ '#m1': 'm1', m1: 'm1', '#m2': 'm2', m2: 'm2' }[ref] ?? null);

  const one = pickPlayerIdentity({ users, directs, message: '#m1', lookup });
  ok(one.userId === '42' && one.messageId === 'm1', '指定 ★ 訊息可以下單');

  assert.throws(() => pickPlayerIdentity({ users, directs, message: '', lookup, requireMessage: true }), /#編號/);
  ok(true, '下單沒帶訊息就拒絕');

  assert.throws(() => pickPlayerIdentity({ users, directs, message: '', lookup }), /多個觸發者/);
  ok(true, '多人合批沒指定訊息就拒絕');

  assert.throws(() => pickPlayerIdentity({ users, directs, message: '#nope', lookup }), /不是這一輪/);
  ok(true, '指到不存在的訊息就拒絕');

  assert.throws(
    () => pickPlayerIdentity({ users: [{ userId: '42' }], directs: [{ id: 'm2', userId: '43' }], message: '#m2', lookup }),
    /不是這一輪的觸發者/,
  );
  ok(true, '訊息作者不在觸發者名單就拒絕');

  const single = pickPlayerIdentity({ users: [{ userId: '42' }], directs: [{ id: 'm1', userId: '42' }], lookup });
  ok(single.userId === '42' && single.messageId === 'm1', '只有一個觸發者時可省略訊息');

  assert.throws(() => pickPlayerIdentity({ users: [], directs: [], lookup }), /沒有明確的觸發者/);
  ok(true, '沒有觸發者就拒絕（自由參與／回訪）');
}

console.log('## 15. 工具權限');
{
  function restrictHarness(config) {
    const denied = [];
    let guard = null;
    applyToolRestrict({
      tools: {
        restrict: ({ deny }) => { denied.push(...deny); },
        guard: (fn) => { guard = fn; },
      },
    }, config);
    return { denied, guard };
  }
  const player = restrictHarness({ trade: 'player', allowDiscordSend: false });
  ok(!player.denied.includes('mcp__trade__get_quote'), '玩家放行查價');
  ok(!player.denied.includes('mcp__trade__list_symbols'), '玩家放行商品清單');
  ok(player.guard({ name: 'mcp__trade__list_symbols' }) === undefined, '玩家 guard 放行商品清單');
  ok(player.denied.includes('mcp__trade__bot_place_order'), '玩家看不到 Bot 下單');
  ok(player.guard({ name: 'mcp__trade__bot_place_order' }) !== undefined, '玩家 guard 擋 Bot 下單');
  ok(player.guard({ name: 'mcp__trade__get_quote' }) === undefined, '玩家 guard 放行查價');
  ok(!player.denied.includes('mcp__trade__cancel_order'), '玩家放行取消訂單');
  ok(!player.denied.includes('mcp__trade__get_order'), '玩家放行查單筆訂單');

  const bot = restrictHarness({ trade: 'bot', allowDiscordSend: false });
  ok(!bot.denied.includes('mcp__trade__bot_place_order'), 'Bot 放行自己的下單');
  ok(bot.denied.includes('mcp__trade__cancel_order'), 'Bot 不能取消訂單');
  ok(bot.denied.includes('mcp__trade__get_order'), 'Bot 不能查玩家訂單');
  ok(bot.denied.includes('mcp__trade__place_order'), 'Bot 看不到玩家下單');
  ok(bot.guard({ name: 'mcp__trade__place_order' }) !== undefined, 'Bot guard 擋玩家下單');
  ok(bot.guard({ name: 'mcp__trade__bot_place_order' }) === undefined, 'Bot guard 放行自己的下單');

  const none = restrictHarness({ trade: 'none' });
  ok(none.denied.includes('mcp__trade__get_quote'), '沒有開交易時全部藏起來');
  ok(none.denied.includes('mcp__trade__list_symbols'), '沒有開交易時也藏商品清單');
  ok(none.guard({ name: 'mcp__trade__get_quote' }) !== undefined, '沒有開交易時 guard 也擋');

  // web 上限：Bot 預設 3 次搜尋、2 次抓取；設定再大也被 5 封頂。
  const botWeb = restrictHarness({ trade: 'bot', allowDiscordSend: false });
  const webExec = (name) => ({ name, agent: { id: 'bot-web' } });
  for (let i = 1; i <= 3; i += 1) ok(botWeb.guard(webExec('mcp__web-search-safe__web_search')) === undefined, `Bot 第 ${i} 次搜尋放行（預設 3）`);
  ok(typeof botWeb.guard(webExec('mcp__web-search-safe__web_search')) === 'string', 'Bot 第 4 次搜尋被擋');
  for (let i = 1; i <= 2; i += 1) ok(botWeb.guard(webExec('mcp__web-search-safe__web_fetch')) === undefined, `Bot 第 ${i} 次抓取放行（預設 2）`);
  ok(typeof botWeb.guard(webExec('mcp__web-search-safe__web_fetch')) === 'string', 'Bot 第 3 次抓取被擋');

  const botWebHigh = restrictHarness({ trade: 'bot', allowDiscordSend: false, maxWebSearchesPerTurn: 8 });
  for (let i = 1; i <= 5; i += 1) ok(botWebHigh.guard(webExec('mcp__web-search-safe__web_search')) === undefined, `Bot 設定 8 時第 ${i} 次搜尋放行`);
  ok(typeof botWebHigh.guard(webExec('mcp__web-search-safe__web_search')) === 'string', 'Bot 設定 8 時第 6 次被 5 封頂');
}

console.log('## 16. 報價來源快取與重試');
{
  let calls = 0;
  let fail = true;
  const rows = [{ Date: '1151104', Code: '2330', Name: '台積電', ClosingPrice: '1000.00', Change: '0.00' }];
  const provider = createQuoteProvider({
    log: () => {},
    fetchImpl: () => {
      calls += 1;
      if (fail) throw new Error('boom');
      return Promise.resolve(rows);
    },
  });
  const first = await provider.getLatest({ symbol: '2330', exchange: 'TWSE' });
  ok(first === null && calls === 1, '來源失敗回 null，不編價格');
  fail = false;
  const second = await provider.getLatest({ symbol: '2330', exchange: 'TWSE' });
  ok(second?.closeCents === 100_000 && calls === 2, '失敗後會重試（inflight 沒有卡住）');
  const third = await provider.getLatest({ symbol: '2330', exchange: 'TWSE' });
  ok(third?.closeCents === 100_000 && calls === 2, '成功後 5 分鐘內用快取');
  ok((await provider.lookup('2330'))?.exchange === 'TWSE', '官方行情反查代號');
  ok((await provider.lookup('台積電'))?.symbol === '2330', '官方行情反查名稱');
  ok((await provider.lookup('8888')) === null, '官方行情沒有就回 null');
  ok((await provider.search('台積'))[0]?.symbol === '2330', '官方行情可搜尋名稱');
  ok((await provider.search('8888')).length === 0, '官方行情搜尋沒有就回空清單');

  const broken = createQuoteProvider({ log: () => {}, fetchImpl: () => { throw new Error('boom'); } });
  ok((await broken.lookup('2330')) === null, '兩個來源都抓不到時反查回 null，不編造');
}

console.log(failures ? `\n❌ ${failures} 項失敗` : '\n✅ 全部通過');
process.exitCode = failures ? 1 : 0;
