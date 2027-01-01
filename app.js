const startingCash = 1_000_000;
const storageKey = 'paper-market-us-v1';
const favoritesKey = 'paper-market-favorites-v1';
const byId = (id) => document.getElementById(id);
const localizedLabels = [...document.querySelectorAll('[data-ko]')]
  .map((element) => ({ element, english: element.textContent }));
const categoryGroups = [
  ['Technology', '기술', 'AAPL MSFT ORCL CRM IBM'],
  ['Semiconductors', '반도체', 'NVDA AMD AVGO INTC MU'],
  ['Finance', '금융', 'JPM BAC GS MS V MA'],
  ['Healthcare', '헬스케어', 'LLY JNJ UNH ABBV MRK'],
  ['Consumer', '소비재', 'AMZN TSLA WMT COST NKE'],
  ['Energy', '에너지', 'XOM CVX COP SLB OXY'],
  ['Index ETFs', '지수 ETF', 'SPY QQQ VOO VTI IWM'],
  ['Crypto', '코인', 'BTC-USD ETH-USD SOL-USD XRP-USD BNB-USD DOGE-USD ADA-USD LINK-USD'],
];
let language = 'en';
try {
  if (localStorage.getItem('paper-market-language') === 'ko') language = 'ko';
} catch {
  // The switch still works for the current page if storage is unavailable.
}
const tr = (english, korean) => language === 'ko' ? korean : english;
let dashboardData;
let headlineTranslations = {};
let translationRequest;
let translationAttempt;
const tickerPattern = /^[A-Z][A-Z0-9]{0,9}(?:-[A-Z0-9]{1,5})?$/;
let selectedTicker = 'AAPL';
const chartPeriods = {
  '1d': ['5-minute intervals · latest session', '5분 단위 · 최근 정규장'],
  '1w': ['30-minute intervals · 5 trading sessions', '30분 단위 · 최근 5거래일'],
  '1mo': ['Daily intervals · 1 month', '일별 · 1개월'],
  '1y': ['Daily intervals · 1 year', '일별 · 1년'],
};
let chartPeriod = '1mo';
let chartStyle = 'line';
let chartPoints = [];
let chartRequest;
let chartLoading = false;
let chartIndex = null;
let quoteRequest;
const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const usd = (cents) => currency.format(cents / 100);
const cryptoCurrency = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', maximumFractionDigits: 6,
});
const isCrypto = (symbol) => symbol.endsWith('-USD');
const unitScale = 1_000_000;
const assetPrice = (cents, symbol = selectedTicker) => isCrypto(symbol) ? cryptoCurrency.format(cents / 100) : usd(cents);
const signed = (cents) => (cents > 0 ? '+' : '') + usd(cents);
const timeOptions = {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  timeZone: 'America/New_York', timeZoneName: 'short',
};
const easternTime = {
  en: new Intl.DateTimeFormat('en-US', timeOptions),
  ko: new Intl.DateTimeFormat('ko-KR', timeOptions),
};
let favorites = [];
let account = { version: 2, cash: startingCash, positions: {}, trades: [], pending: [] };
let serverAccountReady = false;
let sendingOrder = false;
let quotes = {};
let loading = false;
let feedback = '';
function loadAccount() {
  const saved = localStorage.getItem(storageKey);
  if (!saved) return structuredClone(account);
  const stored = JSON.parse(saved);
  if (stored.version !== 2) {
    for (const [symbol, position] of Object.entries(stored.positions)) {
      if (!isCrypto(symbol)) position.shares *= unitScale;
    }
    stored.version = 2;
    stored.pending = [];
  }
  return stored;
}

try {
  account = loadAccount();
} catch {
  feedback = tr('The saved account could not be opened.', '저장된 계좌를 불러오지 못했어요.');
}

try {
  const saved = JSON.parse(localStorage.getItem(favoritesKey) ?? '[]');
  if (Array.isArray(saved)) favorites = [...new Set(saved.filter((symbol) => typeof symbol === 'string' && tickerPattern.test(symbol)))];
} catch {
  // The watchlist remains available for the current page.
}

function volumeText(quote, symbol = selectedTicker) {
  if (quote?.volume == null) return '—';
  return isCrypto(symbol) ? '$' + quote.volume.toLocaleString('en-US')
    : quote.volume.toLocaleString(tr('en-US', 'ko-KR'));
}

function formatQuantity(quantity, symbol) {
  const formatted = quantity.toLocaleString(tr('en-US', 'ko-KR'), { maximumFractionDigits: 6 });
  return language === 'ko' && !isCrypto(symbol) ? formatted + '주' : formatted;
}

function setStar(button, symbol) {
  const saved = favorites.includes(symbol);
  button.textContent = saved ? '★' : '☆';
  button.setAttribute('aria-pressed', String(saved));
  const label = saved
    ? tr(`Remove ${symbol} from watchlist`, `${symbol} 관심종목에서 제거`)
    : tr(`Add ${symbol} to watchlist`, `${symbol} 관심종목에 추가`);
  button.setAttribute('aria-label', label);
  button.title = label;
}

