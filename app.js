/* Market Pulse — client-only market analyst. Data: Finnhub (required key), FMP (optional key). */
{
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const store = {
  get(k, d){ try{ const v = localStorage.getItem('mp.'+k); return v == null ? d : JSON.parse(v); }catch{ return d; } },
  set(k, v){ try{ localStorage.setItem('mp.'+k, JSON.stringify(v)); }catch{} }
};
const num = v => (typeof v === 'number' && isFinite(v)) ? v : null;
const fmt = (v, d = 2) => num(v) == null ? '—' : v.toLocaleString('en-US', {minimumFractionDigits:d, maximumFractionDigits:d});
const pct = (v, d = 2) => num(v) == null ? '—' : (v > 0 ? '+' : '') + v.toFixed(d) + '%';
const money = v => num(v) == null ? '—' : '$' + fmt(v);
const big = v => { if (num(v) == null) return '—'; const a = Math.abs(v);
  return a >= 1e12 ? (v/1e12).toFixed(2)+'T' : a >= 1e9 ? (v/1e9).toFixed(2)+'B' : a >= 1e6 ? (v/1e6).toFixed(2)+'M' : a >= 1e3 ? (v/1e3).toFixed(1)+'K' : v.toFixed(0); };
const cls = v => num(v) == null || v === 0 ? 'flat' : v > 0 ? 'up' : 'dn';
const ymd = d => { const z = n => String(n).padStart(2,'0'); return d.getFullYear()+'-'+z(d.getMonth()+1)+'-'+z(d.getDate()); };
const daysAgo = n => { const d = new Date(); d.setDate(d.getDate()-n); return ymd(d); };
const median = a => { const s = a.filter(x => num(x) != null).sort((x,y)=>x-y); if (!s.length) return null; const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m-1]+s[m])/2; };
const pick = (o, keys) => { for (const k of keys){ const v = num(o?.[k]); if (v != null) return v; } return null; };

/* ---------- settings ---------- */
let keys = store.get('keys', {fh:'', fmp:''});
let refreshSec = store.get('refresh', 60);
let watch = store.get('watch', ['AAPL','MSFT','NVDA','AMZN','GOOGL','META','TSLA','BRK.B','VOO','QQQ','SCHD','JPM']);

/* ---------- rate-limited, cached fetch ---------- */
const mem = new Map(); const stamps = [];
const LIMIT = 58; // Finnhub free: 60 calls / minute
async function slot(){
  for(;;){ const now = Date.now(); while (stamps.length && now - stamps[0] > 60000) stamps.shift();
    if (stamps.length < LIMIT){ stamps.push(now); return; }
    await new Promise(r => setTimeout(r, 60000 - (now - stamps[0]) + 50)); }
}
class ApiError extends Error { constructor(m, code){ super(m); this.code = code; } }
async function fh(path, params = {}, ttl = 30, persist = false){
  if (!keys.fh) throw new ApiError('Add your free Finnhub key in Settings (⚙).', 'nokey');
  const qs = new URLSearchParams({...params, token: keys.fh}).toString();
  const id = 'fh:'+path+'?'+new URLSearchParams(params).toString();
  return cached(id, ttl, persist, async () => {
    await slot();
    let r = await fetch('https://finnhub.io/api/v1'+path+'?'+qs);
    if (r.status === 429){ await new Promise(s => setTimeout(s, 4000)); r = await fetch('https://finnhub.io/api/v1'+path+'?'+qs); }
    if (r.status === 401) throw new ApiError('Finnhub key was rejected. Check it in Settings.', 401);
    if (r.status === 403) throw new ApiError('This data needs a paid Finnhub plan.', 403);
    if (!r.ok) throw new ApiError('Finnhub error '+r.status, r.status);
    setStatus('Live · ' + new Date().toLocaleTimeString([], {hour:'numeric', minute:'2-digit'}), true);
    return r.json();
  });
}
async function fmp(path, params = {}, ttl = 1800){
  if (!keys.fmp) throw new ApiError('Add an optional FMP key in Settings for this data.', 'nokey');
  const qs = new URLSearchParams({...params, apikey: keys.fmp}).toString();
  return cached('fmp:'+path+JSON.stringify(params), ttl, true, async () => {
    const r = await fetch('https://financialmodelingprep.com/stable'+path+'?'+qs);
    if (r.status === 401 || r.status === 403 || r.status === 402) throw new ApiError('Your FMP plan does not include this data.', r.status);
    if (!r.ok) throw new ApiError('FMP error '+r.status, r.status);
    const j = await r.json();
    if (j && !Array.isArray(j) && (j['Error Message'] || j.error)) throw new ApiError(j['Error Message'] || j.error, 'plan');
    return j;
  });
}
const inflight = new Map();
async function cached(id, ttl, persist, fn){
  const now = Date.now();
  const m = mem.get(id); if (m && now - m.t < ttl*1000) return m.v;
  if (persist){ const p = store.get('c.'+id); if (p && now - p.t < ttl*1000){ mem.set(id, p); return p.v; } }
  if (inflight.has(id)) return inflight.get(id);
  const pr = fn().then(v => { const e = {t: Date.now(), v}; mem.set(id, e); if (persist) store.set('c.'+id, e); return v; })
                 .finally(() => inflight.delete(id));
  inflight.set(id, pr); return pr;
}
const quote = s => fh('/quote', {symbol:s}, 20);
const metric = s => fh('/stock/metric', {symbol:s, metric:'all'}, 6*3600, true).then(j => j?.metric || {});
const safe = p => p.then(v => v, e => ({__err: e}));

/* ---------- status / tape ---------- */
var setStatus = function(t, live){ const el = $('#status'); el.textContent = t; el.classList.toggle('live', !!live); };
function showErr(el, e){ el.innerHTML = '<div class="err">'+esc(e?.message || e)+'</div>'; }