function toggleFavorite(symbol) {
  const removing = favorites.includes(symbol);
  favorites = removing ? favorites.filter((item) => item !== symbol) : [...favorites, symbol];
  let message = removing ? tr(`Removed ${symbol}.`, `${symbol}을(를) 관심종목에서 제거했어요.`)
    : tr(`Saved ${symbol}.`, `${symbol}을(를) 관심종목에 저장했어요.`);
  try {
    localStorage.setItem(favoritesKey, JSON.stringify(favorites));
  } catch {
    message += tr(' The browser could not save this change.', ' 브라우저에 변경 사항을 저장하지 못했어요.');
  }
  renderFavorites();
  byId('favorite-status').textContent = message;
}

function renderFavorites() {
  setStar(byId('favorite-toggle'), selectedTicker);
  byId('favorite-toggle').disabled = !quotes[selectedTicker] && !favorites.includes(selectedTicker);
  const rows = favorites.map((symbol) => {
    const quote = quotes[symbol];
    const change = quote?.change;
    return [symbol, quote ? assetPrice(quote.price, symbol) : '—',
      change == null ? '—' : (change > 0 ? '+' : '') + change.toFixed(2) + '%',
      volumeText(quote, symbol), ''];
  });
  renderTable('favorites', rows, 5,
    tr('Select a stock and click its star to save it here.', '종목 상세에서 별표를 누르면 여기에 저장돼요.'), true);
  favorites.forEach((symbol, index) => {
    const button = document.createElement('button');
    button.className = 'favorite';
    button.type = 'button';
    setStar(button, symbol);
    button.addEventListener('click', () => toggleFavorite(symbol));
    byId('favorites').rows[index].cells[4].append(button);
  });
}

const orderValue = (price, units) => Math.round(price * (units / unitScale));

function buyingPower() {
  return account.pending.reduce((cash, order) => (
    order.buying ? cash - orderValue(order.limit, order.units) : cash
  ), account.cash);
}

function sellableUnits(symbol) {
  return account.pending.reduce((units, order) => (
    !order.buying && order.symbol === symbol ? units - order.units : units
  ), account.positions[symbol]?.shares ?? 0);
}

function orderDetails() {
  const symbol = selectedTicker;
  const quantity = byId('quantity').valueAsNumber;
  const units = Math.round(quantity * unitScale);
  const quote = quotes[symbol];
  const isLimit = byId('order-type').value === 'limit';
  const pricePrecision = isCrypto(symbol) ? 1_000_000 : 100;
  const dollars = byId('limit-price').valueAsNumber;
  const scaledPrice = Math.round(dollars * pricePrecision);
  const limit = scaledPrice / (pricePrecision / 100);
  const validLimit = Number.isSafeInteger(scaledPrice) && scaledPrice > 0 && scaledPrice / pricePrecision === dollars;
  const total = orderValue(isLimit ? limit : quote?.price, units);
  const valid = Number.isSafeInteger(units) && units > 0 && units / unitScale === quantity
    && Number.isSafeInteger(total) && (!isLimit || validLimit);
  return { symbol, units, quote, total, valid, isLimit, limit, validLimit };
}

function canOrder(order, buying) {
  const { symbol, units, quote, total, valid } = order;
  if (!serverAccountReady || sendingOrder || loading || !valid || !quote) return false;
  if (buying) {
    return total >= 1 && total <= buyingPower()
      && Number.isSafeInteger((account.positions[symbol]?.shares ?? 0) + units);
  }
  return units <= sellableUnits(symbol) && Number.isSafeInteger(account.cash + total);
}

function renderOrder() {
  const order = orderDetails();
  const { symbol, quote, total, valid, isLimit, validLimit } = order;
  const crypto = isCrypto(symbol);
  byId('limit-fields').hidden = !isLimit;
  byId('limit-note').hidden = !isLimit;
  byId('limit-price').step = crypto ? '0.000001' : '0.01';
  byId('limit-price').min = byId('limit-price').step;
  byId('quantity-label').textContent = crypto ? `${tr('Quantity', '수량')} (${symbol.slice(0, -4)})`
    : tr('Quantity (shares)', '수량 (주)');
  const owned = formatQuantity((account.positions[symbol]?.shares ?? 0) / unitScale, symbol);
  const available = formatQuantity(sellableUnits(symbol) / unitScale, symbol);
  byId('position').textContent = tr(`Owned: ${owned} · Available to sell: ${available}`, `보유 ${owned} · 매도 가능 ${available}`);
  byId('total').textContent = valid ? usd(total) : '—';
  byId('buy').disabled = !canOrder(order, true);
  byId('sell').disabled = !canOrder(order, false);
  byId('buy').textContent = isLimit ? tr('Limit buy', '지정가 매수') : tr('Buy', '매수');
  byId('sell').textContent = isLimit ? tr('Limit sell', '지정가 매도') : tr('Sell', '매도');
  byId('feedback').textContent = feedback || (
    !serverAccountReady ? tr('Connecting to the paper account…', '모의 계좌에 연결하는 중…') :
    loading ? tr('Loading market quotes…', '시세를 불러오는 중…') :
    !quote ? tr('A market quote is required to trade.', '시세를 받아오면 주문할 수 있어요.') :
    isLimit && !validLimit ? tr('Enter a positive limit price.', '지정 가격을 입력하세요.') :
    !valid ? tr('Enter a positive amount with up to 6 decimal places.', '수량을 소수점 6자리까지 입력하세요.') :
    total > buyingPower() && order.units > sellableUnits(symbol)
      ? tr('Not enough available cash or quantity.', '사용 가능한 현금 또는 수량이 부족해요.') : ''
  );
}

function renderTable(id, rows, columns, empty, tickerLinks = false) {
  const body = byId(id);
  body.replaceChildren();
  if (!rows.length) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = columns;
    cell.className = 'empty';
    cell.textContent = empty;
    return;
  }
  for (const values of rows) {
    const row = body.insertRow();
    for (const [index, value] of values.entries()) {
      const cell = row.insertCell();
      if (tickerLinks && index === 0) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'ticker-link';
        button.textContent = value;
        button.addEventListener('click', () => {
          selectTicker(value);
          byId('stock-detail').scrollIntoView({ block: 'start' });
        });
        cell.append(button);
      } else {
        cell.textContent = value;
      }
    }
  }
}

function chartCanvas(id) {
  const canvas = byId(id);
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return null;
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext('2d');
  context.scale(scale, scale);
  context.font = '11px system-ui';
  const plotWidth = Math.max(12, width - 87);
  const step = (plotWidth - 8) / Math.max(1, chartPoints.length - 1);
  const x = (index) => chartPoints.length === 1 ? plotWidth / 2 : 4 + step * index;
  return { context, height, plotWidth, step, x };
}

function axisLine(context, width, y, label) {
  context.strokeStyle = '#303a3e';
  context.beginPath();
  context.moveTo(0, y);
  context.lineTo(width, y);
  context.stroke();
  context.fillStyle = '#a9b7bb';
  context.fillText(label, width + 6, y + 4);
}

function drawPriceChart() {
  const plot = chartCanvas('chart');
  if (!plot || !chartPoints.length) return;
  const { context, height, plotWidth, step, x } = plot;
  const prices = chartPoints.map(({ price }) => price);
  const candles = chartStyle === 'candles';
  const min = Math.min(...(candles ? chartPoints.map(({ low, price }) => low ?? price) : prices));
  const max = Math.max(...(candles ? chartPoints.map(({ high, price }) => high ?? price) : prices));
  const y = (price) => min === max ? height / 2 : 12 + (max - price) / (max - min) * (height - 24);
  const gridCount = min === max ? 1 : 4;
  for (let index = 0; index < gridCount; index++) {
    const value = max - (max - min) * index / 3;
    axisLine(context, plotWidth, y(value), assetPrice(value));
  }
  if (chartIndex != null) {
    context.strokeStyle = '#6a797e';
    context.setLineDash([3, 4]);
    context.beginPath();
    context.moveTo(x(chartIndex), 5);
    context.lineTo(x(chartIndex), height - 5);
    context.stroke();
    context.setLineDash([]);
  }
  if (candles) {
    const bodyWidth = Math.min(13, Math.max(1, step * 0.72));
    chartPoints.forEach(({ open, high, low, price }, index) => {
      if (open == null || high == null || low == null) return;
      const center = x(index);
      const color = price >= open ? '#a2ed80' : '#ff9caa';
      context.strokeStyle = color;
      context.fillStyle = color;
      context.beginPath();
      context.moveTo(center, y(high));
      context.lineTo(center, y(low));
      context.stroke();
      const top = Math.min(y(open), y(price));
      context.fillRect(center - bodyWidth / 2, top, bodyWidth, Math.max(1, Math.abs(y(open) - y(price))));
    });
    return;
  }
  context.beginPath();
  prices.forEach((price, index) => {
    if (index === 0) context.moveTo(x(index), y(price));
    else context.lineTo(x(index), y(price));
  });
  context.strokeStyle = '#a2ed80';
  context.lineWidth = 2;
  context.stroke();
  if (chartIndex != null || prices.length === 1) {
    const index = chartIndex ?? 0;
    context.fillStyle = '#a2ed80';
    context.beginPath();
    context.arc(x(index), y(prices[index]), 4, 0, Math.PI * 2);
    context.fill();
  }
}

function drawVolumeChart() {
  const plot = chartCanvas('volume-chart');
  if (!plot || !chartPoints.length) return;
  const { context, height, plotWidth, step, x } = plot;
  const maxVolume = Math.max(0, ...chartPoints.map(({ volume }) => volume ?? 0));
  const bottom = height - 24;
  axisLine(context, plotWidth, bottom, '0');
  if (maxVolume) {
    const compact = new Intl.NumberFormat(tr('en-US', 'ko-KR'), { notation: 'compact', maximumFractionDigits: 1 });
    axisLine(context, plotWidth, 12, (isCrypto(selectedTicker) ? '$' : '') + compact.format(maxVolume));
  }
  const barWidth = Math.min(12, Math.max(1, step * 0.75));
  chartPoints.forEach(({ volume }, index) => {
    if (!volume) return;
    const barHeight = Math.max(1, volume / maxVolume * (bottom - 12));
    context.fillStyle = index === chartIndex ? '#a2ed80' : '#658d55';
    context.fillRect(x(index) - barWidth / 2, bottom - barHeight, barWidth, barHeight);
  });
  const formatter = new Intl.DateTimeFormat(tr('en-US', 'ko-KR'), chartPeriod === '1d'
    ? { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }
    : { month: 'short', day: 'numeric', timeZone: 'America/New_York' });
  const ticks = Math.min(chartPoints.length, plotWidth < 240 ? 2 : 4);
  context.fillStyle = '#a9b7bb';
  for (let tick = 0; tick < ticks; tick++) {
    const index = Math.round(tick * (chartPoints.length - 1) / Math.max(1, ticks - 1));
    const label = formatter.format(chartPoints[index].time * 1000);
    const labelWidth = context.measureText(label).width;
    context.fillText(label, Math.max(0, Math.min(plotWidth - labelWidth, x(index) - labelWidth / 2)), height - 5);
  }
}