async function loadNews(){
  try{
    const n = (await fh('/news', {category:'general'}, 120)).slice(0, 40);
    if (!n.length) return;
    const t = $('#tape');
    const items = n.slice(0, 25).map(a => '<a href="'+esc(a.url)+'" target="_blank" rel="noopener"><b>'+esc(a.source)+'</b>'+esc(a.headline)+'</a>').join('');
    t.innerHTML = items + items;
    t.style.animationDuration = Math.max(60, n.length*8)+'s';
    $('#newsList').innerHTML = n.slice(0, 20).map(newsItem).join('');
  }catch(e){ if (e.code !== 'nokey') $('#newsList').innerHTML = '<div class="err">'+esc(e.message)+'</div>'; }
}
const ago = ts => { const s = Date.now()/1000 - ts; return s < 3600 ? Math.max(1, Math.round(s/60))+'m ago' : s < 86400 ? Math.round(s/3600)+'h ago' : Math.round(s/86400)+'d ago'; };
const newsItem = a => '<a href="'+esc(a.url)+'" target="_blank" rel="noopener"><b>'+esc(a.headline)+'</b><small>'+esc(a.source)+' · '+esc(ago(a.datetime))+'</small></a>';

/* ---------- MARKETS ---------- */
const INDICES = [['SPY','S&P 500'],['QQQ','Nasdaq 100'],['DIA','Dow 30'],['IWM','Russell 2000'],['VIXY','Volatility']];
async function loadMarkets(){
  if (!keys.fh){ $('#indices').innerHTML = '<button class="idx" id="needKey"><div class="n">Get started</div><div class="p">Add free key</div><div class="c">Tap to open settings</div></button>'; $('#needKey').onclick = openSettings; $('#watch').innerHTML = ''; return; }
  safe(fh('/stock/market-status', {exchange:'US'}, 60)).then(s => {
    if (s.__err) return;
    const lbl = s.isOpen ? 'Market open' : s.session === 'pre-market' ? 'Pre-market' : s.session === 'post-market' ? 'After hours' : 'Market closed';
    $('#mktState').textContent = 'US market · ' + lbl + (s.holiday ? ' ('+s.holiday+')' : '');
  });
  const iq = await Promise.all(INDICES.map(([s]) => safe(quote(s))));
  $('#indices').innerHTML = INDICES.map(([s,n],i) => { const q = iq[i];
    return '<button class="idx" data-sym="'+esc(s)+'"><div class="n">'+esc(n)+' · '+esc(s)+'</div><div class="p">'+(q.__err?'—':fmt(q.c))+'</div><div class="c">'+(q.__err?esc(q.__err.message):pct(q.dp))+'</div></button>'; }).join('');
  const spy = iq[0];
  if (!spy.__err && num(spy.dp) != null){
    const d = spy.dp;
    $('#headline').textContent = d > 1 ? 'Stocks rally, S&P '+pct(d) : d > 0.15 ? 'Stocks edge higher, S&P '+pct(d) : d < -1 ? 'Stocks slide, S&P '+pct(d) : d < -0.15 ? 'Stocks dip, S&P '+pct(d) : 'Stocks flat, S&P '+pct(d);
  }
  renderWatch();
  setStatus('Live · ' + new Date().toLocaleTimeString([], {hour:'numeric', minute:'2-digit'}), true);
}
async function renderWatch(){
  const el = $('#watch');
  if (!watch.length){ el.innerHTML = '<p class="empty">Your watchlist is empty. Add a ticker above.</p>'; return; }
  if (!el.children.length) el.innerHTML = watch.map(s => '<div class="li skel">'+esc(s)+' …</div>').join('');
  const qs = await Promise.all(watch.map(s => safe(quote(s))));
  const names = store.get('names', {});
  el.innerHTML = watch.map((s,i) => { const q = qs[i]; const bad = q.__err || !q.c;
    return '<div class="li"><button class="lk" data-sym="'+esc(s)+'" style="all:unset;cursor:pointer;display:block"><div class="s">'+esc(s)+'</div><div class="d">'+esc(names[s] || (bad ? (q.__err?.message || 'No data') : 'H '+fmt(q.h)+' · L '+fmt(q.l)))+'</div></button>'
      +'<div class="p">'+(bad?'—':fmt(q.c))+'</div>'
      +'<div style="display:flex;align-items:center;gap:2px"><span class="pill bg'+cls(q.dp)+'">'+(bad?'—':pct(q.dp))+'</span><button class="x" data-rm="'+esc(s)+'" aria-label="Remove '+esc(s)+'">×</button></div></div>'; }).join('');
}

/* ---------- ANALYZE ---------- */
let current = null, curData = null;
async function analyze(sym){
  sym = sym.trim().toUpperCase(); if (!sym) return;
  current = sym; go('analyze', false); location.hash = 'analyze';
  $('#q').value = sym; $('#suggest').innerHTML = '';
  const out = $('#analysis'); out.innerHTML = '<p class="empty">Loading '+esc(sym)+'…</p>';
  try{
    const [q, prof, m] = await Promise.all([quote(sym), safe(fh('/stock/profile2', {symbol:sym}, 86400, true)), safe(metric(sym))]);
    if (!q || !q.c){ out.innerHTML = '<div class="err">No price found for '+esc(sym)+'. Check the ticker (use BRK.B style for share classes).</div>'; return; }
    if (current !== sym) return;
    const p = prof.__err ? {} : prof; const mm = m.__err ? {} : m;
    const isEtf = !p.name;
    if (p.name){ const n = store.get('names', {}); n[sym] = p.name; store.set('names', n); }
    curData = {sym, q, p, m: mm, isEtf};
    renderAnalysis();
    loadExtras(sym, isEtf);
  }catch(e){ showErr(out, e); }
}

function valuationRows(m, price){
  const pe = pick(m, ['peTTM','peBasicExclExtraTTM','peExclExtraTTM','peNormalizedAnnual']);
  const fpe = pick(m, ['forwardPE','peForward']);
  const g = pick(m, ['epsGrowth5Y','epsGrowth3Y','epsGrowthTTMYoy']);
  let peg = pick(m, ['pegTTM','pegRatio']);
  if (peg == null && pe > 0 && g > 0) peg = pe / g;
  const rows = [
    ['P/E (trailing)', pe, v => v <= 0 ? null : v < 15 ? 'cheap' : v <= 25 ? 'fair' : 'rich', 'Price ÷ last 12 months of earnings. S&P 500 long-run average is about 16–20.'],
    ['P/E (forward)', fpe, v => v <= 0 ? null : v < 14 ? 'cheap' : v <= 22 ? 'fair' : 'rich', 'Price ÷ next year’s expected earnings.'],
    ['PEG ratio', peg, v => v <= 0 ? null : v < 1 ? 'cheap' : v <= 2 ? 'fair' : 'rich', 'P/E ÷ earnings growth rate. Under 1 suggests growth is cheap.'],
    ['Price / Book', pick(m, ['pbQuarterly','pbAnnual']), v => v <= 0 ? null : v < 1.5 ? 'cheap' : v <= 4 ? 'fair' : 'rich', 'Price ÷ net assets per share.'],
    ['Price / Sales', pick(m, ['psTTM','psAnnual']), v => v <= 0 ? null : v < 2 ? 'cheap' : v <= 6 ? 'fair' : 'rich', 'Market value ÷ revenue.'],
    ['Price / Free cash flow', pick(m, ['pfcfShareTTM','pfcfShareAnnual']), v => v <= 0 ? null : v < 15 ? 'cheap' : v <= 30 ? 'fair' : 'rich', 'Price ÷ cash left after investment.'],
    ['EV / EBITDA', pick(m, ['evEbitdaTTM','currentEv/ebitdaTTM','enterpriseValue/ebitdaTTM']), v => v <= 0 ? null : v < 10 ? 'cheap' : v <= 18 ? 'fair' : 'rich', 'Whole-company value ÷ operating profit. Accounts for debt.'],
    ['Dividend yield', pick(m, ['dividendYieldIndicatedAnnual','currentDividendYieldTTM']), null, 'Yearly dividend ÷ price, in %.'],
  ];
  const quality = [
    ['EPS growth (5 yr / yr)', pick(m, ['epsGrowth5Y','epsGrowth3Y']), v => v > 12 ? 'cheap' : v >= 0 ? 'fair' : 'rich', '%'],
    ['Revenue growth (TTM)', pick(m, ['revenueGrowthTTMYoy','revenueGrowthQuarterlyYoy']), v => v > 10 ? 'cheap' : v >= 0 ? 'fair' : 'rich', '%'],
    ['Return on equity', pick(m, ['roeTTM','roeRfy']), v => v > 15 ? 'cheap' : v >= 8 ? 'fair' : 'rich', '%'],
    ['Net profit margin', pick(m, ['netProfitMarginTTM','netProfitMarginAnnual']), v => v > 15 ? 'cheap' : v >= 5 ? 'fair' : 'rich', '%'],
    ['Gross margin', pick(m, ['grossMarginTTM','grossMarginAnnual']), v => v > 40 ? 'cheap' : v >= 20 ? 'fair' : 'rich', '%'],
    ['Debt / Equity', pick(m, ['totalDebt/totalEquityQuarterly','totalDebt/totalEquityAnnual']), v => v < 0.5 ? 'cheap' : v <= 1.5 ? 'fair' : 'rich', 'x'],
    ['Current ratio', pick(m, ['currentRatioQuarterly','currentRatioAnnual']), v => v > 1.5 ? 'cheap' : v >= 1 ? 'fair' : 'rich', 'x'],
    ['Beta (volatility vs market)', pick(m, ['beta']), null, 'x'],
  ];
  return {rows, quality, pe, peg, g};
}
const tagTxt = {cheap:['t-cheap','Attractive'], fair:['t-fair','Fair'], rich:['t-rich','Expensive']};
const qualTxt = {cheap:['t-cheap','Strong'], fair:['t-fair','OK'], rich:['t-rich','Weak']};

function models(m, price, A){
  const eps = pick(m, ['epsTTM','epsBasicExclExtraItemsTTM','epsExclExtraItemsTTM','epsInclExtraItemsTTM']);
  const bvps = pick(m, ['bookValuePerShareQuarterly','bookValuePerShareAnnual']);
  const pfcf = pick(m, ['pfcfShareTTM','pfcfShareAnnual']);
  const fcfps = pfcf > 0 ? price / pfcf : null;
  const g = A.g;
  const out = [];
  if (eps > 0 && bvps > 0) out.push(['Graham number', Math.sqrt(22.5*eps*bvps), 'Ben Graham’s conservative value: √(22.5 × EPS × book value per share).']);
  if (eps > 0) out.push(['Graham growth formula', eps*(8.5 + 2*Math.min(g, 25))*4.4/A.aaa, 'EPS × (8.5 + 2 × growth) × 4.4 ÷ AAA bond yield.']);
  if (eps > 0 && g > 0) out.push(['Peter Lynch (PEG = 1)', eps*Math.min(Math.max(g, 5), 30), 'Fair P/E equals the growth rate (capped 5–30).']);
  if (eps > 0) out.push(['Market multiple', eps*A.mpe, 'EPS × the P/E you expect the market to pay.']);
  if (fcfps > 0){
    let pv = 0, f = fcfps; const r = A.r/100, tg = A.tg/100;
    for (let y = 1; y <= 10; y++){ const gy = y <= 5 ? g/100 : g/100 - (g/100 - tg)*(y-5)/5; f *= 1+gy; pv += f/Math.pow(1+r, y); }
    if (r > tg) pv += f*(1+tg)/(r-tg)/Math.pow(1+r, 10);
    out.push(['Discounted cash flow', pv, '10-yr free cash flow: '+g.toFixed(1)+'% growth fading to '+A.tg+'%, discounted at '+A.r+'%.']);
  }
  if (A.target > 0) out.push(['Analyst target (mean)', A.target, 'Average 12-month Wall Street price target.']);
  return {list: out, eps, fcfps};
}