function renderCharts() {
  for (const button of byId('periods').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.period === chartPeriod));
  }
  for (const button of byId('chart-style').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.style === chartStyle));
  }
  byId('chart').setAttribute('aria-label', chartStyle === 'candles'
    ? tr('Candlestick chart. Use the left and right arrow keys to inspect prices.', '캔들 차트. 왼쪽과 오른쪽 방향키로 가격을 확인할 수 있습니다.')
    : tr('Line chart. Use the left and right arrow keys to inspect prices.', '선 그래프. 왼쪽과 오른쪽 방향키로 가격을 확인할 수 있습니다.'));
  const crypto = isCrypto(selectedTicker);
  const cryptoPeriod = crypto && {
    '1d': ['5-minute intervals · latest 24 hours', '5분 단위 · 최근 24시간'],
    '1w': ['30-minute intervals · latest 7 days', '30분 단위 · 최근 7일'],
  }[chartPeriod];
  const [english, korean] = cryptoPeriod || chartPeriods[chartPeriod];
  byId('chart-volume-label').textContent = crypto ? tr('Trading volume (USD)', '기간별 거래량 (달러)')
    : tr('Trading volume (shares)', '기간별 거래량 (주)');
  byId('chart-status').textContent = chartPoints.length
    ? tr(english, korean)
    : chartLoading ? tr('Loading chart…', '차트를 불러오는 중…')
      : tr('Chart data unavailable.', '차트 데이터를 가져오지 못했어요.');
  const point = chartPoints[chartIndex ?? chartPoints.length - 1];
  const timestamp = point && (chartPeriod === '1mo' || chartPeriod === '1y'
    ? new Intl.DateTimeFormat(tr('en-US', 'ko-KR'), {
      year: 'numeric', month: 'short', day: 'numeric', timeZone: 'America/New_York',
    }).format(point.time * 1000)
    : easternTime[language].format(point.time * 1000));
  const displayPrice = (value) => value == null ? '—' : assetPrice(value);
  const values = point && chartStyle === 'candles'
    ? [
        `${tr('Open', '시가')} ${displayPrice(point.open)}`,
        `${tr('High', '고가')} ${displayPrice(point.high)}`,
        `${tr('Low', '저가')} ${displayPrice(point.low)}`,
        `${tr('Close', '종가')} ${displayPrice(point.price)}`,
      ]
    : point ? [assetPrice(point.price)] : [];
  byId('chart-readout').textContent = point
    ? [timestamp, ...values, `${tr('Volume', '거래량')} ${volumeText(point)}`].join(' · ')
    : '';
  drawPriceChart();
  drawVolumeChart();
}

async function refreshChart(clear = false) {
  if (location.protocol === 'file:') return;
  chartRequest?.abort();
  const request = new AbortController();
  chartRequest = request;
  const query = new URLSearchParams({ symbol: selectedTicker, period: chartPeriod });
  chartLoading = true;
  if (clear) {
    chartPoints = [];
    chartIndex = null;
  }
  renderCharts();
  try {
    const response = await fetch('/api/chart?' + query, {
      cache: 'no-store',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
    });
    const points = response.ok ? await response.json() : null;
    if (chartRequest === request && Array.isArray(points)) {
      chartPoints = points;
      chartIndex = null;
    }
  } catch {
    // Keep the current series during a failed background refresh.
  } finally {
    if (chartRequest === request) {
      chartLoading = false;
      renderCharts();
    }
  }
}