function renderAnalysis(){
  if (!curData) return;
  const {sym, q, p, m, isEtf} = curData;
  const price = q.c;
  const V = valuationRows(m, price);
  const saved = store.get('assump.'+sym, null);
  const defG = Math.round(Math.min(Math.max(V.g ?? 8, 2), 20)*10)/10;
  const A = Object.assign({g: defG, r: 9, tg: 3, aaa: 5, mpe: 20, target: curData.target || 0}, saved || {}, {target: curData.target || 0});
  const M = models(m, price, A);
  const fv = median(M.list.map(x => x[1]));
  const up = fv ? (fv/price - 1)*100 : null;
  const verdict = up == null ? (isEtf ? 'ETF: judge it by what it holds, fees and trend' : 'Not enough earnings data for a fair-value estimate')
    : up > 15 ? 'Looks undervalued by about '+Math.round(up)+'%' : up < -15 ? 'Looks overvalued by about '+Math.round(-up)+'%' : 'Trading near fair value';
  const inWatch = watch.includes(sym);
  const hi = pick(m, ['52WeekHigh']), lo = pick(m, ['52WeekLow']);
  const pos = hi && lo && hi > lo ? Math.max(0, Math.min(100, Math.round((price-lo)/(hi-lo)*100))) : null;
  const rowHtml = (rs, txt, unitSuffix) => rs.map(([n, v, f, h]) => {
    const t = (v != null && f) ? f(v) : null; const tt = t ? txt[t] : null;
    const shown = v == null ? '—' : (h === '%' || n.includes('yield')) ? fmt(v, 2)+'%' : fmt(v, 2) + (h === 'x' ? '×' : '');
    return '<tr><td>'+esc(n)+(h && h.length > 2 ? '<div class="small">'+esc(h)+'</div>' : '')+'</td><td class="num">'+esc(shown)+'</td><td>'+(tt ? '<span class="tag '+tt[0]+'">'+tt[1]+'</span>' : '')+'</td></tr>'; }).join('');
  $('#analysis').innerHTML =
    '<div class="az-head"><h2>'+esc(sym)+'</h2><div class="az-price">'+money(price)+'</div><span class="pill bg'+cls(q.dp)+'">'+pct(q.dp)+'</span>'
    +'<button class="chip" id="toggleWatch">'+(inWatch ? '✓ In watchlist' : '+ Watchlist')+'</button>'
    +'<div class="co">'+esc(p.name || 'Exchange-traded fund')+(p.finnhubIndustry ? ' · '+esc(p.finnhubIndustry) : '')+(p.marketCapitalization ? ' · Mkt cap $'+big(p.marketCapitalization*1e6) : '')+'</div></div>'
    +'<div class="verdict"><div class="big">'+esc(verdict)+'</div>'
      +'<div><div class="k">Blended fair value</div><div class="v">'+money(fv)+'</div></div>'
      +'<div><div class="k">Upside / downside</div><div class="v">'+pct(up, 1)+'</div></div>'
      +'<div><div class="k">52-wk range position</div><div class="v">'+(pos == null ? '—' : pos+'%')+'</div></div>'
      +'<div><div class="k">1-yr return</div><div class="v">'+pct(pick(m, ['52WeekPriceReturnDaily']), 1)+'</div></div></div>'
    +'<h3>Valuation ratios</h3><table><thead><tr><th>Metric</th><th class="num">Value</th><th>Read</th></tr></thead><tbody>'+rowHtml(V.rows, tagTxt)+'</tbody></table>'
    +'<h3>Fair value models</h3>'
    +(M.list.length ? '<div class="models">'+M.list.map(([n, v, h]) => '<div class="model"><div class="m">'+esc(n)+'</div><div class="fv '+(v >= price ? 'up' : 'dn')+'">'+money(v)+'</div><div class="h">'+esc(h)+' '+pct((v/price-1)*100, 0)+' vs price.</div></div>').join('')+'</div>'
      : '<p class="note">'+(isEtf ? 'ETFs have no single earnings stream, so price models do not apply. Compare its P/E above (if shown), expense ratio and trend.' : 'Company has negative or missing earnings and cash flow, so earnings-based models do not apply.')+'</p>')
    +'<details><summary style="cursor:pointer;margin-top:10px;font-weight:600">Your assumptions</summary><div class="assump">'
      +[['g','Growth next 5 yrs %'],['r','Discount rate %'],['tg','Terminal growth %'],['aaa','AAA bond yield %'],['mpe','Fair market P/E']].map(([k, l]) => '<div><label for="a_'+k+'">'+l+'</label><input id="a_'+k+'" data-a="'+k+'" type="number" step="0.5" inputmode="decimal" value="'+esc(A[k])+'"></div>').join('')
    +'</div><button class="chip" id="resetA">Reset to defaults</button></details>'
    +'<h3>Quality & growth</h3><table><thead><tr><th>Metric</th><th class="num">Value</th><th>Read</th></tr></thead><tbody>'+rowHtml(V.quality, qualTxt)+'</tbody></table>'
    +'<h3>Performance</h3><div class="bars" id="perf"></div>'
    +'<div id="extras"><p class="empty">Loading analysts, insiders, politicians and news…</p></div>';
  const perf = [['1 week','5DayPriceReturnDaily'],['13 weeks','13WeekPriceReturnDaily'],['26 weeks','26WeekPriceReturnDaily'],['Year to date','yearToDatePriceReturnDaily'],['52 weeks','52WeekPriceReturnDaily']]
    .map(([n, k]) => [n, '', num(m[k])]).filter(x => x[2] != null);
  $('#perf').innerHTML = perf.length ? barRows(perf) : '<p class="note">No performance history.</p>';
  if (curData.extrasHtml) $('#extras').innerHTML = curData.extrasHtml;
}

async function loadExtras(sym, isEtf){
  const from = daysAgo(10), to = ymd(new Date());
  const [rec, earn, ins, sent, news, pt, cong, sen, hou] = await Promise.all([
    safe(fh('/stock/recommendation', {symbol:sym}, 6*3600, true)),
    safe(fh('/stock/earnings', {symbol:sym}, 6*3600, true)),
    safe(fh('/stock/insider-transactions', {symbol:sym, from:daysAgo(180), to}, 3600, true)),
    safe(fh('/stock/insider-sentiment', {symbol:sym, from:daysAgo(365), to}, 6*3600, true)),
    safe(fh('/company-news', {symbol:sym, from, to}, 600)),
    safe(fh('/stock/price-target', {symbol:sym}, 6*3600, true)),
    safe(fh('/stock/congressional-trading', {symbol:sym, from:daysAgo(730), to}, 3600, true)),
    keys.fmp ? safe(fmp('/senate-trades', {symbol:sym})) : Promise.resolve(null),
    keys.fmp ? safe(fmp('/house-trades', {symbol:sym})) : Promise.resolve(null),
  ]);
  if (current !== sym) return;
  let h = '';
  // analysts
  if (!rec.__err && rec.length){
    const r = rec[0]; const t = r.strongBuy + r.buy + r.hold + r.sell + r.strongSell || 1;
    const seg = [['Strong buy', r.strongBuy, '#0a7d45'], ['Buy', r.buy, '#3ccf86'], ['Hold', r.hold, '#8a817c'], ['Sell', r.sell, '#ff6a5c'], ['Strong sell', r.strongSell, '#b3150b']];
    h += '<h3>Wall Street analysts</h3><div class="rec">'+seg.filter(s => s[1]).map(s => '<span style="width:'+(s[1]/t*100)+'%;background:'+s[2]+'" title="'+s[0]+'">'+s[1]+'</span>').join('')+'</div>'
      +'<p class="small">'+seg.map(s => s[0]+' '+s[1]).join(' · ')+' — '+esc(r.period)+'. '+Math.round((r.strongBuy + r.buy)/t*100)+'% rate it a buy.</p>';
  }
  if (!pt.__err && num(pt.targetMean)){
    curData.target = pt.targetMean;
    h += '<p>Price target: low '+money(pt.targetLow)+' · mean <b>'+money(pt.targetMean)+'</b> · high '+money(pt.targetHigh)+'</p>';
  }
  if (!earn.__err && earn.length){
    h += '<h3>Earnings vs estimates</h3><table><thead><tr><th>Quarter</th><th class="num">Actual</th><th class="num">Estimate</th><th class="num">Surprise</th></tr></thead><tbody>'
      + earn.slice(0, 4).map(e => '<tr><td>'+esc(e.period)+'</td><td class="num">'+fmt(e.actual)+'</td><td class="num">'+fmt(e.estimate)+'</td><td class="num '+cls(e.surprisePercent)+'">'+pct(e.surprisePercent, 1)+'</td></tr>').join('')+'</tbody></table>';
  }
  // politicians
  h += '<h3>Politician trades</h3>';
  const pol = [];
  if (!cong.__err && cong?.data?.length) cong.data.forEach(c => pol.push({d: c.transactionDate, who: c.name, pos: c.position, type: c.transactionType, amt: amtRange(c.amountFrom, c.amountTo)}));
  [sen, hou].forEach((src, i) => { if (src && !src.__err && Array.isArray(src)) src.forEach(c => pol.push({d: c.transactionDate, who: ((c.firstName||'')+' '+(c.lastName||'')).trim() || c.representative || c.office, pos: i ? 'House' : 'Senate', type: c.type, amt: c.amount})); });
  if (pol.length){
    pol.sort((a, b) => String(b.d).localeCompare(String(a.d)));
    h += tradeTable(pol.slice(0, 15));
  } else {
    const why = keys.fmp ? (sen?.__err?.message || 'No disclosed trades found for '+sym+'.') : 'Congress trade data needs the optional FMP key (Settings) or a paid Finnhub plan.';
    h += '<p class="note">'+esc(why)+' You can also check <a href="https://www.capitoltrades.com/issuers?search='+encodeURIComponent(sym)+'" target="_blank" rel="noopener">Capitol Trades</a> or <a href="https://www.quiverquant.com/congresstrading/stock/'+encodeURIComponent(sym)+'" target="_blank" rel="noopener">Quiver Quant</a>.</p>';
  }
  // insiders
  if (!isEtf){
    h += '<h3>Company insiders (last 6 months)</h3>';
    if (!sent.__err && sent?.data?.length){
      const ms = sent.data.slice(-6); const avg = ms.reduce((s, x) => s + x.mspr, 0)/ms.length;
      h += '<p>Insider sentiment score: <b class="'+cls(avg)+'">'+fmt(avg, 1)+'</b> <span class="small">(−100 heavy selling … +100 heavy buying, last 6 months)</span></p>';
    }
    const tx = (!ins.__err && ins?.data) ? ins.data.filter(t => t.transactionCode === 'P' || t.transactionCode === 'S') : [];
    if (tx.length){
      const buy = tx.filter(t => t.transactionCode === 'P').reduce((s, t) => s + Math.abs(t.change*(t.transactionPrice||0)), 0);
      const sell = tx.filter(t => t.transactionCode === 'S').reduce((s, t) => s + Math.abs(t.change*(t.transactionPrice||0)), 0);
      h += '<p>Open-market buys <b class="up">$'+big(buy)+'</b> vs sells <b class="dn">$'+big(sell)+'</b></p>' + insiderTable(tx.slice(0, 12).map(t => ({...t, symbol: sym})), false);
    } else h += '<p class="note">'+esc(ins.__err?.message || 'No open-market insider buys or sells in the last 6 months.')+'</p>';
  }
  // news
  h += '<h3>'+esc(sym)+' news</h3>';
  h += (!news.__err && news.length) ? '<div class="news">'+news.slice(0, 12).map(newsItem).join('')+'</div>' : '<p class="note">No recent company news.</p>';
  curData.extrasHtml = h;
  if (curData.target) renderAnalysis(); else $('#extras').innerHTML = h;
}
const amtRange = (a, b) => num(a) && num(b) ? '$'+big(a)+'–$'+big(b) : num(a) ? '$'+big(a)+'+' : '';
function tradeTable(rows){
  return '<div class="scroll"><table class="stack"><thead><tr><th>Date</th><th>Politician</th><th>Ticker</th><th>Trade</th><th>Amount</th></tr></thead><tbody>'
    + rows.map(r => { const buy = /purchase|buy/i.test(r.type||''); const sell = /sale|sell/i.test(r.type||'');
      return '<tr><td>'+esc(r.d)+'</td><td>'+esc(r.who)+(r.pos ? ' <span class="small">'+esc(r.pos)+'</span>' : '')+'</td><td>'+(r.sym ? '<a href="#" data-sym="'+esc(r.sym)+'">'+esc(r.sym)+'</a>' : '')+'</td><td><span class="tag '+(buy ? 't-cheap' : sell ? 't-rich' : 't-fair')+'">'+esc(r.type || '—')+'</span></td><td>'+esc(r.amt || '—')+'</td></tr>'; }).join('')
    + '</tbody></table></div>';
}
function insiderTable(tx, showSym){
  return '<div class="scroll"><table class="stack"><thead><tr><th>Date</th>'+(showSym ? '<th>Ticker</th>' : '')+'<th>Insider</th><th>Trade</th><th class="num">Shares</th><th class="num">Value</th></tr></thead><tbody>'
    + tx.map(t => '<tr><td>'+esc(t.transactionDate)+'</td>'+(showSym ? '<td><a href="#" data-sym="'+esc(t.symbol)+'">'+esc(t.symbol)+'</a></td>' : '')+'<td>'+esc(t.name)+'</td><td><span class="tag '+(t.transactionCode === 'P' ? 't-cheap">Buy' : 't-rich">Sell')+'</span></td><td class="num">'+big(Math.abs(t.change))+'</td><td class="num">$'+big(Math.abs(t.change*(t.transactionPrice||0)))+'</td></tr>').join('')
    + '</tbody></table></div>';
}