function render() {
  const { quote } = orderDetails();
  const positions = Object.entries(account.positions).filter(([, position]) => position.shares);
  const unpriced = positions.some(([symbol]) => !quotes[symbol]);
  const equity = positions.reduce((total, [symbol, position]) => {
    return total + Math.round((position.shares / unitScale) * (quotes[symbol]?.price ?? 0));
  }, account.cash);
  const profit = equity - startingCash;
  byId('equity').textContent = unpriced ? '—' : usd(equity);
  byId('cash').textContent = usd(buyingPower());
  byId('profit').textContent = unpriced ? '—' : signed(profit);
  byId('profit').className = unpriced || !profit ? '' : profit > 0 ? 'up' : 'down';
  for (const button of byId('categories').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', button.textContent === selectedTicker);
  }
  byId('selected-ticker').textContent = selectedTicker;
  byId('company').textContent = quote?.name ?? selectedTicker;
  byId('order-title').textContent = tr('Trade ' + selectedTicker, selectedTicker + ' 주문');
  byId('price').textContent = quote ? assetPrice(quote.price) : '—';
  byId('asset-volume-label').textContent = isCrypto(selectedTicker) ? tr('24-hour volume (USD)', '24시간 거래량 (달러)')
    : tr('Session volume (shares)', '정규장 거래량 (주)');
  byId('volume').textContent = volumeText(quote);
  renderFavorites();
  const change = quote?.change;
  byId('change').textContent = change == null ? '' : `${change > 0 ? '+' : ''}${change.toFixed(2)}%`;
  byId('change').className = change > 0 ? 'up' : change < 0 ? 'down' : '';
  byId('quote-time').textContent = quote ? tr('Quote as of ', '시세 기준 ') + easternTime[language].format(quote.time * 1000)
    : loading ? tr('Fetching quote…', '시세를 불러오는 중…') : tr('Quote unavailable', '시세 없음');
  byId('refresh').disabled = loading;
  renderCharts();
  renderOrder();
  renderPending();
  renderTable('holdings', positions.map(([symbol, { shares, cost }]) => [
    symbol, formatQuantity(shares / unitScale, symbol), assetPrice(cost / shares * unitScale, symbol),
    quotes[symbol] ? signed(Math.round(shares / unitScale * quotes[symbol].price) - cost) : '—',
  ]), 4, tr('No open positions.', '보유 종목이 없습니다.'), true);
  renderTable('history', account.trades.map(({ time, symbol, side, quantity, price, type }) => [
    easternTime[language].format(time), symbol, (type === 'limit' ? tr('Limit ', '지정가 ') : '') + tr(side, side === 'Buy' ? '매수' : '매도') + ' ' + formatQuantity(quantity, symbol), assetPrice(price, symbol),
  ]), 4, tr('No filled orders.', '체결된 주문이 없습니다.'));
}

function renderPending() {
  renderTable('pending', account.pending.map((order) => [
    order.symbol, order.buying ? tr('Buy', '매수') : tr('Sell', '매도'),
    formatQuantity(order.units / unitScale, order.symbol),
    assetPrice(order.limit, order.symbol), easternTime[language].format(order.createdAt), '',
  ]), 6, tr('No open orders.', '대기 중인 주문이 없어요.'), true);
  account.pending.forEach((order, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = tr('Cancel', '취소');
    const side = order.buying ? tr('buy', '매수') : tr('sell', '매도');
    button.setAttribute('aria-label', tr(`Cancel ${order.symbol} ${side} order`, `${order.symbol} ${side} 주문 취소`));
    button.addEventListener('click', () => cancelOrder(order.id));
    byId('pending').rows[index].cells[5].append(button);
  });
}

function acceptServerAccount(updated) {
  if (!serverAccountReady || updated.revision >= account.revision) {
    account = updated;
    serverAccountReady = true;
  }
}

async function accountRequest(path, data) {
  const response = await fetch(path, {
    cache: 'no-store',
    signal: AbortSignal.timeout(12000),
    ...(data !== undefined && {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    }),
  });
  if (!response.ok) throw new Error('Paper account unavailable');
  return response.json();
}

async function refreshAccount() {
  try {
    let updated = await accountRequest('/api/account');
    if (updated === null) updated = await accountRequest('/api/account', loadAccount());
    acceptServerAccount(updated);
  } catch {
    byId('order-status').textContent = tr('The local account could not be reached.', '로컬 서버에서 계좌를 불러오지 못했어요.');
  }
}

async function trade(buying) {
  const order = orderDetails();
  if (!canOrder(order, buying)) return;
  sendingOrder = true;
  renderOrder();
  const { symbol, units, isLimit, limit } = order;
  try {
    const { account: updated, price } = await accountRequest('/api/orders', {
      symbol, units, buying, limit: isLimit ? limit : null,
    });
    acceptServerAccount(updated);
    const side = buying ? tr('Buy', '매수') : tr('Sell', '매도');
    const fillPrice = assetPrice(price, symbol);
    feedback = isLimit ? tr(`${symbol} limit ${side.toLowerCase()} queued at ${fillPrice}.`,
      `${symbol} 지정가 ${side} 접수 · ${fillPrice}`)
      : tr(`${symbol} ${side.toLowerCase()} filled at ${fillPrice}.`, `${symbol} ${side} 체결 · ${fillPrice}`);
  } catch {
    feedback = tr('Could not confirm the order. Check open orders and trade history before retrying.',
      '주문 결과를 확인하지 못했어요. 다시 시도하기 전에 대기 주문과 거래 내역을 확인하세요.');
    await refreshAccount();
  } finally {
    sendingOrder = false;
    render();
  }
}

async function cancelOrder(id) {
  try {
    const { account: updated, symbol } = await accountRequest('/api/orders/cancel', { id });
    acceptServerAccount(updated);
    byId('order-status').textContent = symbol
      ? tr(`${symbol} limit order canceled.`, `${symbol} 지정가 주문을 취소했어요.`)
      : tr('This order is no longer open. Check trade history.', '이미 처리된 주문이에요. 거래 내역을 확인하세요.');
  } catch {
    byId('order-status').textContent = tr('Could not confirm cancellation.', '취소 결과를 확인하지 못했어요.');
    await refreshAccount();
  }
  render();
}