/* ---------- FLOWS & COMMODITIES ---------- */
const SECTORS = [['XLK','Technology'],['XLC','Communication'],['XLY','Consumer disc.'],['XLP','Consumer staples'],['XLF','Financials'],['XLV','Health care'],['XLI','Industrials'],['XLE','Energy'],['XLB','Materials'],['XLU','Utilities'],['XLRE','Real estate']];
const ASSETS = [['SPY','US stocks'],['EFA','Developed intl'],['EEM','Emerging mkts'],['TLT','Long Treasuries'],['IEF','7–10y Treasuries'],['LQD','Corp. bonds'],['HYG','Junk bonds'],['GLD','Gold'],['UUP','US dollar'],['IBIT','Bitcoin'],['VNQ','REITs']];
const STYLES = [['VUG','Large growth'],['VTV','Large value'],['IJH','Mid caps'],['IWM','Small caps'],['MTUM','Momentum'],['USMV','Low volatility'],['SMH','Semiconductors'],['ARKK','Disruptive tech']];
const COMMS = [['GLD','Gold','Precious metal'],['SLV','Silver','Precious metal'],['PPLT','Platinum','Precious metal'],['CPER','Copper','Industrial metal'],['DBB','Base metals','Aluminium, zinc, copper'],['USO','WTI crude oil','Energy'],['BNO','Brent crude','Energy'],['UNG','Natural gas','Energy'],['UGA','Gasoline','Energy'],['URA','Uranium','Energy'],['DBA','Agriculture','Broad crops'],['CORN','Corn','Grain'],['WEAT','Wheat','Grain'],['SOYB','Soybeans','Grain'],['CANE','Sugar','Soft'],['DBC','Broad commodities','Index']];
let range = 'd';
async function perfFor(list){
  const qs = await Promise.all(list.map(([s]) => safe(quote(s))));
  let ms = list.map(() => ({}));
  if (range !== 'd') ms = await Promise.all(list.map(([s]) => safe(metric(s))));
  return list.map(([s, n], i) => [n, s, range === 'd' ? (qs[i].__err ? null : qs[i].dp) : num(ms[i][range === 'w' ? '13WeekPriceReturnDaily' : '52WeekPriceReturnDaily'])]);
}
function barRows(rows){
  const max = Math.max(1e-9, ...rows.map(r => Math.abs(r[2] ?? 0)));
  return rows.map(([n, s, v]) => { const w = v == null ? 0 : Math.abs(v)/max*50;
    return '<div class="br"'+(s ? ' data-sym="'+esc(s)+'" role="button" tabindex="0" style="cursor:pointer"' : '')+'><div class="lab">'+esc(n)+(s ? '<small>'+esc(s)+'</small>' : '')+'</div><div class="trk"><i style="'+(v >= 0 ? 'left:50%' : 'right:50%')+';width:'+w+'%;background:var(--'+(v >= 0 ? 'up' : 'dn')+')"></i></div><div class="v '+cls(v)+'">'+pct(v, 1)+'</div></div>'; }).join('');
}
async function loadFlows(){
  if (!keys.fh){ $('#sectors').innerHTML = '<div class="err">Add your free Finnhub key in Settings (⚙).</div>'; return; }
  if (!$('#sectors').children.length) ['#sectors','#assets','#styles'].forEach(id => $(id).innerHTML = '<p class="note">Loading… (the free data plan allows 60 requests a minute, so the first load can take a moment)</p>');
  const sort = a => a.sort((x, y) => (y[2] ?? -1e9) - (x[2] ?? -1e9));
  const [sec, ast, sty] = await Promise.all([perfFor(SECTORS), perfFor(ASSETS), perfFor(STYLES)]);
  sort(sec); sort(ast); sort(sty);
  $('#sectors').innerHTML = barRows(sec); $('#assets').innerHTML = barRows(ast); $('#styles').innerHTML = barRows(sty);
  const ok = sec.filter(x => x[2] != null);
  if (ok.length > 1){ const lbl = {d:'today', w:'over 13 weeks', y:'over 52 weeks'}[range];
    $('#flowHead').textContent = 'Money into '+ok[0][0]+', out of '+ok[ok.length-1][0]+' '+lbl; }
}
async function loadComms(){
  if (!keys.fh){ $('#comms').innerHTML = '<div class="err">Add your free Finnhub key in Settings (⚙).</div>'; return; }
  if (!$('#comms').children.length) $('#comms').innerHTML = '<p class="note">Loading… (the free data plan allows 60 requests a minute)</p>';
  const qs = await Promise.all(COMMS.map(([s]) => safe(quote(s))));
  $('#comms').innerHTML = COMMS.map(([s, n, t], i) => { const q = qs[i];
    return '<button class="tile" data-sym="'+esc(s)+'"><div class="n">'+esc(n)+'</div><div class="t">'+esc(t)+' · '+esc(s)+'</div><div class="p">'+(q.__err ? '—' : money(q.c))+'</div><div class="'+cls(q.dp)+'" style="font-weight:700">'+(q.__err ? esc(q.__err.message) : pct(q.dp))+'</div></button>'; }).join('');
  const ok = COMMS.map((c, i) => [c[1], qs[i].dp]).filter(x => num(x[1]) != null).sort((a, b) => b[1] - a[1]);
  if (ok.length > 1) $('#commHead').textContent = ok[0][0]+' leads '+pct(ok[0][1], 1)+', '+ok[ok.length-1][0]+' lags '+pct(ok[ok.length-1][1], 1);
}