async function refreshQuotes(keepFeedback = false) {
  if (location.protocol === 'file:') {
    feedback = tr('Start “Start Paper Market.command” from Finder to connect to market data.', '시세를 불러오려면 Finder에서 Start Paper Market.command를 실행하세요.');
    render();
    return;
  }
  quoteRequest?.abort();
  const request = new AbortController();
  quoteRequest = request;
  loading = true;
  if (!keepFeedback) feedback = '';
  render();
  await refreshAccount();
  if (quoteRequest !== request) return;
  const held = Object.keys(account.positions).filter((symbol) => account.positions[symbol].shares);
  const symbols = [...new Set([selectedTicker, ...held, ...favorites])];

  const batches = [];
  for (let offset = 0; offset < symbols.length; offset += 20) {
    const query = new URLSearchParams({ symbols: symbols.slice(offset, offset + 20).join(',') });
    batches.push(fetch('/api/quotes?' + query, {
      cache: 'no-store',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
    }).then((response) => {
      if (!response.ok) throw new Error('Quotes unavailable');
      return response.json();
    }));
  }
  const results = await Promise.allSettled(batches);
  if (quoteRequest !== request) return;
  quotes = Object.assign({}, ...results.filter((result) => result.status === 'fulfilled')
    .map((result) => result.value));
  if (!quotes[selectedTicker]) {
    feedback = tr(`No quote available for ${selectedTicker}. Check the US ticker or try again shortly.`, `${selectedTicker} 시세를 가져오지 못했어요. 미국 티커를 확인하거나 잠시 후 다시 시도하세요.`);
  }
  loading = false;
  render();
}

function selectTicker(symbol) {
  if (isCrypto(symbol) !== isCrypto(selectedTicker)) {
    byId('quantity').value = isCrypto(symbol) ? '0.01' : '1';
  }
  if (selectedTicker !== symbol) byId('limit-price').value = '';
  selectedTicker = symbol;
  byId('ticker-input').setCustomValidity('');
  byId('ticker-input').value = symbol;
  refreshChart(true);
  refreshQuotes();
}

let searchTimer;
let activeSearch;
let displayedSearchTerm = '';
let searchMatches = [];

function closeSearch() {
  clearTimeout(searchTimer);
  activeSearch?.abort();
  byId('ticker-results').hidden = true;
}

function openSearchMatch(symbol) {
  closeSearch();
  selectTicker(symbol);
  byId('stock-detail').scrollIntoView({ block: 'start' });
}

function renderSearch(matches, status) {
  const container = byId('ticker-matches');
  container.replaceChildren();
  byId('ticker-results').hidden = false;
  byId('ticker-feedback').textContent = status;
  byId('ticker-feedback').hidden = !status;
  for (const { symbol, name, exchange } of matches) {
    const button = document.createElement('button');
    button.type = 'button';
    const ticker = document.createElement('strong');
    ticker.textContent = symbol;
    const description = document.createElement('small');
    description.textContent = `${name} · ${exchange}`;
    button.append(ticker, description);
    button.addEventListener('click', () => openSearchMatch(symbol));
    container.append(button);
  }
}

async function lookupStock(submit = false) {
  const term = byId('ticker-input').value.trim();
  if (!term) {
    closeSearch();
    return;
  }
  if (submit && displayedSearchTerm === term && searchMatches.length) {
    openSearchMatch(searchMatches[0].symbol);
    return;
  }
  activeSearch?.abort();
  const request = new AbortController();
  activeSearch = request;
  renderSearch([], tr('Searching…', '종목을 찾는 중…'));
  let matches = null;
  try {
    const query = new URLSearchParams({ q: term });
    const response = await fetch('/api/search?' + query, {
      cache: 'no-store',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(10000)]),
    });
    if (response.ok) matches = await response.json();
  } catch {
    // A direct ticker lookup is still available if the search feed fails.
  }
  if (activeSearch !== request || request.signal.aborted || byId('ticker-input').value.trim() !== term) return;
  displayedSearchTerm = term;
  searchMatches = matches ?? [];
  const directTicker = term.toUpperCase().replace('.', '-');
  const explicitTicker = tickerPattern.test(directTicker) && (term === term.toUpperCase() || !matches);
  if (submit && (searchMatches.length || explicitTicker)) {
    openSearchMatch(searchMatches[0]?.symbol ?? directTicker);
    return;
  }
  renderSearch(searchMatches, searchMatches.length ? '' : matches
    ? tr('No matching stocks, ETFs, or cryptocurrencies.', '일치하는 주식, ETF 또는 코인이 없어요.')
    : tr('Search is unavailable. You can still enter an exact ticker.', '검색을 불러오지 못했어요. 정확한 티커로 시도할 수 있어요.'));
}

byId('ticker-search').addEventListener('submit', (event) => {
  event.preventDefault();
  clearTimeout(searchTimer);
  lookupStock(true);
});
byId('ticker-input').addEventListener('input', (event) => {
  closeSearch();
  if (!event.isComposing && event.target.value.trim().length >= 2) {
    searchTimer = setTimeout(lookupStock, 250);
  }
});
byId('ticker-search').addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    closeSearch();
    byId('ticker-input').focus();
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if (byId('ticker-results').hidden) return;
    const buttons = [...byId('ticker-matches').querySelectorAll('button')];
    if (!buttons.length) return;
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    const current = buttons.indexOf(document.activeElement);
    const next = current < 0 ? (step > 0 ? 0 : buttons.length - 1) : (current + step + buttons.length) % buttons.length;
    buttons[next].focus();
  }
});
document.addEventListener('pointerdown', (event) => {
  if (!byId('ticker-search').contains(event.target)) closeSearch();
});
for (const [id, event] of [['quantity', 'input'], ['limit-price', 'input'], ['order-type', 'change']]) {
  byId(id).addEventListener(event, () => { feedback = ''; renderOrder(); });
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && location.protocol !== 'file:') refreshQuotes(true);
});
byId('buy').addEventListener('click', () => trade(true));
byId('sell').addEventListener('click', () => trade(false));
byId('refresh').addEventListener('click', () => {
  refreshQuotes();
  refreshChart();
});
byId('periods').addEventListener('click', (event) => {
  const period = event.target.dataset.period;
  if (period && (period !== chartPeriod || !chartPoints.length)) {
    chartPeriod = period;
    refreshChart(true);
  }
});
byId('chart-style').addEventListener('click', (event) => {
  const style = event.target.dataset.style;
  if (style) {
    chartStyle = style;
    renderCharts();
  }
});
byId('chart').addEventListener('keydown', (event) => {
  if (!chartPoints.length || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
  event.preventDefault();
  const step = event.key === 'ArrowLeft' ? -1 : 1;
  chartIndex = Math.max(0, Math.min(chartPoints.length - 1, (chartIndex ?? chartPoints.length - 1) + step));
  renderCharts();
});
for (const id of ['chart', 'volume-chart']) {
  const canvas = byId(id);
  canvas.addEventListener('pointermove', (event) => {
    if (!chartPoints.length) return;
    const plotWidth = Math.max(12, canvas.getBoundingClientRect().width - 87);
    const fraction = (event.offsetX - 4) / (plotWidth - 8);
    const index = Math.min(chartPoints.length - 1, Math.max(0, Math.round(fraction * (chartPoints.length - 1))));
    if (index !== chartIndex) {
      chartIndex = index;
      renderCharts();
    }
  });
  canvas.addEventListener('pointerleave', () => {
    chartIndex = null;
    renderCharts();
  });
}
byId('favorite-toggle').addEventListener('click', () => toggleFavorite(selectedTicker));
window.addEventListener('resize', renderCharts);
const marketDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
});

function renderTiles(id, items, emptyMessage) {
  const container = byId(id);
  container.replaceChildren();
  byId(id + '-status').textContent = items.length ? '' : emptyMessage;
  for (const { symbol, quote } of items) {
    const button = document.createElement('button');
    button.className = 'quote-tile';
    button.type = 'button';
    const ticker = document.createElement('strong');
    ticker.textContent = symbol;
    const name = document.createElement('small');
    name.textContent = quote?.name ?? tr('Quote unavailable', '시세 없음');
    name.title = name.textContent;
    const metric = document.createElement('span');
    metric.className = 'metric';
    metric.textContent = quote ? assetPrice(quote.price, symbol) : '—';
    if (quote?.change != null) {
      const change = document.createElement('span');
      change.className = quote.change > 0 ? 'up' : quote.change < 0 ? 'down' : '';
      change.textContent = (quote.change > 0 ? '+' : '') + quote.change.toFixed(2) + '%';
      metric.append(change);
    }
    button.append(ticker, name, metric);
    if (byId('market-sort').value === 'volume') {
      const volume = document.createElement('small');
      volume.textContent = tr('Vol. ', '거래량 ') + volumeText(quote, symbol);
      button.append(volume);
    }
    button.addEventListener('click', () => {
      selectTicker(symbol);
      byId('stock-detail').scrollIntoView({ block: 'start' });
    });
    container.append(button);
  }
}

function dateKey(time) {
  const parts = Object.fromEntries(marketDate.formatToParts(time).map(({ type, value }) => [type, value]));
  return [parts.year, parts.month, parts.day].join('-');
}

function renderNews(articles, today) {
  const list = byId('news');
  list.replaceChildren();
  const todaysArticles = articles?.filter((article) => dateKey(article.time * 1000) === today) ?? [];
  const headlines = todaysArticles.length ? todaysArticles : articles ?? [];
  byId('news-heading').textContent = todaysArticles.length || !headlines.length
    ? tr("Today's market news", "오늘의 증시 뉴스") : tr("Latest market news", "최신 증시 뉴스");
  byId('news-status').textContent = headlines.length ? '' : tr('Market headlines are unavailable.', '뉴스를 가져오지 못했어요.');
  byId('news-source').textContent = tr('CNBC Markets · US Eastern time', 'CNBC 시장 뉴스 · 미국 동부시간'
    + (headlines.length ? ' · 제목 자동 번역' : ''));
  for (const article of headlines.slice(0, 5)) {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = article.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const translated = language === 'ko' ? headlineTranslations[article.url] : null;
    link.lang = translated ? 'ko' : 'en';
    link.textContent = translated || article.title;
    const time = document.createElement('small');
    time.textContent = easternTime[language].format(article.time * 1000);
    link.append(time);
    item.append(link);
    list.append(item);
  }
}