/* ---------- SMART MONEY ---------- */
const FUNDS = [
  ['Warren Buffett','Berkshire Hathaway','0001067983','BRK'],['Bill Ackman','Pershing Square','0001336528','psc'],
  ['Michael Burry','Scion Asset Mgmt','0001649339','SAM'],['Ray Dalio','Bridgewater Associates','0001350694',''],
  ['Stanley Druckenmiller','Duquesne Family Office','0001536411',''],['David Tepper','Appaloosa','0001656456','AM'],
  ['Cathie Wood','ARK Investment','0001697748',''],['Seth Klarman','Baupost Group','0001061768','BAUPOST'],
  ['Dan Loeb','Third Point','0001040273','tp'],['Chase Coleman','Tiger Global','0001167483',''],
  ['Jim Simons (fund)','Renaissance Technologies','0001037389',''],['Li Lu','Himalaya Capital','0001709323','HC'],
];
let smartTab = 'congress';
async function loadSmart(){
  const el = $('#smart');
  if (smartTab === 'funds'){
    el.innerHTML = '<p>Big funds must report their US stock holdings to the SEC every quarter in a 13F filing (published up to 45 days after quarter end). Tap a manager to see their latest filings and holdings.</p><div class="funds">'
      + FUNDS.map(([who, f, cik]) => '<div class="fund"><b>'+esc(who)+'</b><p>'+esc(f)+'</p><a href="https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK='+cik+'&type=13F-HR&dateb=&owner=include&count=40" target="_blank" rel="noopener">SEC 13F filings</a><a href="https://whalewisdom.com/search?q='+encodeURIComponent(f)+'" target="_blank" rel="noopener">Holdings history</a></div>').join('')
      + '</div><p class="note">Overview of what all tracked superinvestors are buying: <a href="https://www.dataroma.com/m/grid.php" target="_blank" rel="noopener">Dataroma top buys</a>. Live 13F data inside the app needs a paid data plan, so these links open the official sources.</p>';
    return;
  }
  if (!keys.fh && smartTab === 'insiders'){ showErr(el, 'Add your free Finnhub key in Settings (⚙).'); return; }
  el.innerHTML = '<p class="empty">Loading… (can take up to a minute on the free data plan)</p>';
  if (smartTab === 'congress'){
    if (!keys.fmp){
      el.innerHTML = '<div class="err">Politician trades need the optional free FMP key. Open Settings (⚙) to add it.</div>'
        + '<p>Members of Congress must disclose stock trades within 45 days (STOCK Act). Browse them now on <a href="https://www.capitoltrades.com/trades" target="_blank" rel="noopener">Capitol Trades</a>, <a href="https://www.quiverquant.com/congresstrading/" target="_blank" rel="noopener">Quiver Quant</a> or the official <a href="https://disclosures-clerk.house.gov/FinancialDisclosure" target="_blank" rel="noopener">House</a> and <a href="https://efdsearch.senate.gov/search/" target="_blank" rel="noopener">Senate</a> sites.</p>';
      return;
    }
    const [s, h] = await Promise.all([safe(fmp('/senate-latest', {page:0, limit:100})), safe(fmp('/house-latest', {page:0, limit:100}))]);
    const rows = [];
    [[s, 'Senate'], [h, 'House']].forEach(([src, pos]) => { if (!src.__err && Array.isArray(src)) src.forEach(c => rows.push({d: c.disclosureDate || c.transactionDate, who: ((c.firstName||'')+' '+(c.lastName||'')).trim() || c.office, pos, sym: c.symbol, type: c.type, amt: c.amount})); });
    if (!rows.length){ showErr(el, s.__err || h.__err || 'No recent disclosures.'); return; }
    rows.sort((a, b) => String(b.d).localeCompare(String(a.d)));
    const tally = {}; rows.forEach(r => { if (!r.sym) return; const t = tally[r.sym] ||= {b:0, s:0}; /purchase|buy/i.test(r.type) ? t.b++ : /sale|sell/i.test(r.type) ? t.s++ : 0; });
    const topB = Object.entries(tally).sort((a, b) => b[1].b - a[1].b).slice(0, 6).filter(x => x[1].b);
    const topS = Object.entries(tally).sort((a, b) => b[1].s - a[1].s).slice(0, 6).filter(x => x[1].s);
    el.innerHTML = '<p><b>Most bought:</b> '+topB.map(([k, v]) => '<button class="chip" data-sym="'+esc(k)+'">'+esc(k)+' ×'+v.b+'</button>').join(' ')+'</p>'
      + '<p><b>Most sold:</b> '+topS.map(([k, v]) => '<button class="chip" data-sym="'+esc(k)+'">'+esc(k)+' ×'+v.s+'</button>').join(' ')+'</p>'
      + '<p class="small">Latest disclosed trades by date filed. Amounts are the ranges politicians report.</p>' + tradeTable(rows.slice(0, 80));
    return;
  }
  // insiders across watchlist
  const syms = watch.slice(0, 20);
  const all = await Promise.all(syms.map(s => safe(fh('/stock/insider-transactions', {symbol:s, from:daysAgo(90), to:ymd(new Date())}, 3600, true))));
  const tx = []; all.forEach((r, i) => { if (!r.__err && r?.data) r.data.filter(t => t.transactionCode === 'P' || t.transactionCode === 'S').forEach(t => tx.push({...t, symbol: syms[i]})); });
  if (!tx.length){ el.innerHTML = '<p class="note">No open-market insider buys or sells in your watchlist over the last 90 days.</p>'; return; }
  tx.sort((a, b) => String(b.transactionDate).localeCompare(String(a.transactionDate)));
  const net = {}; tx.forEach(t => { net[t.symbol] = (net[t.symbol] || 0) + t.change*(t.transactionPrice || 0); });
  const nr = Object.entries(net).map(([s, v]) => [s, '', v/1e6]).sort((a, b) => b[2] - a[2]);
  el.innerHTML = '<p>Net insider buying (+) or selling (−) in your watchlist, last 90 days, $ millions. Insider <b>buying</b> is the stronger signal: executives sell for many reasons, but buy for one.</p>'
    + '<div class="bars">'+nr.map(([s,, v]) => { const max = Math.max(...nr.map(x => Math.abs(x[2])), 1e-9); const w = Math.abs(v)/max*50;
      return '<div class="br" data-sym="'+esc(s)+'" role="button" tabindex="0" style="cursor:pointer"><div class="lab">'+esc(s)+'</div><div class="trk"><i style="'+(v >= 0 ? 'left:50%' : 'right:50%')+';width:'+w+'%;background:var(--'+(v >= 0 ? 'up' : 'dn')+')"></i></div><div class="v '+cls(v)+'">'+(v >= 0 ? '+' : '−')+'$'+fmt(Math.abs(v), 1)+'M</div></div>'; }).join('')+'</div>'
    + '<h3>Latest insider trades</h3>' + insiderTable(tx.slice(0, 60), true);
}