async function refreshDashboard() {
  try {
    const response = await fetch('/api/dashboard', { cache: 'no-store', signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error('Dashboard unavailable');
    dashboardData = await response.json();
    renderDashboard();
    refreshTranslations();
  } catch {
    dashboardData = {};
    renderDashboard();
  }
}

function sortMarket(items) {
  const sort = byId('market-sort').value;
  if (sort === 'default') return items;
  const field = sort === 'volume' ? 'volume' : 'change';
  const direction = sort === 'losers' ? 1 : -1;
  return [...items].sort((left, right) => {
    const a = left.quote?.[field];
    const b = right.quote?.[field];
    if (a == null) return b == null ? 0 : 1;
    if (b == null) return -1;
    return direction * (a - b);
  });
}

function renderDashboard() {
  if (!dashboardData) {
    byId('overview-status').textContent = tr('Loading market quotes…', '시세를 불러오는 중…');
    byId('crypto-status').textContent = tr('Loading crypto quotes…', '코인 시세를 불러오는 중…');
    byId('trending-status').textContent = tr('Loading trending tickers…', '인기 종목을 불러오는 중…');
    byId('news-status').textContent = tr('Loading headlines…', '뉴스를 불러오는 중…');
    return;
  }
  const { overview = [], crypto = [], trending = [], news, marketDate: today } = dashboardData;
  renderTiles('overview', sortMarket(overview), tr('Market quotes are unavailable.', '시세를 가져오지 못했어요.'));
  renderTiles('crypto', sortMarket(crypto), tr('Crypto quotes are unavailable.', '코인 시세를 가져오지 못했어요.'));
  renderTiles('trending', sortMarket(trending), tr('Trending tickers are unavailable.', '인기 종목을 가져오지 못했어요.'));
  renderNews(news, today);
}

byId('market-sort').addEventListener('change', renderDashboard);

async function refreshTranslations() {
  if (language !== 'ko' || !dashboardData?.news?.length || translationRequest) return;
  const key = dashboardData.news.map(({ url, title }) => url + title).join('|');
  if (translationAttempt === key) return;
  translationRequest = fetch('/api/news/ko', { signal: AbortSignal.timeout(20000) });
  try {
    const response = await translationRequest;
    if (!response.ok) return;
    headlineTranslations = await response.json();
    translationAttempt = key;
    if (language === 'ko') renderNews(dashboardData.news, dashboardData.marketDate);
  } catch {
    // Keep the original headlines available if the service cannot translate them.
  } finally {
    translationRequest = undefined;
  }
}

const categoryLabels = categoryGroups.map(([english, korean, tickers], index) => {
  const group = document.createElement('details');
  group.open = index === 0;
  const label = document.createElement('summary');
  const buttons = document.createElement('div');
  buttons.className = 'category-tickers';
  for (const symbol of tickers.split(' ')) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = symbol;
    button.addEventListener('click', () => {
      selectTicker(symbol);
      byId('stock-detail').scrollIntoView({ block: 'start' });
    });
    buttons.append(button);
  }
  group.append(label, buttons);
  byId('categories').append(group);
  return { label, english, korean };
});

function renderLanguage() {
  document.documentElement.lang = language;
  for (const { element, english } of localizedLabels) {
    element.textContent = tr(english, element.dataset.ko);
  }
  for (const { label, english, korean } of categoryLabels) label.textContent = tr(english, korean);
  const switcher = byId('language');
  switcher.textContent = tr('한국어', 'English');
  switcher.lang = tr('ko', 'en');
  switcher.setAttribute('aria-label', tr('한국어로 전환', 'Switch to English'));
  const input = byId('ticker-input');
  input.placeholder = tr('Search Costco, Bitcoin, or a ticker', '종목이나 코인 검색 (예: Costco, 비트코인)');
  input.setAttribute('aria-label', tr('Search stocks or crypto', '미국 주식 또는 코인 검색'));
  input.setCustomValidity('');
  byId('periods').setAttribute('aria-label', tr('Chart period', '차트 기간'));
  byId('chart-style').setAttribute('aria-label', tr('Chart type', '차트 유형'));
  byId('volume-chart').setAttribute('aria-label', tr('Trading volume bar chart aligned with price history', '주가와 같은 시간축의 거래량 막대그래프'));
  render();
  renderDashboard();
}

byId('language').addEventListener('click', () => {
  language = tr('ko', 'en');
  try {
    localStorage.setItem('paper-market-language', language);
  } catch {
    // Continue with the current page preference.
  }
  feedback = '';
  byId('favorite-status').textContent = '';
  renderLanguage();
  refreshTranslations();
});
renderLanguage();
refreshQuotes();

if (location.protocol !== 'file:') {
  refreshDashboard();
  refreshChart();
  setInterval(() => { refreshQuotes(); refreshChart(); }, 60_000);
  setInterval(refreshDashboard, 90_000);
} else {
  renderTiles('overview', [], 'Open the local app to load market quotes.');
  renderTiles('crypto', [], 'Open the local app to load crypto quotes.');
  renderTiles('trending', [], 'Open the local app to load trending tickers.');
  renderNews(null);
}