/* ---------- navigation ---------- */
let view = 'markets';
async function refreshAnalyze(){
  if (!current || !curData || curData.sym !== current) return;
  try{ const q = await quote(current); if (!q?.c || curData.sym !== current) return; curData.q = q;
    const p = $('#azPrice'), c = $('#azChg'); if (p) p.textContent = money(q.c); if (c){ c.textContent = pct(q.dp); c.className = 'pill bg'+cls(q.dp); } }catch{}
}
const loaders = {markets: () => { loadMarkets(); }, analyze: refreshAnalyze, flows: loadFlows, comm: loadComms, smart: loadSmart};
function go(v, load = true){
  const changed = view !== v; view = v;
  document.querySelectorAll('.view').forEach(s => s.hidden = s.id !== 'v-'+v);
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  store.set('view', v);
  if (load) (loaders[v] || (() => {}))();
  if (changed) window.scrollTo(0, 0);
}
$('#tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b){ location.hash = b.dataset.v; } });
addEventListener('hashchange', () => { const h = location.hash.slice(1); if (loaders[h] && h !== view) go(h); });

document.addEventListener('click', e => {
  const rm = e.target.closest('[data-rm]');
  if (rm){ watch = watch.filter(s => s !== rm.dataset.rm); store.set('watch', watch); renderWatch(); return; }
  const s = e.target.closest('[data-sym]');
  if (s && !e.target.closest('#suggest')){ e.preventDefault(); analyze(s.dataset.sym); return; }
  if (e.target.id === 'toggleWatch' && current){
    watch = watch.includes(current) ? watch.filter(x => x !== current) : [...watch, current]; store.set('watch', watch);
    e.target.textContent = watch.includes(current) ? '✓ In watchlist' : '+ Watchlist';
  }
  if (e.target.id === 'resetA' && current){ try{ localStorage.removeItem('mp.assump.'+current); }catch{} renderAnalysis(); }
});
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('.br[data-sym]')) analyze(e.target.dataset.sym); });
document.addEventListener('change', e => {
  const a = e.target.dataset?.a; if (!a || !current) return;
  const cur = store.get('assump.'+current, {}) || {}; const v = parseFloat(e.target.value);
  if (isFinite(v)){ cur[a] = v; store.set('assump.'+current, cur); renderAnalysis(); }
});

$('#addForm').addEventListener('submit', e => { e.preventDefault();
  const s = $('#addSym').value.trim().toUpperCase(); if (!s) return;
  if (!watch.includes(s)){ watch.unshift(s); store.set('watch', watch); }
  $('#addSym').value = ''; renderWatch(); });

$('#searchForm').addEventListener('submit', e => { e.preventDefault(); analyze($('#q').value); });
let st; $('#q').addEventListener('input', () => { clearTimeout(st); const v = $('#q').value.trim();
  if (v.length < 2 || !keys.fh){ $('#suggest').innerHTML = ''; return; }
  st = setTimeout(async () => { try{ const r = await fh('/search', {q:v, exchange:'US'}, 3600);
    $('#suggest').innerHTML = (r.result || []).filter(x => !x.symbol.includes(':')).slice(0, 8)
      .map(x => '<button data-pick="'+esc(x.symbol)+'">'+esc(x.symbol)+' · '+esc(x.description)+'</button>').join(''); }catch{} }, 350); });
$('#suggest').addEventListener('click', e => { const b = e.target.closest('[data-pick]'); if (b) analyze(b.dataset.pick); });

document.querySelectorAll('[data-range]').forEach(b => b.onclick = () => { range = b.dataset.range;
  document.querySelectorAll('[data-range]').forEach(x => x.classList.toggle('on', x === b)); loadFlows(); });
$('#smartSeg').addEventListener('click', e => { const b = e.target.closest('[data-s]'); if (!b) return; smartTab = b.dataset.s;
  document.querySelectorAll('#smartSeg button').forEach(x => x.classList.toggle('on', x === b)); loadSmart(); });

/* ---------- settings dialog ---------- */
const dlg = $('#settings');
function openSettings(){ $('#fhKey').value = keys.fh; $('#fmpKey').value = keys.fmp; $('#refreshSec').value = String(refreshSec); dlg.showModal(); }
$('#openSettings').onclick = openSettings;
$('#closeSet').onclick = () => dlg.close();
$('#setForm').addEventListener('submit', e => {
  keys = {fh: $('#fhKey').value.trim(), fmp: $('#fmpKey').value.trim()}; store.set('keys', keys);
  refreshSec = +$('#refreshSec').value; store.set('refresh', refreshSec); mem.clear(); schedule(); refreshAll();
});

/* ---------- refresh loop ---------- */
let timer;
function refreshAll(){ loadNews(); (loaders[view] || (() => {}))(); }
function schedule(){ clearInterval(timer); if (refreshSec > 0) timer = setInterval(() => { if (!document.hidden) refreshAll(); }, refreshSec*1000); }
$('#refresh').onclick = () => { mem.clear(); refreshAll(); };
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshAll(); });

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

const start = location.hash.slice(1);
go(loaders[start] ? start : 'markets', false);
if (!keys.fh){ setStatus('Setup needed'); loadMarkets(); setTimeout(openSettings, 400); }
else refreshAll();
schedule();
}
