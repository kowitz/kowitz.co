/*
 * Entwife OrderDesk: a deliberately enterprise-y fake internal tool for a fake florist.
 * Plain ES modules, no build step. Everything is client-side and fake.
 *
 * Routes (hash based so every screen is deep-linkable):
 *   #/lookup?by=order|email&match=exact|begins|contains&q=...
 *   #/customers?name=&tier=&flag=&acct=&sort=&dir=
 *   #/orders?no=&cust=&rcpt=&sts=&pmt=&svc=&rgn=&from=&to=&sort=&dir=&page=&size=
 *   #/customer/C-10231?tab=general|orders|payment|addresses|notes
 *   #/order/EF-108134?tab=general|items|delivery|billing|shipment|history
 *   #/order/EF-108134/track
 *   #/tracking
 *   #/refunds
 *   #/training
 */

import {
  CUSTOMERS,
  CUSTOMERS_BY_ID,
  ORDERS,
  ALL_ORDERS,
  SERVICES,
  REGIONS,
  FULFILLMENT_STATUS,
  PAYMENT_STATUS,
  REFUND_REASONS,
  SUPERVISOR_CODE,
  SUPERVISOR_THRESHOLD,
  DATA_NOW,
  SCENARIOS,
} from '/flower-shop/data.js';

const APP = 'Entwife OrderDesk';
const COMPANY = 'Entwife Floral Co.';
const VALID_USER = 'admin';
const GUEST_USER = 'guest';
const VALID_PASS = 'password';
const DOMAIN_DEFAULT = 'ENTWIFE';
const SERVER = 'HOBBITON-01';
const KEYS = {
  session: 'orderdesk.session.v3',
  refunds: 'orderdesk.refunds.v3',
  prefs: 'orderdesk.prefs.v3',
  recent: 'orderdesk.recent.v3',
};
const TIERS = { GLD: 'Elanor Club Gold', SLV: 'Elanor Club Silver', STD: 'Standard' };
// Fulfillment status groupings used by queues, filters and counts.
const ATTN_CODES = ['EXC', 'HLD', 'DLY', 'RTS'];
const CLOSED_STATUSES = ['Delivered', 'Cancelled', 'Returned to Sender'];
const FLAGS = {
  VIP: 'VIP — route escalations to a supervisor',
  WATCH: 'Refund watchlist',
  FRAUD: 'Fraud review (RiskOps)',
  CALLAHEAD: 'Driver must call ahead',
  NOADDR: 'No fixed address',
};

const app = document.getElementById('app');
const layer = document.getElementById('layer');

const state = {
  sel: {},
  lastLookup: '#/lookup',
  lastCustomerList: '#/lookup',
  lastRegister: '#/orders',
  minimized: false,
  maximized: false,
  status: null,
  trackingFromOrder: false,
  treeCollapsed: new Set(),
  ctx: {},
};

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const pad2 = (n) => String(n).padStart(2, '0');
const fmtDate = (d) => (d ? `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}/${d.getFullYear()}` : '');
const fmtTime = (d) => (d ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : '');
const fmtDT = (d) => (d ? `${fmtDate(d)} ${fmtTime(d)}` : '');
const fmtDay = (d) => (d ? `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${fmtDate(d)}` : '');
const money = (c) => `${c < 0 ? '-' : ''}$${(Math.abs(c) / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;
const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const addrHtml = (a, sep = '<br>') =>
  [a.company, a.street, `${a.town}, ${a.region} ${a.postcode}`].filter(Boolean).map(esc).join(sep);
const cardLabel = (card) => `${card.brand} ending in ${card.last4}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function cardExpired(card, ref = DATA_NOW) {
  const [mm, yy] = card.exp.split('/').map(Number);
  const end = new Date(2000 + yy, mm, 0, 23, 59);
  return end < ref;
}
function cardExpiringSoon(card) {
  const [mm, yy] = card.exp.split('/').map(Number);
  const end = new Date(2000 + yy, mm, 0);
  return !cardExpired(card) && end - DATA_NOW < 1000 * 60 * 60 * 24 * 62;
}

// Delivery date wording depends on where the order is in its life.
function estLabel(o) {
  if (o.deliveredAt) return 'Delivered';
  if (o.returnedAt) return 'Returned to sender';
  if (o.status === 'Delayed') return 'Revised est. delivery';
  if (o.status === 'Scheduled') return 'Scheduled delivery';
  if (o.status === 'Delivery Exception' && o.estDelivery) return 'Redelivery';
  return 'Est. delivery';
}
function estValue(o) {
  if (o.deliveredAt) return fmtDT(o.deliveredAt);
  if (o.returnedAt) return fmtDT(o.returnedAt);
  if (!o.estDelivery) return o.status === 'Delivery Exception' ? 'Unknown (carrier claim open)' : '';
  return fmtDay(o.estDelivery);
}
function problemNotice(o) {
  if (o.status === 'Delayed') return notice('warn', `<b>Carrier delay:</b> ${esc(o.delay)} Revised estimate: <b>${esc(fmtDay(o.estDelivery))}</b> (originally ${esc(fmtDay(o.originalEst))}).`);
  if (o.exception) return notice('error', `<b>Carrier exception:</b> ${esc(o.exception)}`);
  if (o.rts) return notice('error', `<b>Returned to sender:</b> ${esc(o.rts)} Returned ${esc(fmtDate(o.returnedAt))}.`);
  if (o.hold) return notice('error', `<b>On hold:</b> ${esc(o.hold)}`);
  return '';
}

// ---------------------------------------------------------------------------
// Storage: session, prefs, refunds issued in this browser, recently viewed
// ---------------------------------------------------------------------------

const store = {
  get(k, fallback, s = localStorage) {
    try {
      const v = s.getItem(k);
      return v ? JSON.parse(v) : fallback;
    } catch {
      return fallback;
    }
  },
  set(k, v, s = localStorage) {
    try {
      s.setItem(k, JSON.stringify(v));
    } catch {
      /* storage unavailable */
    }
  },
  del(k, s = localStorage) {
    try {
      s.removeItem(k);
    } catch {
      /* storage unavailable */
    }
  },
};

// The sign-in is kept in localStorage, so it survives reloads, new tabs and browser
// restarts until the user logs off.
const getSession = () => store.get(KEYS.session, null);
function clearSession() {
  store.del(KEYS.session);
  store.del(KEYS.recent, sessionStorage);
}
const getPrefs = () => ({ motd: true, statusBar: true, tree: true, pageSize: 25, ...store.get(KEYS.prefs, {}) });
const setPref = (k, v) => store.set(KEYS.prefs, { ...store.get(KEYS.prefs, {}), [k]: v });

let overlay = store.get(KEYS.refunds, {});
function refundsFor(o) {
  const extra = (overlay[o.id] || []).map((r) => ({ ...r, at: new Date(r.at), session: true }));
  return [...o.refunds, ...extra].sort((a, b) => a.at - b.at);
}
function addRefund(o, r) {
  overlay = { ...overlay, [o.id]: [...(overlay[o.id] || []), { ...r, at: r.at.toISOString() }] };
  store.set(KEYS.refunds, overlay);
}
function totalsFor(o) {
  const refunded = refundsFor(o).reduce((s, r) => s + r.amount, 0);
  const chargeback = o.chargeback ? o.chargeback.amount : 0;
  const total = o.totals.total;
  const refundable = o.payment.captured && !o.chargeback ? Math.max(0, total - refunded) : 0;
  return { ...o.totals, refunded, chargeback, net: total - refunded - chargeback, refundable };
}
function paymentStatus(o) {
  if (o.chargeback) return 'Chargeback';
  if (!o.payment.captured) return 'Authorized';
  const t = totalsFor(o);
  if (t.refunded <= 0) return 'Captured';
  return t.refunded >= t.total ? 'Refunded' : 'Partially Refunded';
}
const recentIds = () => store.get(KEYS.recent, [], sessionStorage);
function pushRecent(id) {
  const list = [id, ...recentIds().filter((x) => x !== id)].slice(0, 5);
  store.set(KEYS.recent, list, sessionStorage);
}

// ---------------------------------------------------------------------------
// Icons
// ---------------------------------------------------------------------------

const svg = (size, vb, body) =>
  `<svg class="ico" width="${size}" height="${size}" viewBox="0 0 ${vb} ${vb}" aria-hidden="true" focusable="false">${body}</svg>`;

const ICON = {
  flower: (s = 16) =>
    svg(s, 16, `<path d="M7.2 9h1.6v7H7.2z" fill="#006000"/><path d="M8.6 13.6c.8-1.9 2.6-3 4.9-3-.8 2-2.7 3-4.9 3z" fill="#00a000"/><path d="M7.4 14.4c-.8-1.6-2.5-2.3-4.6-2.3.8 1.7 2.6 2.3 4.6 2.3z" fill="#00a000"/><g fill="#ff4fa8" stroke="#8b0050" stroke-width=".8"><circle cx="8" cy="2.8" r="2.3"/><circle cx="4.3" cy="5.4" r="2.3"/><circle cx="11.7" cy="5.4" r="2.3"/><circle cx="5.7" cy="9.3" r="2.3"/><circle cx="10.3" cy="9.3" r="2.3"/></g><circle cx="8" cy="6.5" r="2" fill="#ffd400" stroke="#a06000" stroke-width=".8"/>`),
  find: (s = 16) =>
    svg(s, 16, `<path d="M10 10l4.6 4.6" stroke="#5a2d00" stroke-width="3" stroke-linecap="round"/><circle cx="6.5" cy="6.5" r="4.6" fill="#cfeaff" stroke="#000" stroke-width="1.4"/><path d="M4.3 5.4a2.6 2.6 0 0 1 2-2" stroke="#fff" stroke-width="1.2" fill="none"/>`),
  back: (s = 16) => svg(s, 16, `<path d="M1.2 8L7 2.4v3.4h7.8v4.4H7v3.4z" fill="#00a000" stroke="#004000"/>`),
  forward: (s = 16) => svg(s, 16, `<path d="M14.8 8L9 2.4v3.4H1.2v4.4H9v3.4z" fill="#00a000" stroke="#004000"/>`),
  up: (s = 16) =>
    svg(s, 16, `<path d="M1.5 3.5h5l1 1.5h7v9.5h-13z" fill="#ffd966" stroke="#806000"/><path d="M8 13V8.2M5.6 10.4L8 8l2.4 2.4" stroke="#000" stroke-width="1.4" fill="none"/>`),
  refresh: (s = 16) =>
    svg(s, 16, `<path d="M13.2 6A5.5 5.5 0 1 0 13.5 10" fill="none" stroke="#006000" stroke-width="2"/><path d="M9.8 1.6l4.8.6-1.1 4.6z" fill="#006000"/>`),
  list: (s = 16) =>
    svg(s, 16, `<rect x="1.5" y="1.5" width="13" height="13" fill="#fff" stroke="#000"/><path d="M1.5 4.5h13" stroke="#000080" stroke-width="2"/><path d="M3.5 7.5h9M3.5 10h9M3.5 12.5h6" stroke="#606060"/>`),
  user: (s = 16) =>
    svg(s, 16, `<path d="M1.5 15.5c0-4 3-6 6.5-6s6.5 2 6.5 6z" fill="#000080" stroke="#000"/><circle cx="8" cy="5" r="3.2" fill="#ffd2a6" stroke="#000"/>`),
  order: (s = 16) =>
    svg(s, 16, `<path d="M2.5 1.5h8l3 3v10h-11z" fill="#fff" stroke="#000"/><path d="M10.5 1.5v3h3" fill="#c0c0c0" stroke="#000"/><path d="M4.5 7h7M4.5 9.5h7M4.5 12h4" stroke="#000080"/>`),
  truck: (s = 16) =>
    svg(s, 16, `<rect x=".5" y="3.5" width="9.5" height="8" fill="#fff" stroke="#000"/><path d="M10 6h3l2.5 3v2.5H10z" fill="#c00000" stroke="#000"/><path d="M11 6.8h1.8l1.4 2H11z" fill="#bfe3ff"/><circle cx="3.8" cy="12.3" r="1.8" fill="#000"/><circle cx="12.3" cy="12.3" r="1.8" fill="#000"/><path d="M2 6.2h6" stroke="#ff4fa8" stroke-width="1.6"/>`),
  refund: (s = 16) =>
    svg(s, 16, `<rect x=".5" y="3.5" width="15" height="9" fill="#a8e0a8" stroke="#005000"/><circle cx="8" cy="8" r="2.6" fill="#e8ffe8" stroke="#005000"/><path d="M3 5.5v5M13 5.5v5" stroke="#005000"/>`),
  print: (s = 16) =>
    svg(s, 16, `<rect x="4.5" y="1.5" width="7" height="5" fill="#fff" stroke="#000"/><rect x="1.5" y="6.5" width="13" height="6" fill="#c0c0c0" stroke="#000"/><rect x="4.5" y="10.5" width="7" height="4" fill="#fff" stroke="#000"/><rect x="12" y="8" width="1.5" height="1" fill="#00c000"/>`),
  export: (s = 16) =>
    svg(s, 16, `<path d="M2.5 1.5h7l3 3v10h-10z" fill="#fff" stroke="#000"/><path d="M6 10h8M11 7l3 3-3 3" stroke="#000080" stroke-width="1.5" fill="none"/>`),
  props: (s = 16) =>
    svg(s, 16, `<rect x="1.5" y="1.5" width="13" height="13" fill="#fff" stroke="#000"/><path d="M1.5 4.5h13" stroke="#000080" stroke-width="2"/><path d="M4 8h2M4 11h2" stroke="#000"/><path d="M7.5 8h4.5M7.5 11h4.5" stroke="#808080"/>`),
  help: (s = 16) =>
    svg(s, 16, `<circle cx="8" cy="8" r="7" fill="#ffffe1" stroke="#000080"/><path d="M5.6 6.1a2.4 2.4 0 1 1 3.3 2.2c-.6.3-.9.7-.9 1.4v.6" fill="none" stroke="#000080" stroke-width="1.7"/><rect x="7.1" y="11.4" width="1.8" height="1.8" fill="#000080"/>`),
  lock: (s = 16) =>
    svg(s, 16, `<path d="M5 7V5a3 3 0 0 1 6 0v2" fill="none" stroke="#606060" stroke-width="1.6"/><rect x="3.5" y="7" width="9" height="7.5" fill="#ffd400" stroke="#806000"/><rect x="7.3" y="9.5" width="1.4" height="3" fill="#806000"/>`),
  folder: (s = 16) => svg(s, 16, `<path d="M1.5 3.5h5l1 1.5h7v9h-13z" fill="#ffd966" stroke="#806000"/><path d="M2 6h12.5" stroke="#fff3c0"/>`),
  computer: (s = 16) =>
    svg(s, 16, `<rect x="2.5" y="1.5" width="11" height="9" fill="#c0c0c0" stroke="#000"/><rect x="4" y="3" width="8" height="6" fill="#008080"/><rect x="1.5" y="11.5" width="13" height="3" fill="#c0c0c0" stroke="#000"/><rect x="10" y="12.5" width="3" height="1" fill="#00c000"/>`),
  card: (s = 16) =>
    svg(s, 16, `<rect x=".5" y="3.5" width="15" height="10" rx="1" fill="#2050c0" stroke="#000"/><rect x=".5" y="6" width="15" height="2" fill="#000"/><rect x="2" y="10" width="5" height="1.5" fill="#fff"/><rect x="11" y="9.5" width="3" height="2.5" fill="#ffd400"/>`),
  mail: (s = 16) =>
    svg(s, 16, `<rect x="1.5" y="3.5" width="13" height="9" fill="#fff" stroke="#000"/><path d="M1.5 3.5L8 9l6.5-5.5" fill="none" stroke="#000"/>`),
  key: (s = 16) =>
    svg(s, 16, `<circle cx="5" cy="8" r="3.3" fill="#ffd400" stroke="#806000"/><circle cx="4.4" cy="8" r="1" fill="#806000"/><path d="M8 8h7M12.5 8v3M14.5 8v2" stroke="#806000" stroke-width="1.6"/>`),
  shutdown: (s = 16) =>
    svg(s, 16, `<rect x="1.5" y="1.5" width="13" height="10" fill="#c0c0c0" stroke="#000"/><rect x="3" y="3" width="10" height="7" fill="#000"/><path d="M4 14.5h8" stroke="#000" stroke-width="2"/>`),
  info: (s = 16) =>
    svg(s, 16, `<circle cx="8" cy="8" r="7" fill="#fff" stroke="#000080"/><rect x="7" y="6.5" width="2" height="5.5" fill="#0000ff"/><rect x="7" y="3.5" width="2" height="2" fill="#0000ff"/>`),
  warn: (s = 16) =>
    svg(s, 16, `<path d="M8 1.2L15.3 14.5H.7z" fill="#ffff00" stroke="#000" stroke-linejoin="round"/><rect x="7.2" y="5.3" width="1.6" height="5" fill="#000"/><rect x="7.2" y="11.3" width="1.6" height="1.6" fill="#000"/>`),
  stop: (s = 16) =>
    svg(s, 16, `<circle cx="8" cy="8" r="7.2" fill="#e00000" stroke="#600000"/><path d="M5 5l6 6M11 5l-6 6" stroke="#fff" stroke-width="2"/>`),
  bin: (s = 32) =>
    svg(s, 32, `<path d="M8 9h16l-2 20H10z" fill="#e8e8e8" stroke="#000"/><path d="M6 6.5h20v3H6z" fill="#c0c0c0" stroke="#000"/><path d="M13 4.5h6v2h-6z" fill="#808080" stroke="#000"/><path d="M12.5 12l.8 14M16 12v14M19.5 12l-.8 14" stroke="#808080"/>`),
  queue: (s = 16) =>
    svg(s, 16, `<rect x="1.5" y="1.5" width="13" height="13" fill="#fff" stroke="#000"/><path d="M1.5 4.5h13" stroke="#000080" stroke-width="2"/><path d="M8 6.5L12.5 14h-9z" fill="#ffff00" stroke="#000"/><path d="M8 9v2.5" stroke="#000"/>`),
  ledger: (s = 16) =>
    svg(s, 16, `<rect x="2.5" y="1.5" width="11" height="13" fill="#e0ffe0" stroke="#005000"/><path d="M4.5 4.5h7M4.5 7h7M4.5 9.5h7M4.5 12h4" stroke="#005000"/><path d="M2.5 1.5v13" stroke="#005000" stroke-width="2"/>`),
};

const DLG_ICON = {
  error: svg(32, 32, `<circle cx="16" cy="16" r="14.5" fill="#ff0000" stroke="#800000"/><path d="M10.5 10.5l11 11M21.5 10.5l-11 11" stroke="#fff" stroke-width="3.5"/>`),
  info: svg(32, 32, `<path d="M16 2C8.3 2 2 7.6 2 14.4c0 4 2.2 7.5 5.6 9.7L6 30l7.4-4.1c.9.1 1.7.2 2.6.2 7.7 0 14-5.6 14-12.4S23.7 2 16 2z" fill="#fff" stroke="#000"/><rect x="14" y="12" width="4" height="10" fill="#0000ff"/><rect x="14" y="6.5" width="4" height="3.5" fill="#0000ff"/>`),
  question: svg(32, 32, `<path d="M16 2C8.3 2 2 7.6 2 14.4c0 4 2.2 7.5 5.6 9.7L6 30l7.4-4.1c.9.1 1.7.2 2.6.2 7.7 0 14-5.6 14-12.4S23.7 2 16 2z" fill="#fff" stroke="#000"/><path d="M11.5 11a4.5 4.5 0 1 1 6.3 4.1c-1.1.5-1.8 1.3-1.8 2.6V19" fill="none" stroke="#0000ff" stroke-width="3"/><rect x="14.4" y="20.5" width="3.2" height="3.2" fill="#0000ff"/>`),
  warning: svg(32, 32, `<path d="M16 2.5L30.5 28.5h-29z" fill="#ffff00" stroke="#000" stroke-linejoin="round"/><rect x="14.5" y="10" width="3" height="11" fill="#000"/><rect x="14.5" y="23" width="3" height="3" fill="#000"/>`),
};

const GLYPH = {
  min: '<svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true"><path d="M1 6h6v2H1z"/></svg>',
  max: '<svg width="9" height="9" viewBox="0 0 9 9" aria-hidden="true"><path fill-rule="evenodd" d="M0 0h9v9H0zM1 2v6h7V2z"/></svg>',
  restore: '<svg width="9" height="9" viewBox="0 0 9 9" aria-hidden="true"><path fill-rule="evenodd" d="M2 0h7v6H7v3H0V3h2zm1 1v1h5v3h1V1zM1 4v4h5V4z"/></svg>',
  close: '<svg width="8" height="7" viewBox="0 0 8 7" aria-hidden="true"><path d="M0 0h2v1h1v1h2V1h1V0h2v1H7v1H6v1H5v1h1v1h1v1h1v1H6V6H5V5H3v1H2v1H0V6h1V5h1V4h1V3H2V2H1V1H0z"/></svg>',
  help: '<svg width="6" height="9" viewBox="0 0 6 9" aria-hidden="true"><path d="M1 0h4v1h1v3H5v1H4v1H2V4h1V3h1V1H2v1H0V1h1zM2 7h2v2H2z"/></svg>',
};

// ---------------------------------------------------------------------------
// Small HTML builders
// ---------------------------------------------------------------------------

function pageHead(icon, title, sub, extra = '') {
  return `<div class="page-head">${icon}<div class="page-head-text"><h1>${esc(title)}</h1><div class="sub">${sub}</div></div>${extra}</div>`;
}
const props = (rows) =>
  `<dl class="props">${rows
    .filter(Boolean)
    .map(([k, v]) => `<dt>${esc(k)}:</dt><dd>${v === '' || v == null ? '<span class="muted">(none)</span>' : v}</dd>`)
    .join('')}</dl>`;
const group = (legend, inner, cls = '') =>
  `<fieldset class="group ${cls}"><legend>${esc(legend)}</legend>${inner}</fieldset>`;
const notice = (kind, html) =>
  `<div class="notice ${kind}">${kind === 'error' ? ICON.stop(16) : kind === 'warn' ? ICON.warn(16) : ICON.info(16)}<div>${html}</div></div>`;

function statusTag(kind, value) {
  const meta = (kind === 'f' ? FULFILLMENT_STATUS : PAYMENT_STATUS)[value];
  return `<span class="status-pill" title="${esc(meta.code)} — ${esc(value)}"><span class="dot ${meta.dot}"></span>${meta.code}</span>`;
}
function statusLong(kind, value) {
  const meta = (kind === 'f' ? FULFILLMENT_STATUS : PAYMENT_STATUS)[value];
  return `<span class="status-pill"><span class="dot ${meta.dot}"></span>${meta.code}</span> — ${esc(value)}`;
}

function tabStrip(items, active) {
  return `<div class="tabs" role="tablist">${items
    .map(
      (t) =>
        `<button type="button" role="tab" id="tab-${t.key}" aria-selected="${t.key === active}" aria-controls="panel-${t.key}" data-action="tab" data-tab="${t.key}">${esc(t.label)}</button>`,
    )
    .join('')}</div>`;
}

function listView({ id, columns, rows, empty = 'There are no items to show in this view.', open, maxHeight, sort, label }) {
  let sel = state.sel[id];
  if (!rows.some((r) => r.id === sel)) sel = state.sel[id] = undefined;
  const th = columns
    .map((c) => {
      const sorted = sort && sort.key === c.key;
      const ind = sorted ? (sort.dir === 'asc' ? '▲' : '▼') : '';
      const inner =
        sort && c.key
          ? `<button type="button" class="th-btn" data-action="sort" data-key="${c.key}" title="Sort by ${esc(c.label)}">${esc(c.label)}<span class="sort-ind">${ind}</span></button>`
          : esc(c.label);
      return `<th scope="col" class="${c.num ? 'num' : ''} ${sort && c.key ? 'sortable' : ''}" ${c.width ? `style="width:${c.width}"` : ''} ${sorted ? `aria-sort="${sort.dir === 'asc' ? 'ascending' : 'descending'}"` : ''}>${inner}</th>`;
    })
    .join('');
  const body = rows.length
    ? rows
        .map(
          (r) =>
            `<tr data-row="${esc(r.id)}" tabindex="${r.id === sel ? 0 : -1}" class="${r.id === sel ? 'selected' : ''}" aria-selected="${r.id === sel}">${r.cells
              .map((cell, i) => `<td class="${columns[i].num ? 'num' : ''}${columns[i].wrap ? ' wrap' : ''}">${cell}</td>`)
              .join('')}</tr>`,
        )
        .join('')
    : `<tr class="empty"><td colspan="${columns.length}">${esc(empty)}</td></tr>`;
  return `<div class="listview" data-list="${id}" ${open ? `data-open="${open}"` : ''} ${maxHeight ? `style="max-height:${maxHeight}px"` : ''}><table aria-label="${esc(label || id)}"><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table></div>`;
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, query = ''] = raw.split('?');
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
  const q = Object.fromEntries(new URLSearchParams(query));
  switch (parts[0]) {
    case 'orders':
      return { name: 'orders', q };
    case 'customers':
      return { name: 'customers', q };
    case 'training':
      return { name: 'training', q };
    case 'customer':
      return { name: 'customer', id: parts[1], q };
    case 'order':
      return { name: parts[2] === 'track' ? 'track' : 'order', id: parts[1], q };
    case 'tracking':
      return { name: 'tracking', q };
    case 'refunds':
      return { name: 'refunds', q };
    default:
      return { name: 'lookup', q };
  }
}

const qs = (obj) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(obj)) if (v !== undefined && v !== null && v !== '') p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
};

function go(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

function setQueryParam(key, value) {
  const [path, query = ''] = location.hash.split('?');
  const p = new URLSearchParams(query);
  p.set(key, value);
  history.replaceState(null, '', `${path}?${p}`);
  render();
}

const normalizeOrderId = (s) => {
  const digits = String(s || '').toUpperCase().replace(/\s+/g, '').replace(/^#/, '').replace(/^EF-?/, '');
  return /^\d{6}$/.test(digits) ? `EF-${digits}` : null;
};

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function render() {
  closePopups();
  closeAllDialogs();
  const session = getSession();
  if (!session) {
    renderLogon();
    return;
  }
  renderDesktop(parseRoute(), session);
}

const VIEWS = {
  lookup: lookupView,
  customers: customersView,
  orders: ordersView,
  customer: customerView,
  order: orderView,
  track: orderView,
  tracking: trackingView,
  refunds: refundsView,
  training: trainingView,
};

function renderDesktop(route, session) {
  let v;
  try {
    v = VIEWS[route.name](route) || notFoundView(route);
  } catch (err) {
    console.error(err);
    v = notFoundView(route, err);
  }
  state.ctx = { route, order: v.order || null, customer: v.customer || null };
  const prefs = getPrefs();
  const title = `${APP} - [Console Root\\${v.path.join('\\')}]`;
  document.title = `${v.title} - OrderDesk`;

  app.innerHTML = `
    <div class="desktop">
      <div class="desk-icons">
        <button class="desk-icon" data-action="restore-main" title="Restore ${esc(APP)}">${ICON.flower(32)}<span>OrderDesk</span></button>
        <button class="desk-icon" data-action="recycle">${ICON.bin(32)}<span>Recycle Bin</span></button>
      </div>
      <section id="main-window" class="window ${state.maximized ? 'maximized' : ''}" aria-label="${APP}" ${state.minimized ? 'hidden' : ''}>
        <div class="titlebar">${ICON.flower(16)}<span class="title-text" id="main-title">${esc(title)}</span>
          <div class="title-buttons">
            <button type="button" data-action="minimize" aria-label="Minimize" title="Minimize">${GLYPH.min}</button>
            <button type="button" data-action="maximize" aria-label="${state.maximized ? 'Restore' : 'Maximize'}" title="${state.maximized ? 'Restore' : 'Maximize'}">${state.maximized ? GLYPH.restore : GLYPH.max}</button>
            <button type="button" class="close" data-action="close-app" aria-label="Close" title="Close">${GLYPH.close}</button>
          </div>
        </div>
        ${menubarHtml()}
        ${toolbarHtml(route, v)}
        <div class="console ${prefs.tree ? '' : 'no-tree'}">
          ${prefs.tree ? `<nav class="tree" aria-label="Console tree">${treeHtml(route, v)}</nav>` : ''}
          <main class="content" id="view" tabindex="-1">${v.html}</main>
        </div>
        ${prefs.statusBar ? statusbarHtml(v, session) : ''}
      </section>
    </div>
    ${taskbarHtml(v)}
  `;
  state.status = null;
  v.after?.();
  if (route.name === 'track' && v.order) openTracking(v.order);
}

function menubarHtml() {
  const items = [
    ['file', 'F', 'ile'],
    ['action', 'A', 'ction'],
    ['view', 'V', 'iew'],
    ['tools', 'T', 'ools'],
    ['help', 'H', 'elp'],
  ];
  return `<nav class="menubar" aria-label="Menu bar">${items
    .map(([k, u, rest]) => `<button type="button" data-menu="${k}" id="menu-${k}" aria-haspopup="true"><u>${u}</u>${rest}</button>`)
    .join('')}</nav>`;
}

function upTarget(route, v) {
  if (route.name === 'track') return `#/order/${v.order?.id}?tab=shipment`;
  if (route.name === 'order' && v.order) return `#/customer/${v.order.customerId}?tab=orders`;
  if (route.name === 'customer') return state.lastCustomerList;
  return null;
}

function tb(id, icon, label, action, disabled = false) {
  return `<button type="button" id="${id}" class="tb" data-action="${action}" title="${esc(label)}" aria-label="${esc(label)}" ${disabled ? 'disabled' : ''}>${ICON[icon](16)}</button>`;
}

function toolbarHtml(route, v) {
  const o = v.order;
  return `<div class="toolbar" role="toolbar" aria-label="Standard toolbar">
    ${tb('tb-back', 'back', 'Back', 'nav-back')}
    ${tb('tb-forward', 'forward', 'Forward', 'nav-forward')}
    ${tb('tb-up', 'up', 'Up One Level', 'nav-up', !upTarget(route, v))}
    <span class="sep"></span>
    ${tb('tb-refresh', 'refresh', 'Refresh', 'refresh')}
    ${tb('tb-props', 'props', 'Properties', 'properties', !['orders', 'lookup', 'refunds', 'customers'].includes(route.name))}
    <span class="sep"></span>
    ${tb('tb-lookup', 'find', 'Customer Lookup', 'nav-lookup')}
    ${tb('tb-directory', 'user', 'Customer Directory', 'nav-directory')}
    ${tb('tb-register', 'list', 'Order Register', 'nav-register')}
    <span class="sep"></span>
    ${tb('tb-track', 'truck', 'Track Shipment', 'track', !(o && o.tracking))}
    ${tb('tb-refund', 'refund', 'Issue Refund', 'refund', !o)}
    ${tb('tb-print', 'print', 'Print', 'print')}
    ${tb('tb-export', 'export', 'Export List (requires Reporting license)', 'export', true)}
    <span class="sep"></span>
    ${tb('tb-help', 'help', 'Help Topics', 'help')}
    <span class="spacer"></span>
    <span class="tb-user">${ICON.key(16)}<span>${esc(getSession()?.user || '')}@${esc(getSession()?.domain || DOMAIN_DEFAULT)}</span></span>
    <button type="button" id="tb-logoff" class="tb-logoff" data-action="logoff" title="Log Off (sign out)" aria-label="Log off (sign out)">${ICON.lock(16)}<span>Log Off</span></button>
  </div>`;
}

function treeHtml(route, v) {
  let active = 'lookup';
  if (route.name === 'orders') active = route.q.preset === 'exceptions' ? 'exceptions' : 'register';
  if (route.name === 'customer') active = `recent:${route.id}`;
  if (route.name === 'order' || route.name === 'track') active = v.order ? `recent:${v.order.customerId}` : 'register';
  if (route.name === 'tracking') active = 'tracking';
  if (route.name === 'refunds') active = 'refunds';
  if (route.name === 'customers') active = 'directory';
  if (route.name === 'training') active = 'training';

  const attn = ALL_ORDERS.filter((o) => ATTN_CODES.includes(FULFILLMENT_STATUS[o.status].code)).length;
  const recent = recentIds().map((id) => CUSTOMERS_BY_ID.get(id)).filter(Boolean);

  const leaf = (key, label, icon, href, extra = '') =>
    `<li role="treeitem" aria-selected="${active === key}"><a class="tree-label ${active === key ? 'active' : ''}" href="${href}" ${extra}>${icon}<span>${esc(label)}</span></a></li>`;
  const locked = (key, label) =>
    `<li role="treeitem"><button type="button" class="tree-label" data-action="locked" data-node="${esc(label)}">${ICON.lock(16)}<span>${esc(label)}</span></button></li>`;
  const branch = (key, label, icon, children) => {
    const collapsed = state.treeCollapsed.has(key);
    return `<li role="treeitem" aria-expanded="${!collapsed}"><button type="button" class="tree-toggle" data-action="tree-toggle" data-node="${key}" aria-label="${collapsed ? 'Expand' : 'Collapse'} ${esc(label)}">${collapsed ? '+' : '−'}</button><span class="tree-label folder">${icon}<span>${esc(label)}</span></span>${collapsed ? '' : `<ul role="group">${children}</ul>`}</li>`;
  };

  return `<ul class="tree-root" role="tree">
    <li role="treeitem" aria-expanded="true"><span class="tree-label folder">${ICON.computer(16)}<span>Console Root</span></span>
      <ul role="group">
        ${branch('root', `OrderDesk (${SERVER})`, ICON.flower(16), `
          ${branch('care', 'Customer Care', ICON.folder(16), `
            ${leaf('directory', `Customer Directory (${CUSTOMERS.length})`, ICON.user(16), '#/customers')}
            ${leaf('lookup', 'Customer Lookup', ICON.find(16), state.lastLookup)}
            ${branch('recent', `Recently Viewed (${recent.length})`, ICON.folder(16), recent.length ? recent.map((c) => leaf(`recent:${c.id}`, c.name, ICON.user(16), `#/customer/${c.id}`)).join('') : '<li class="tree-empty">(empty)</li>')}
          `)}
          ${branch('orders', 'Order Management', ICON.folder(16), `
            ${leaf('register', 'Order Register', ICON.list(16), '#/orders')}
            ${leaf('exceptions', `Exceptions Queue (${attn})`, ICON.queue(16), '#/orders?sts=ATTN&preset=exceptions')}
          `)}
          ${branch('fulfillment', 'Fulfillment', ICON.folder(16), leaf('tracking', 'Shipment Tracking', ICON.truck(16), '#/tracking'))}
          ${branch('payments', 'Payments', ICON.folder(16), leaf('refunds', 'Refund Ledger', ICON.ledger(16), '#/refunds'))}
          ${branch('kb', 'Knowledge Base', ICON.folder(16), leaf('training', 'Training Scenarios', ICON.help(16), '#/training'))}
          ${locked('reports', 'Reports')}
          ${locked('admin', 'Administration')}
        `)}
      </ul>
    </li>
  </ul>`;
}

function statusbarHtml(v, session) {
  return `<div class="statusbar" role="status">
    <div class="grow" id="status-text">${esc(state.status || v.status || 'Ready')}</div>
    <div class="hide-sm">${esc(v.count ?? '')}</div>
    <div class="hide-sm">${esc(session.user)} @ ${esc(session.domain)}</div>
    <div class="hide-sm">${SERVER}</div>
    <div class="hide-sm">NUM</div>
  </div>`;
}

function taskbarHtml(v) {
  return `<div class="taskbar">
    <button type="button" class="start" data-action="start" id="start-button" aria-haspopup="true">${ICON.flower(16)}<span>Start</span></button>
    <span class="tb-divider"></span>
    <button type="button" class="task ${state.minimized ? '' : 'active'}" data-action="toggle-task" title="${esc(APP)}">${ICON.flower(16)}<span>${esc(APP)} - [${esc(v.title)}]</span></button>
    <div class="tray"><span title="Connected to ${SERVER}">${ICON.computer(16)}</span><span id="clock" title="${esc(new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }))}">${esc(fmtTime(new Date()))}</span></div>
  </div>`;
}

// ---------------------------------------------------------------------------
// View: Customer Lookup
// ---------------------------------------------------------------------------

function runLookup(q, by, match) {
  if (by === 'order') {
    const id = normalizeOrderId(q);
    if (!id) return { rows: [], invalid: true };
    const o = ORDERS.get(id);
    return { rows: o ? [{ customer: CUSTOMERS_BY_ID.get(o.customerId), order: o }] : [] };
  }
  const n = fold(q.trim());
  const test = match === 'exact' ? (e) => e === n : match === 'begins' ? (e) => e.startsWith(n) : (e) => e.includes(n);
  return { rows: CUSTOMERS.filter((c) => test(fold(c.email))).map((c) => ({ customer: c })) };
}

function lookupView(route) {
  const by = route.q.by === 'email' ? 'email' : 'order';
  const match = ['exact', 'begins', 'contains'].includes(route.q.match) ? route.q.match : 'exact';
  const q = route.q.q || '';
  state.lastLookup = location.hash && location.hash.startsWith('#/lookup') ? location.hash : '#/lookup';
  state.lastCustomerList = state.lastLookup;
  const res = q ? runLookup(q, by, match) : { rows: [] };
  const matched = by === 'order' && res.rows[0]?.order;

  const cols = [
    { label: 'Cust. ID' }, { label: 'Name' }, { label: 'E-mail' }, { label: 'Phone' }, { label: 'Rgn' },
    { label: 'Acct. Sts.' }, { label: 'Orders', num: true }, { label: 'Last Order' },
  ];
  if (matched) cols.push({ label: 'Matched Order' });
  const rows = res.rows.map(({ customer: c, order }) => {
    const cells = [
      `<span class="cell-ico">${ICON.user(16)}${esc(c.id)}</span>`,
      esc(c.name),
      esc(c.email),
      esc(c.phone),
      esc(c.address.region),
      c.status === 'Active' ? 'ACT' : '<span class="text-red">SUSP</span>',
      String(c.orders.length),
      esc(c.orders[0] ? fmtDate(c.orders[0].placed) : ''),
    ];
    if (matched) cells.push(esc(order.id));
    return { id: c.id, cells };
  });

  let empty = 'Enter search criteria above, then click Search.';
  if (q) empty = res.invalid ? 'The value entered is not a valid order number.' : 'No records match the search criteria.';
  const count = q ? `${plural(rows.length, 'record')} found` : '';

  return {
    title: 'Customer Lookup',
    path: ['OrderDesk', 'Customer Care', 'Customer Lookup'],
    status: q ? count : 'Ready',
    count: q ? plural(rows.length, 'object') : '',
    html: `<div class="pane">
      ${pageHead(ICON.find(32), 'Customer Lookup', 'Locate a customer account by order number or e-mail address.')}
      <form id="lookup-form" autocomplete="off" novalidate>
        ${group('Search Criteria', `
          <div class="crit-grid">
            <label for="lookup-by">Search b<u>y</u>:</label>
            <select id="lookup-by" name="by">
              <option value="order" ${by === 'order' ? 'selected' : ''}>Order Number</option>
              <option value="email" ${by === 'email' ? 'selected' : ''}>E-mail Address</option>
            </select>
            <label for="lookup-match">Matc<u>h</u>:</label>
            <select id="lookup-match" name="match" ${by === 'order' ? 'disabled' : ''}>
              <option value="exact" ${match === 'exact' ? 'selected' : ''}>Exact</option>
              <option value="begins" ${match === 'begins' ? 'selected' : ''}>Begins with</option>
              <option value="contains" ${match === 'contains' ? 'selected' : ''}>Contains</option>
            </select>
            <label for="lookup-q" id="lookup-q-label">${by === 'order' ? 'Order No.' : 'E-mail'}:</label>
            <input id="lookup-q" name="q" type="text" value="${esc(q)}" spellcheck="false" maxlength="80">
          </div>
          <div class="button-row">
            <button type="submit" class="default" id="lookup-search">Search</button>
            <button type="button" id="lookup-clear" data-action="lookup-clear">Clear</button>
          </div>
          <div class="hint">${ICON.info(16)}<span>Order numbers use the format EF-nnnnnn. E-mail searches are exact unless <i>Match</i> is changed. To browse every customer, use <a href="#/customers">Customer Directory</a>.</span></div>
        `)}
      </form>
      ${group('Search Results', `
        ${listView({ id: 'results', columns: cols, rows, empty, open: 'open-account', label: 'Search results', maxHeight: 320 })}
        <div class="button-row">
          <span class="left-note" id="lookup-count">${esc(count)}</span>
          ${matched ? `<button type="button" id="open-matched-order" data-action="open-matched-order" data-order="${esc(matched.id)}">View Order</button>` : ''}
          <button type="button" id="open-account" data-action="open-account" data-requires="results" ${state.sel.results ? '' : 'disabled'}>Open Account</button>
        </div>
      `)}
    </div>`,
    after() {
      const form = document.getElementById('lookup-form');
      const bySel = form.querySelector('#lookup-by');
      const matchSel = form.querySelector('#lookup-match');
      const input = form.querySelector('#lookup-q');
      bySel.addEventListener('change', () => {
        matchSel.disabled = bySel.value === 'order';
        document.getElementById('lookup-q-label').textContent = bySel.value === 'order' ? 'Order No.:' : 'E-mail:';
      });
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const value = input.value.trim();
        if (!value) {
          messageBox({ icon: 'warning', title: 'Customer Lookup', message: 'Enter a search value before clicking Search.' }).then(() => input.focus());
          return;
        }
        if (bySel.value === 'order' && !normalizeOrderId(value)) {
          messageBox({
            icon: 'error',
            title: 'Customer Lookup',
            message: [`"${value}" is not a valid order number.`, 'Order numbers use the format EF-nnnnnn (for example, EF-104233).'],
          }).then(() => input.select());
          return;
        }
        state.sel.results = undefined;
        go(`#/lookup${qs({ by: bySel.value, match: bySel.value === 'email' ? matchSel.value : '', q: value })}`);
      });
      if (!q) input.focus();
    },
  };
}

// ---------------------------------------------------------------------------
// View: Order Register (all orders)
// ---------------------------------------------------------------------------

const FILTER_KEYS = ['no', 'cust', 'rcpt', 'sts', 'pmt', 'svc', 'rgn', 'from', 'to'];

function parseUsDate(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(s || '').trim());
  if (!m) return null;
  const d = new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2]));
  return d.getMonth() === Number(m[1]) - 1 ? d : null;
}

function readFilters(q) {
  const prefs = getPrefs();
  const size = [10, 25, 50, 100].includes(Number(q.size)) ? Number(q.size) : prefs.pageSize;
  return {
    no: q.no || '', cust: q.cust || '', rcpt: q.rcpt || '', sts: q.sts || '', pmt: q.pmt || '', svc: q.svc || '',
    rgn: q.rgn || '', from: q.from || '', to: q.to || '',
    sort: q.sort || 'placed', dir: q.dir === 'asc' ? 'asc' : 'desc', page: Math.max(1, Number(q.page) || 1), size,
  };
}

function orderMatches(o, f) {
  if (f.no && !o.id.toLowerCase().includes(f.no.trim().toLowerCase())) return false;
  if (f.cust && !fold(o.customerName).includes(fold(f.cust.trim()))) return false;
  if (f.rcpt && !fold(o.recipient.name).includes(fold(f.rcpt.trim()))) return false;
  const fs = FULFILLMENT_STATUS[o.status].code;
  if (f.sts === 'ATTN' && !ATTN_CODES.includes(fs)) return false;
  if (f.sts === 'OPEN' && ['DLV', 'CXL', 'RTS'].includes(fs)) return false;
  if (f.sts && !['ATTN', 'OPEN'].includes(f.sts) && fs !== f.sts) return false;
  if (f.pmt && PAYMENT_STATUS[paymentStatus(o)].code !== f.pmt) return false;
  if (f.svc && SERVICES[o.serviceKind].code !== f.svc) return false;
  if (f.rgn && o.recipient.region !== f.rgn) return false;
  const from = parseUsDate(f.from);
  const to = parseUsDate(f.to);
  if (from && o.placed < from) return false;
  if (to && o.placed >= new Date(to.getFullYear(), to.getMonth(), to.getDate() + 1)) return false;
  return true;
}

const SORTERS = {
  id: (o) => o.id,
  placed: (o) => o.placed.getTime(),
  customer: (o) => fold(o.customerName),
  recipient: (o) => fold(o.recipient.name),
  rgn: (o) => o.recipient.region,
  svc: (o) => SERVICES[o.serviceKind].code,
  fulf: (o) => FULFILLMENT_STATUS[o.status].code,
  pmt: (o) => PAYMENT_STATUS[paymentStatus(o)].code,
  total: (o) => o.totals.total,
};

function ordersView(route) {
  const f = readFilters(route.q);
  const preset = route.q.preset === 'exceptions';
  state.lastRegister = location.hash || '#/orders';
  const active = FILTER_KEYS.filter((k) => f[k]).length;
  let list = ALL_ORDERS.filter((o) => orderMatches(o, f));
  const key = SORTERS[f.sort] ? f.sort : 'placed';
  list = [...list].sort((a, b) => {
    const x = SORTERS[key](a);
    const y = SORTERS[key](b);
    const r = x < y ? -1 : x > y ? 1 : 0;
    return f.dir === 'asc' ? r : -r;
  });
  const total = list.length;
  const pages = Math.max(1, Math.ceil(total / f.size));
  const page = Math.min(f.page, pages);
  const slice = list.slice((page - 1) * f.size, page * f.size);
  const first = total ? (page - 1) * f.size + 1 : 0;
  const last = Math.min(total, page * f.size);

  const opt = (val, label, cur) => `<option value="${val}" ${val === cur ? 'selected' : ''}>${esc(label)}</option>`;
  const stsOpts = [
    opt('', '(All)', f.sts), opt('OPEN', '— Open (in progress) —', f.sts), opt('ATTN', '— Needs attention (DLY/EXC/RTS/HLD) —', f.sts),
    ...Object.entries(FULFILLMENT_STATUS).map(([name, m]) => opt(m.code, `${m.code} - ${name}`, f.sts)),
  ].join('');
  const pmtOpts = [opt('', '(All)', f.pmt), ...Object.entries(PAYMENT_STATUS).map(([name, m]) => opt(m.code, `${m.code} - ${name}`, f.pmt))].join('');
  const svcOpts = [opt('', '(All)', f.svc), ...Object.values(SERVICES).map((s) => opt(s.code, `${s.code} - ${s.carrier}`, f.svc))].join('');
  const rgnOpts = [opt('', '(All)', f.rgn), ...Object.entries(REGIONS).map(([code, name]) => opt(code, `${code} - ${name}`, f.rgn))].join('');

  const cols = [
    { key: 'id', label: 'Order No.' }, { key: 'placed', label: 'Placed' }, { key: 'customer', label: 'Customer' },
    { key: 'recipient', label: 'Recipient' }, { key: 'rgn', label: 'Rgn' }, { key: 'svc', label: 'Svc' },
    { key: 'fulf', label: 'Fulf.' }, { key: 'pmt', label: 'Pmt.' }, { key: 'total', label: 'Total', num: true },
  ];
  const rows = slice.map((o) => ({
    id: o.id,
    cells: [
      `<span class="cell-ico">${ICON.order(16)}${esc(o.id)}</span>`,
      esc(fmtDT(o.placed)),
      esc(o.customerName),
      esc(o.recipient.name),
      esc(o.recipient.region),
      SERVICES[o.serviceKind].code,
      statusTag('f', o.status),
      statusTag('p', paymentStatus(o)),
      esc(money(o.totals.total)),
    ],
  }));
  const title = preset ? 'Exceptions Queue' : 'Order Register';

  return {
    title,
    path: ['OrderDesk', 'Order Management', title],
    status: total ? `Displaying records ${first}–${last} of ${total}` : 'No records match the current filter',
    count: plural(total, 'object'),
    html: `<div class="pane">
      ${pageHead(preset ? ICON.queue(32) : ICON.list(32), title, preset ? 'Orders that are delayed, have a carrier exception, were returned to sender, or are on hold.' : 'All orders on file. Enter filter criteria, then click <b>Apply Filter</b>. Click a column heading to sort.')}
      <form id="filter-form" autocomplete="off" novalidate>
        ${group('Filter Criteria', `
          <div class="filter-grid">
            <label for="f-no">Order No.:</label><input id="f-no" name="no" type="text" value="${esc(f.no)}" spellcheck="false">
            <label for="f-cust">Customer:</label><input id="f-cust" name="cust" type="text" value="${esc(f.cust)}" spellcheck="false">
            <label for="f-rcpt">Recipient:</label><input id="f-rcpt" name="rcpt" type="text" value="${esc(f.rcpt)}" spellcheck="false">
            <label for="f-sts">Fulf. Sts.:</label><select id="f-sts" name="sts">${stsOpts}</select>
            <label for="f-pmt">Pmt. Sts.:</label><select id="f-pmt" name="pmt">${pmtOpts}</select>
            <label for="f-svc">Service:</label><select id="f-svc" name="svc">${svcOpts}</select>
            <label for="f-rgn">Region:</label><select id="f-rgn" name="rgn">${rgnOpts}</select>
            <label for="f-from">Placed From:</label><input id="f-from" name="from" type="text" value="${esc(f.from)}" placeholder="MM/DD/YYYY" maxlength="10">
            <label for="f-to">Placed To:</label><input id="f-to" name="to" type="text" value="${esc(f.to)}" placeholder="MM/DD/YYYY" maxlength="10">
          </div>
          <div class="button-row">
            <button type="submit" class="default" id="f-apply">Apply Filter</button>
            <button type="button" id="f-reset" data-action="filter-reset">Reset</button>
            <span class="left-note filter-note">${active ? `Filter active: ${plural(active, 'criterion').replace('criterions', 'criteria')}` : 'Filter: (none)'}</span>
          </div>
        `)}
      </form>
      <div class="register-bar">
        <div class="pager" role="navigation" aria-label="Pagination">
          <button type="button" id="pg-first" data-action="page" data-page="1" ${page <= 1 ? 'disabled' : ''} aria-label="First page" title="First page">|&lt;</button>
          <button type="button" id="pg-prev" data-action="page" data-page="${page - 1}" ${page <= 1 ? 'disabled' : ''} aria-label="Previous page" title="Previous page">&lt;</button>
          <label for="pg-page">Page</label><input id="pg-page" type="text" value="${page}" size="3" inputmode="numeric"><span>of ${pages}</span>
          <button type="button" id="pg-next" data-action="page" data-page="${page + 1}" ${page >= pages ? 'disabled' : ''} aria-label="Next page" title="Next page">&gt;</button>
          <button type="button" id="pg-last" data-action="page" data-page="${pages}" ${page >= pages ? 'disabled' : ''} aria-label="Last page" title="Last page">&gt;|</button>
          <span class="sep"></span>
          <label for="pg-size">Rows/page:</label>
          <select id="pg-size">${[10, 25, 50, 100].map((n) => `<option ${n === f.size ? 'selected' : ''}>${n}</option>`).join('')}</select>
        </div>
        <div class="pager-info" id="register-count">${total ? `Records ${first}–${last} of ${total}` : '0 records'}</div>
      </div>
      ${listView({ id: 'register', columns: cols, rows, empty: 'No orders match the current filter criteria.', open: 'open-order-row', sort: { key, dir: f.dir }, label: 'Orders' })}
      <div class="button-row">
        <span class="left-note">Double-click an order to open its properties.</span>
        <button type="button" id="register-open-customer" data-action="open-customer-row" data-requires="register" ${state.sel.register ? '' : 'disabled'}>Open Customer</button>
        <button type="button" id="register-open-order" data-action="open-order-row" data-requires="register" ${state.sel.register ? '' : 'disabled'}>Open Order</button>
      </div>
    </div>`,
    after() {
      const form = document.getElementById('filter-form');
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const data = Object.fromEntries(new FormData(form));
        for (const k of ['from', 'to']) {
          if (data[k] && !parseUsDate(data[k])) {
            messageBox({ icon: 'error', title: title, message: [`${k === 'from' ? 'Placed From' : 'Placed To'}: "${data[k]}" is not a valid date.`, 'Use the format MM/DD/YYYY.'] }).then(() => form.querySelector(`#f-${k}`).select());
            return;
          }
        }
        state.sel.register = undefined;
        go(`#/orders${qs({ ...data, sort: f.sort === 'placed' ? '' : f.sort, dir: f.dir === 'desc' ? '' : f.dir, size: f.size === getPrefs().pageSize ? '' : f.size, preset: preset && data.sts === 'ATTN' ? 'exceptions' : '' })}`);
      });
      const pageInput = document.getElementById('pg-page');
      pageInput.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const n = Number(pageInput.value);
        if (!Number.isInteger(n) || n < 1 || n > pages) {
          messageBox({ icon: 'error', title, message: `Page number must be between 1 and ${pages}.` }).then(() => pageInput.select());
          return;
        }
        setRegisterParam({ page: n });
      });
      document.getElementById('pg-size').addEventListener('change', (e) => setRegisterParam({ size: e.target.value, page: 1 }));
    },
  };
}

function setListParam(base, changes) {
  const [, query = ''] = location.hash.split('?');
  const p = new URLSearchParams(query);
  for (const [k, v] of Object.entries(changes)) {
    if (v === '' || v == null) p.delete(k);
    else p.set(k, v);
  }
  go(`${base}${p.toString() ? `?${p}` : ''}`);
}
const setRegisterParam = (changes) => setListParam('#/orders', changes);

// ---------------------------------------------------------------------------
// View: Customer Directory (every customer; names and order numbers are links)
// ---------------------------------------------------------------------------

const openOrderCount = (c) => c.orders.filter((o) => !CLOSED_STATUSES.includes(o.status)).length;
const lifetimeNet = (c) => c.orders.reduce((s, o) => s + totalsFor(o).net, 0);

const CUSTOMER_SORTERS = {
  id: (c) => c.id,
  name: (c) => fold(c.name),
  email: (c) => c.email,
  rgn: (c) => c.address.region,
  tier: (c) => c.tier,
  acct: (c) => c.status,
  orders: (c) => c.orders.length,
  open: openOrderCount,
  last: (c) => (c.orders[0] ? c.orders[0].placed.getTime() : 0),
  ltv: lifetimeNet,
};

function customersView(route) {
  const q = route.q;
  const f = { name: q.name || '', tier: q.tier || '', flag: q.flag || '', acct: q.acct || '' };
  const key = CUSTOMER_SORTERS[q.sort] ? q.sort : 'name';
  const dir = q.dir === 'desc' ? 'desc' : 'asc';
  state.lastCustomerList = location.hash && location.hash.startsWith('#/customers') ? location.hash : '#/customers';
  const active = Object.values(f).filter(Boolean).length;
  const n = fold(f.name.trim());
  let list = CUSTOMERS.filter(
    (c) =>
      (!n || fold(c.name).includes(n) || fold(c.email).includes(n)) &&
      (!f.tier || c.tier === f.tier) &&
      (!f.flag || (f.flag === 'NONE' ? c.flags.length === 0 : c.flags.includes(f.flag))) &&
      (!f.acct || (f.acct === 'SUSP' ? c.status !== 'Active' : c.status === 'Active')),
  );
  list = [...list].sort((a, b) => {
    const x = CUSTOMER_SORTERS[key](a);
    const y = CUSTOMER_SORTERS[key](b);
    const r = x < y ? -1 : x > y ? 1 : 0;
    return dir === 'asc' ? r : -r;
  });

  const opt = (val, label, cur) => `<option value="${val}" ${val === cur ? 'selected' : ''}>${esc(label)}</option>`;
  const tierOpts = [opt('', '(All)', f.tier), ...Object.entries(TIERS).map(([k, v]) => opt(k, `${k} - ${v}`, f.tier))].join('');
  const flagOpts = [opt('', '(All)', f.flag), ...Object.keys(FLAGS).map((k) => opt(k, `${k} - ${FLAGS[k]}`, f.flag)), opt('NONE', '(No flags)', f.flag)].join('');
  const acctOpts = [opt('', '(All)', f.acct), opt('ACT', 'ACT - Active', f.acct), opt('SUSP', 'SUSP - Suspended', f.acct)].join('');

  const cols = [
    { key: 'id', label: 'Cust. ID' }, { key: 'name', label: 'Name' }, { key: 'email', label: 'E-mail' }, { key: 'rgn', label: 'Rgn' },
    { key: 'tier', label: 'Tier' }, { label: 'Flags' }, { key: 'acct', label: 'Acct.' }, { key: 'orders', label: 'Orders', num: true },
    { key: 'open', label: 'Open', num: true }, { key: 'last', label: 'Last Order' }, { key: 'ltv', label: 'Lifetime (net)', num: true },
  ];
  const rows = list.map((c) => {
    const last = c.orders[0];
    return {
      id: c.id,
      cells: [
        `<span class="cell-ico">${ICON.user(16)}<a href="#/customer/${esc(c.id)}">${esc(c.id)}</a></span>`,
        `<a href="#/customer/${esc(c.id)}">${esc(c.name)}</a>`,
        esc(c.email),
        esc(c.address.region),
        esc(c.tier),
        c.flags.map((fl) => `<span class="flag flag-${fl.toLowerCase()}" title="${esc(FLAGS[fl])}">${fl}</span>`).join(' '),
        c.status === 'Active' ? 'ACT' : '<span class="text-red">SUSP</span>',
        String(c.orders.length),
        String(openOrderCount(c)),
        last ? `<a href="#/order/${esc(last.id)}" class="mono">${esc(last.id)}</a> <span class="muted">${esc(fmtDate(last.placed))}</span>` : '',
        esc(money(lifetimeNet(c))),
      ],
    };
  });

  return {
    title: 'Customer Directory',
    path: ['OrderDesk', 'Customer Care', 'Customer Directory'],
    status: `${plural(rows.length, 'customer')} listed`,
    count: plural(rows.length, 'object'),
    html: `<div class="pane">
      ${pageHead(ICON.user(32), 'Customer Directory', 'Every customer account on file. Click a name or order number to open it, or filter the list and click <b>Apply Filter</b>.')}
      <form id="dir-form" autocomplete="off" novalidate>
        ${group('Filter Criteria', `
          <div class="filter-grid">
            <label for="d-name">Name/E-mail:</label><input id="d-name" name="name" type="text" value="${esc(f.name)}" spellcheck="false" placeholder="contains...">
            <label for="d-tier">Tier:</label><select id="d-tier" name="tier">${tierOpts}</select>
            <label for="d-flag">Flag:</label><select id="d-flag" name="flag">${flagOpts}</select>
            <label for="d-acct">Acct. Sts.:</label><select id="d-acct" name="acct">${acctOpts}</select>
          </div>
          <div class="button-row">
            <button type="submit" class="default" id="d-apply">Apply Filter</button>
            <button type="button" id="d-reset" data-action="filter-reset">Reset</button>
            <span class="left-note filter-note">${active ? `Filter active: ${plural(active, 'criterion').replace('criterions', 'criteria')}` : 'Filter: (none)'}</span>
          </div>
        `)}
      </form>
      ${listView({ id: 'directory', columns: cols, rows, empty: 'No customers match the current filter criteria.', open: 'open-directory-row', sort: { key, dir }, label: 'Customers' })}
      <div class="button-row">
        <span class="left-note" id="directory-count">${esc(plural(rows.length, 'customer'))}</span>
        <button type="button" id="directory-open" data-action="open-directory-row" data-requires="directory" ${state.sel.directory ? '' : 'disabled'}>Open Account</button>
      </div>
    </div>`,
    after() {
      const form = document.getElementById('dir-form');
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const data = Object.fromEntries(new FormData(form));
        state.sel.directory = undefined;
        go(`#/customers${qs({ ...data, sort: key === 'name' ? '' : key, dir: dir === 'asc' ? '' : dir })}`);
      });
    },
  };
}

// ---------------------------------------------------------------------------
// View: Training Scenarios (one sample order per situation)
// ---------------------------------------------------------------------------

function trainingView() {
  const groups = [...new Set(SCENARIOS.map((s) => s.group))];
  const cols = [{ label: 'Scenario' }, { label: 'Order No.' }, { label: 'Customer' }, { label: 'Fulf.' }, { label: 'Pmt.' }, { label: 'What to expect', wrap: true }];
  const tables = groups
    .map((g, i) => {
      const rows = SCENARIOS.filter((s) => s.group === g).map((s) => {
        const o = ORDERS.get(s.orderId);
        const c = CUSTOMERS_BY_ID.get(s.customerId);
        return {
          id: o.id,
          cells: [
            esc(s.label),
            `<span class="cell-ico">${ICON.order(16)}<a href="#/order/${esc(o.id)}" class="mono">${esc(o.id)}</a></span>`,
            `<a href="#/customer/${esc(c.id)}">${esc(c.name)}</a>`,
            statusTag('f', o.status),
            statusTag('p', paymentStatus(o)),
            esc(s.expect),
          ],
        };
      });
      return group(g, listView({ id: `scenarios-${i}`, columns: cols, rows, open: 'open-scenario-row', label: g }));
    })
    .join('');
  return {
    title: 'Training Scenarios',
    path: ['OrderDesk', 'Knowledge Base', 'Training Scenarios'],
    status: `${plural(SCENARIOS.length, 'scenario')}`,
    count: plural(SCENARIOS.length, 'object'),
    html: `<div class="pane">
      ${pageHead(ICON.help(32), 'Training Scenarios', 'Sample orders for new Customer Care staff, one for each situation you will meet. Click an order number or customer to open it.')}
      ${notice('info', 'This is a training environment. Dates are relative to today, so estimates and delivery dates move with the calendar. Order numbers, customers and amounts never change.')}
      ${tables}
      ${group('Knowledge Base Articles', `<dl class="help-list kb-list">
        <dt>KB-0042: Why can’t we just ship it by Eagle?</dt><dd>The Great Eagles are not a contracted carrier. They do not accept consignments and will not discuss it. Please stop asking them.</dd>
        <dt>KB-0007: A customer says he is an Ent</dt><dd>Be patient and do not be hasty. Do not speculate about where the Entwives went. We do not know either.</dd>
        <dt>KB-0011: A wizard says his delivery is late</dt><dd>A wizard is never late, nor is he early. Do not offer late-delivery credits (R02) to wizards.</dd>
        <dt>KB-0013: Orders for Mordor</dt><dd>One does not simply deliver into Mordor. These orders are held as outside the service area, and payment is never captured.</dd>
      </dl>`)}
    </div>`,
  };
}

// ---------------------------------------------------------------------------
// View: Customer account
// ---------------------------------------------------------------------------

function customerView(route) {
  const c = CUSTOMERS_BY_ID.get(String(route.id || '').toUpperCase());
  if (!c) return null;
  pushRecent(c.id);
  const tabs = [
    { key: 'general', label: 'General' },
    { key: 'orders', label: `Orders (${c.orders.length})` },
    { key: 'payment', label: 'Payment Methods' },
    { key: 'addresses', label: 'Addresses' },
    { key: 'notes', label: 'Notes' },
  ];
  const tab = tabs.some((t) => t.key === route.q.tab) ? route.q.tab : 'general';
  const lifetime = c.orders.reduce((s, o) => s + totalsFor(o).net, 0);
  const open = c.orders.filter((o) => !CLOSED_STATUSES.includes(o.status)).length;
  const last = c.orders[0];

  const banners = [];
  if (c.flags.includes('FRAUD')) banners.push(notice('error', `<b>Account suspended.</b> This account is under fraud review. Refunds, credits and profile changes are disabled.`));
  if (c.flags.includes('WATCH')) banners.push(notice('warn', `<b>Refund watchlist.</b> A supervisor authorization code is required for any refund on this account.`));
  if (c.cards.some((cd) => cardExpired(cd))) banners.push(notice('warn', 'The card on file has <b>expired</b>. Ask the customer for updated payment details.'));
  if (c.flags.includes('VIP')) banners.push(notice('info', 'VIP customer. Route escalations to a supervisor.'));

  let panel = '';
  if (tab === 'general') {
    panel = `<div class="grid-2">
      ${group('Identification', props([
        ['Customer ID', `<span class="mono">${esc(c.id)}</span>`],
        ['Name', esc(c.name)],
        ['Account status', c.status === 'Active' ? 'ACT — Active' : '<span class="text-red"><b>SUSP — Suspended</b></span>'],
        ['Loyalty tier', `${esc(c.tier)} — ${esc(TIERS[c.tier])}`],
        ['Customer since', esc(fmtDate(c.since))],
        ['Flags', c.flags.length ? c.flags.map((fl) => `<span class="flag flag-${fl.toLowerCase()}" title="${esc(FLAGS[fl])}">${fl}</span>`).join(' ') : ''],
      ]))}
      ${group('Contact', props([
        ['E-mail', `<span class="selectable">${esc(c.email)}</span>`],
        ['Phone', esc(c.phone)],
        ['Preferred contact', 'E-mail'],
        ['Marketing opt-in', c.marketingOptIn ? 'Yes' : 'No'],
        ['Billing address', addrHtml(c.address)],
      ]))}
    </div>
    ${group('Account Summary', props([
      ['Orders on file', String(c.orders.length)],
      ['Open orders', String(open)],
      ['Lifetime value (net)', esc(money(lifetime))],
      ['Last order', last ? `<a href="#/order/${esc(last.id)}">${esc(last.id)}</a> on ${esc(fmtDate(last.placed))}` : ''],
      ['Default card', esc(cardLabel(c.cards[0]))],
    ]))}`;
  } else if (tab === 'orders') {
    const rows = c.orders.map((o) => ({
      id: o.id,
      cells: [
        `<span class="cell-ico">${ICON.order(16)}${esc(o.id)}</span>`,
        esc(fmtDT(o.placed)),
        esc(o.recipient.name),
        esc(o.occasion),
        esc(o.items[0].name + (o.items.length > 1 ? ` (+${o.items.length - 1})` : '')),
        esc(money(o.totals.total)),
        statusTag('f', o.status),
        statusTag('p', paymentStatus(o)),
      ],
    }));
    panel = `${listView({
      id: 'cust-orders',
      columns: [{ label: 'Order No.' }, { label: 'Placed' }, { label: 'Recipient' }, { label: 'Occasion' }, { label: 'Items' }, { label: 'Total', num: true }, { label: 'Fulf.' }, { label: 'Pmt.' }],
      rows,
      open: 'open-order',
      label: 'Recent orders',
      empty: 'This customer has no orders.',
    })}
    <div class="button-row"><span class="left-note">Showing orders from the last 12 months.</span>
      <button type="button" id="open-order-btn" data-action="open-order" data-requires="cust-orders" ${state.sel['cust-orders'] ? '' : 'disabled'}>Open Order</button>
    </div>`;
  } else if (tab === 'payment') {
    const rows = c.cards.map((cd, i) => ({
      id: `card-${i}`,
      cells: [
        `<span class="cell-ico">${ICON.card(16)}${esc(cd.brand)}</span>`,
        `<span class="mono">**** **** **** ${esc(cd.last4)}</span>`,
        esc(cd.exp),
        cardExpired(cd) ? '<span class="text-red">EXPIRED</span>' : cardExpiringSoon(cd) ? 'Expiring' : 'Valid',
        i === 0 ? 'Yes' : 'No',
        esc(c.address.postcode),
      ],
    }));
    panel = `${listView({ id: 'cust-cards', columns: [{ label: 'Type' }, { label: 'Number' }, { label: 'Expires' }, { label: 'Status' }, { label: 'Default' }, { label: 'Billing Postcode' }], rows, label: 'Payment methods' })}
      <div class="button-row"><span class="left-note">Card numbers are tokenized. Full numbers are never displayed.</span>
        <button type="button" disabled title="Requires PCI role">Add...</button><button type="button" disabled title="Requires PCI role">Edit...</button><button type="button" disabled title="Requires PCI role">Remove</button>
      </div>`;
  } else if (tab === 'addresses') {
    const counts = {};
    for (const o of c.orders) counts[o.recipient.name] = (counts[o.recipient.name] || 0) + 1;
    const rows = Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .map(([name, n]) => {
        const r = c.orders.find((o) => o.recipient.name === name).recipient;
        return { id: `r-${name}`, cells: [esc(name), esc(r.street), esc(r.town), esc(r.region), esc(r.postcode), String(n)] };
      });
    panel = `${group('Billing Address', `<div class="addr">${addrHtml(c.address)}</div>`)}
      ${group('Frequent Recipients', listView({ id: 'cust-recipients', columns: [{ label: 'Name' }, { label: 'Street' }, { label: 'Town' }, { label: 'Rgn' }, { label: 'Postcode' }, { label: 'Orders', num: true }], rows, label: 'Frequent recipients' }))}`;
  } else {
    panel = `${group('Account Notes', `<textarea id="cust-notes" readonly rows="6" style="width:100%">${esc(c.notes || '(No notes on file.)')}</textarea>
      <div class="hint">${ICON.info(16)}<span>Notes are read-only in this console. Use the CRM module to add notes.</span></div>`)}`;
  }

  return {
    title: c.name,
    customer: c,
    path: ['OrderDesk', 'Customer Care', 'Customers', `${c.id} ${c.name}`],
    status: `Customer ${c.id} loaded`,
    count: plural(c.orders.length, 'order'),
    html: `<div class="pane">
      ${pageHead(ICON.user(32), c.name, `Customer ${esc(c.id)} · ${esc(TIERS[c.tier])} · ${c.status === 'Active' ? 'Active' : '<span class="text-red">Suspended</span>'}`)}
      ${banners.join('')}
      ${tabStrip(tabs, tab)}
      <div class="tabpanel" role="tabpanel" id="panel-${tab}" aria-labelledby="tab-${tab}">${panel}</div>
      <div class="button-row end">
        <button type="button" class="default" data-action="nav-up" id="cust-ok">OK</button>
        <button type="button" data-action="nav-up" id="cust-cancel">Cancel</button>
        <button type="button" disabled>Apply</button>
      </div>
    </div>`,
  };
}

// ---------------------------------------------------------------------------
// View: Order properties
// ---------------------------------------------------------------------------

function transactionsFor(o) {
  const tx = [
    { at: new Date(o.placed.getTime() + 60000), type: 'Authorization', ref: o.payment.auth, amount: o.totals.total, status: 'Approved', user: 'system' },
  ];
  if (o.payment.captured) tx.push({ at: new Date(o.placed.getTime() + 61000), type: 'Capture', ref: o.payment.txn, amount: o.totals.total, status: 'Settled', user: 'system' });
  for (const r of refundsFor(o)) tx.push({ at: r.at, type: 'Refund', ref: r.id, amount: -r.amount, status: r.session ? 'Pending settlement' : 'Settled', user: r.by });
  if (o.chargeback) tx.push({ at: o.chargeback.at, type: 'Chargeback', ref: o.chargeback.case, amount: -o.chargeback.amount, status: 'Open dispute', user: 'network' });
  return tx.sort((a, b) => a.at - b.at);
}

function historyFor(o) {
  const items = [...o.history];
  for (const r of refundsFor(o)) {
    items.push({ at: r.at, text: `Refund ${r.id} issued — ${money(r.amount)} to ${cardLabel(o.card)} (${r.reason} ${REFUND_REASONS[r.reason] || ''})`, user: r.by });
  }
  return items.sort((a, b) => a.at - b.at);
}

function orderView(route) {
  const id = normalizeOrderId(route.id);
  const o = id && ORDERS.get(id);
  if (!o) return null;
  const c = CUSTOMERS_BY_ID.get(o.customerId);
  pushRecent(c.id);
  const t = totalsFor(o);
  const pay = paymentStatus(o);
  const tabs = [
    { key: 'general', label: 'General' },
    { key: 'items', label: 'Line Items' },
    { key: 'delivery', label: 'Delivery' },
    { key: 'billing', label: 'Billing' },
    { key: 'shipment', label: 'Shipment' },
    { key: 'history', label: 'History' },
  ];
  const tab = tabs.some((x) => x.key === route.q.tab) ? route.q.tab : 'general';
  const svc = SERVICES[o.serviceKind];
  const lastScan = o.trackingEvents[o.trackingEvents.length - 1];
  const trackBtn = (id) =>
    `<button type="button" id="${id}" data-action="track" ${o.tracking ? '' : 'disabled title="Tracking is assigned when the order ships."'}>Track Shipment...</button>`;

  let panel = '';
  if (tab === 'general') {
    panel = `<div class="grid-2">
      ${group('Order', props([
        ['Order No.', `<span class="mono selectable">${esc(o.id)}</span>`],
        ['Customer', `<a href="#/customer/${esc(c.id)}">${esc(c.name)}</a> (${esc(c.id)})`],
        ['Placed', esc(fmtDT(o.placed))],
        ['Channel', esc(o.channel === 'Web' ? 'WEB — Website' : o.channel === 'Phone' ? 'PHN — Phone' : 'APP — Mobile App')],
        o.takenBy ? ['Taken by', esc(o.takenBy)] : null,
        ['Occasion', esc(o.occasion)],
      ]))}
      ${group('Status', props([
        ['Fulfillment', statusLong('f', o.status)],
        ['Payment', statusLong('p', pay)],
        ['Service', `${svc.code} — ${esc(o.service)}`],
        ['Tracking No.', o.tracking ? `<span class="mono selectable" id="general-tracking">${esc(o.tracking)}</span>` : '<span class="muted">Not yet assigned</span>'],
        estValue(o) ? [estLabel(o), `<span id="general-est">${esc(estValue(o))}</span>`] : null,
        o.originalEst ? ['Original estimate', esc(fmtDay(o.originalEst))] : null,
      ]))}
    </div>
    ${problemNotice(o)}
    ${o.chargeback ? notice('error', `<b>Chargeback:</b> ${esc(money(o.chargeback.amount))} disputed on ${esc(fmtDate(o.chargeback.at))} — reason ${esc(o.chargeback.code)} (${esc(o.chargeback.reason)}). Case ${esc(o.chargeback.case)}.`) : ''}
    ${group('Totals', props([
      ['Order total', esc(money(t.total))],
      ['Refunded', t.refunded ? `<span class="text-red">${esc(money(-t.refunded))}</span>` : esc(money(0))],
      o.chargeback ? ['Chargeback', `<span class="text-red">${esc(money(-t.chargeback))}</span>`] : null,
      ['Net', `<b>${esc(money(t.net))}</b>`],
    ]))}`;
  } else if (tab === 'items') {
    const rows = o.items.map((it, i) => ({
      id: `li-${i}`,
      cells: [String(i + 1), `<span class="mono">${esc(it.sku)}</span>`, esc(it.name), String(it.qty), esc(money(it.price)), esc(money(it.price * it.qty))],
    }));
    panel = `${listView({ id: 'line-items', columns: [{ label: 'Ln' }, { label: 'SKU' }, { label: 'Description' }, { label: 'Qty', num: true }, { label: 'Unit Price', num: true }, { label: 'Ext. Amount', num: true }], rows, label: 'Line items' })}
      <table class="totals" aria-label="Order totals">
        <tr><td>Merchandise subtotal</td><td>${esc(money(t.subtotal))}</td></tr>
        <tr><td>Delivery (${esc(svc.code)})</td><td>${esc(money(t.delivery))}</td></tr>
        <tr><td>Tax (${esc((o.taxRate * 100).toFixed(o.taxRate * 100 % 1 ? 3 : 0).replace(/0+$/, '').replace(/\.$/, ''))}%, ${esc(o.recipient.region)})</td><td>${esc(money(t.tax))}</td></tr>
        <tr class="total"><td>Order total</td><td>${esc(money(t.total))}</td></tr>
        ${t.refunded ? `<tr><td>Refunded</td><td class="text-red">${esc(money(-t.refunded))}</td></tr>` : ''}
        ${o.chargeback ? `<tr><td>Chargeback</td><td class="text-red">${esc(money(-t.chargeback))}</td></tr>` : ''}
        <tr class="net"><td>Net captured</td><td>${esc(money(t.net))}</td></tr>
      </table>`;
  } else if (tab === 'delivery') {
    panel = `<div class="grid-2">
      ${group('Recipient', props([
        ['Name', esc(o.recipient.name)],
        o.recipient.company ? ['Company', esc(o.recipient.company)] : null,
        ['Address', addrHtml({ ...o.recipient, company: '' })],
        ['Phone', esc(o.recipient.phone)],
        ['Region', `${esc(o.recipient.region)} — ${esc(REGIONS[o.recipient.region])}`],
      ]))}
      ${group('Delivery Options', props([
        ['Service', `${svc.code} — ${esc(o.service)}`],
        ['Requested date', esc(fmtDay(o.requested || o.originalEst || o.estDelivery || o.placed))],
        ['Instructions', esc(o.instructions)],
        ['Occasion', esc(o.occasion)],
      ]))}
    </div>
    ${group('Card Message', `<div class="card-message" id="card-message">${esc(o.message)}</div>`)}`;
  } else if (tab === 'billing') {
    const expired = cardExpired(o.card);
    const txRows = transactionsFor(o).map((x, i) => ({
      id: `tx-${i}`,
      cells: [esc(fmtDT(x.at)), esc(x.type), `<span class="mono">${esc(x.ref)}</span>`, x.amount < 0 ? `<span class="text-red">${esc(money(x.amount))}</span>` : esc(money(x.amount)), esc(x.status), esc(x.user)],
    }));
    panel = `<div class="grid-2">
      ${group('Payment Method (Card on File)', props([
        ['Card', `<span class="cell-ico">${ICON.card(16)}${esc(o.card.brand)} **** ${esc(o.card.last4)}</span>`],
        ['Expires', `${esc(o.card.exp)}${expired ? ' <span class="text-red">(EXPIRED)</span>' : ''}`],
        ['Cardholder', esc(o.card.holder)],
        ['Billing address', addrHtml(o.billing)],
      ]))}
      ${group('Authorization', props([
        ['Auth code', `<span class="mono">${esc(o.payment.auth)}</span>`],
        ['Transaction ID', `<span class="mono selectable">${esc(o.payment.txn)}</span>`],
        ['AVS result', esc(o.payment.avs)],
        ['CVV result', esc(o.payment.cvv)],
        ['Payment status', statusLong('p', pay)],
      ]))}
    </div>
    ${group('Transactions', `${listView({ id: 'transactions', columns: [{ label: 'Date/Time' }, { label: 'Type' }, { label: 'Reference' }, { label: 'Amount', num: true }, { label: 'Status' }, { label: 'User' }], rows: txRows, label: 'Payment transactions' })}
      <div class="button-row"><span class="left-note">Available to refund: <b id="refundable-amount">${esc(money(t.refundable))}</b></span>
        <button type="button" id="refund-btn" data-action="refund">Issue Refund...</button>
      </div>`)}`;
  } else if (tab === 'shipment') {
    panel = o.tracking
      ? `${problemNotice(o)}<div class="grid-2">
        ${group('Carrier', props([
          ['Carrier', esc(o.carrier)],
          ['Service', esc(o.service)],
          ['Tracking No.', `<span class="mono selectable" id="shipment-tracking">${esc(o.tracking)}</span>`],
          ['Package', `Chilled box, 1 of 1 · ${esc(o.weight)}`],
          ['Ship from', 'Hobbiton Studio, Bagshot Row, SH'],
        ]))}
        ${group('Progress', props([
          ['Status', statusLong('f', o.status)],
          ['Last scan', lastScan ? `${esc(fmtDT(lastScan.at))} — ${esc(lastScan.loc)}` : ''],
          ['Activity', lastScan ? esc(lastScan.text) : ''],
          [estLabel(o), esc(estValue(o))],
        ]))}
      </div>
      <div class="button-row">${trackBtn('track-btn')}</div>`
      : `${notice('info', o.status === 'Cancelled' ? 'This order was cancelled before shipping. No shipment exists.' : o.status === 'On Hold' ? `Fulfillment is suspended. No shipment has been created. ${esc(o.hold || '')}` : o.status === 'Scheduled' ? `This is a future-dated order. It is scheduled for delivery on <b>${esc(fmtDay(o.requested))}</b>. Design starts the day before; a tracking number is assigned at dispatch.` : `This order has not shipped yet. It is scheduled for delivery on <b>${esc(fmtDay(o.estDelivery))}</b>. A tracking number is assigned at dispatch.`)}
      <div class="button-row">${trackBtn('track-btn')}</div>`;
  } else {
    const rows = historyFor(o).map((h, i) => ({ id: `h-${i}`, cells: [esc(fmtDT(h.at)), esc(h.text), esc(h.user)] }));
    panel = listView({ id: 'history', columns: [{ label: 'Date/Time' }, { label: 'Event', wrap: true }, { label: 'User' }], rows, label: 'Order history' });
  }

  return {
    title: `Order ${o.id}`,
    order: o,
    customer: c,
    path: ['OrderDesk', 'Order Management', 'Orders', o.id],
    status: `Order ${o.id} loaded`,
    count: plural(o.items.length, 'line item'),
    html: `<div class="pane">
      ${pageHead(ICON.order(32), `Order ${o.id} Properties`, `Customer: <a href="#/customer/${esc(c.id)}">${esc(c.name)}</a> · Placed ${esc(fmtDT(o.placed))} · ${statusTag('f', o.status)} ${statusTag('p', pay)}`)}
      ${tabStrip(tabs, tab)}
      <div class="tabpanel" role="tabpanel" id="panel-${tab}" aria-labelledby="tab-${tab}">${panel}</div>
      <div class="button-row end">
        <button type="button" class="default" data-action="nav-up" id="order-ok">OK</button>
        <button type="button" data-action="nav-up" id="order-cancel">Cancel</button>
        <button type="button" disabled>Apply</button>
        <button type="button" data-action="help">Help</button>
      </div>
    </div>`,
  };
}

// ---------------------------------------------------------------------------
// View: Shipment Tracking (fulfillment node)
// ---------------------------------------------------------------------------

function findByTracking(value) {
  const n = String(value || '').toUpperCase().replace(/[\s-]/g, '');
  if (!n) return null;
  return ALL_ORDERS.find((o) => o.tracking && o.tracking.toUpperCase().replace(/[\s-]/g, '') === n) || null;
}

function trackingView() {
  const active = ALL_ORDERS.filter((o) => ['In Transit', 'Out for Delivery', 'Delayed', 'Delivery Exception'].includes(o.status));
  const rows = active.map((o) => {
    const last = o.trackingEvents[o.trackingEvents.length - 1];
    return {
      id: o.id,
      cells: [
        `<span class="mono">${esc(o.tracking)}</span>`,
        esc(o.id),
        esc(o.recipient.name),
        SERVICES[o.serviceKind].code,
        statusTag('f', o.status),
        esc(last ? fmtDT(last.at) : ''),
        esc(last ? last.loc : ''),
        o.estDelivery ? esc(fmtDay(o.estDelivery)) : '<span class="muted">Unknown</span>',
      ],
    };
  });
  return {
    title: 'Shipment Tracking',
    path: ['OrderDesk', 'Fulfillment', 'Shipment Tracking'],
    status: `${plural(active.length, 'active shipment')}`,
    count: plural(active.length, 'object'),
    html: `<div class="pane">
      ${pageHead(ICON.truck(32), 'Shipment Tracking', 'Look up a shipment by tracking number, or select an active shipment below.')}
      <form id="track-form" autocomplete="off" novalidate>
        ${group('Track by Number', `<div class="crit-grid">
          <label for="track-q">Tracking No.:</label><input id="track-q" type="text" spellcheck="false" placeholder="BPF-nnnnnnnn, SFX nnnn nnnn nnnn or ENT-HOOM-nnnnnn">
        </div>
        <div class="button-row"><button type="submit" class="default" id="track-go">Track</button></div>`)}
      </form>
      ${group('Active Shipments', `${listView({ id: 'active-shipments', columns: [{ label: 'Tracking No.' }, { label: 'Order No.' }, { label: 'Recipient' }, { label: 'Svc' }, { label: 'Sts.' }, { label: 'Last Scan' }, { label: 'Location' }, { label: 'Est. Delivery' }], rows, open: 'open-tracking-row', label: 'Active shipments' })}
        <div class="button-row"><span class="left-note">Double-click a shipment to view tracking details.</span>
          <button type="button" id="active-track-btn" data-action="open-tracking-row" data-requires="active-shipments" ${state.sel['active-shipments'] ? '' : 'disabled'}>Track Shipment...</button>
        </div>`)}
    </div>`,
    after() {
      const form = document.getElementById('track-form');
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const v = form.querySelector('#track-q').value;
        const o = findByTracking(v);
        if (!o) {
          messageBox({ icon: 'error', title: 'Shipment Tracking', message: [`No shipment was found with tracking number "${v.trim()}".`, 'Check the number and try again. Tracking numbers are not case-sensitive.'] });
          return;
        }
        state.trackingFromOrder = false;
        go(`#/order/${o.id}/track`);
      });
    },
  };
}

// ---------------------------------------------------------------------------
// View: Refund Ledger
// ---------------------------------------------------------------------------

function refundsView() {
  const all = [];
  for (const o of ALL_ORDERS) for (const r of refundsFor(o)) all.push({ o, r });
  all.sort((a, b) => b.r.at - a.r.at);
  const sum = all.reduce((s, x) => s + x.r.amount, 0);
  const rows = all.map(({ o, r }) => ({
    id: `${o.id}|${r.id}`,
    cells: [
      esc(fmtDT(r.at)),
      `<span class="mono">${esc(r.id)}</span>`,
      esc(o.id),
      esc(o.customerName),
      `<span class="text-red">${esc(money(-r.amount))}</span>`,
      `<span title="${esc(REFUND_REASONS[r.reason] || '')}">${esc(r.reason)}</span>`,
      `<span class="mono">${esc(r.case || '')}</span>`,
      esc(r.by),
      r.session ? 'Pending' : 'Settled',
    ],
  }));
  return {
    title: 'Refund Ledger',
    path: ['OrderDesk', 'Payments', 'Refund Ledger'],
    status: `${plural(all.length, 'refund')} totaling ${money(sum)}`,
    count: plural(all.length, 'object'),
    html: `<div class="pane">
      ${pageHead(ICON.ledger(32), 'Refund Ledger', 'All refunds issued against orders. Hover a reason code for its description.')}
      ${listView({ id: 'refund-ledger', columns: [{ label: 'Date/Time' }, { label: 'Refund Ref.' }, { label: 'Order No.' }, { label: 'Customer' }, { label: 'Amount', num: true }, { label: 'Rsn.' }, { label: 'Case No.' }, { label: 'Issued By' }, { label: 'Sts.' }], rows, open: 'open-ledger-row', label: 'Refunds', empty: 'No refunds have been issued.' })}
      <div class="button-row"><span class="left-note">Total refunded: <b>${esc(money(sum))}</b></span>
        <button type="button" id="ledger-open-order" data-action="open-ledger-row" data-requires="refund-ledger" ${state.sel['refund-ledger'] ? '' : 'disabled'}>Open Order</button>
      </div>
    </div>`,
  };
}

function notFoundView(route, err) {
  return {
    title: 'Object Not Found',
    path: ['OrderDesk', 'Error'],
    status: 'Error',
    html: `<div class="pane">
      ${pageHead(DLG_ICON.error, 'The requested object could not be found', `${esc(route.name === 'order' || route.name === 'track' ? `Order "${route.id || ''}"` : route.name === 'customer' ? `Customer "${route.id || ''}"` : 'The item')} does not exist or you do not have permission to view it.${err ? ` (${esc(err.message)})` : ''}`)}
      <div class="button-row"><button type="button" class="default" data-action="nav-lookup">Customer Lookup</button><button type="button" data-action="nav-register">Order Register</button></div>
    </div>`,
  };
}

// ---------------------------------------------------------------------------
// Tracking window
// ---------------------------------------------------------------------------

function openTracking(o) {
  if (!o.tracking) {
    messageBox({ icon: 'info', title: 'Shipment Tracking', message: `Order ${o.id} has not shipped yet. Tracking is available once the order is dispatched.` }).then(() => {
      history.replaceState(null, '', `#/order/${o.id}?tab=shipment`);
      render();
    });
    return;
  }
  const svc = SERVICES[o.serviceKind];
  const stageMap = { 'In Transit': 2, 'Out for Delivery': 3, 'Delivery Exception': 3, 'Returned to Sender': 3, Delayed: 2, Delivered: 4 };
  let stage = stageMap[o.status] ?? 0;
  if (['In Transit', 'Delayed', 'Delivery Exception'].includes(o.status)) stage = Math.max(...o.trackingEvents.map((e) => e.stage), 0);
  const exception = ['Delivery Exception', 'Delayed', 'Returned to Sender'].includes(o.status);
  const pct = Math.round((stage / (svc.steps.length - 1)) * 100);
  const events = [...o.trackingEvents].sort((a, b) => b.at - a.at);
  const headline = o.status;
  let est;
  if (o.deliveredAt) est = `Delivered ${fmtDay(o.deliveredAt)} at ${fmtTime(o.deliveredAt)}`;
  else if (o.returnedAt) est = `Returned to sender ${fmtDay(o.returnedAt)} at ${fmtTime(o.returnedAt)}`;
  else if (!o.estDelivery) est = 'Estimated delivery: Unknown (carrier claim open)';
  else if (o.status === 'Delayed') est = `Revised delivery estimate: ${fmtDay(o.estDelivery)} (originally ${fmtDay(o.originalEst)})`;
  else est = `${o.status === 'Delivery Exception' ? 'Rescheduled delivery' : 'Estimated delivery'}: ${fmtDay(o.estDelivery)} by ${fmtTime(o.estDelivery)}`;
  const rows = events.map((e, i) => ({
    id: `ev-${i}`,
    cells: [esc(fmtDate(e.at)), esc(fmtTime(e.at)), esc(e.loc), e.exception ? `<span class="text-red">${esc(e.text)}</span>` : esc(e.text)],
  }));

  const dlg = openDialog({
    title: `Shipment Tracking - ${o.tracking}`,
    width: 640,
    className: 'tracking-dialog',
    html: `
      <div class="track-head">${ICON.truck(32)}
        <div><div class="muted">${esc(svc.carrier)} · ${esc(o.service)}</div>
          <div class="big ${exception ? 'text-red' : ''}" id="tracking-status">${esc(headline)}</div>
          <div class="est" id="tracking-est">${esc(est)}</div>
        </div>
      </div>
      <div class="stepper" aria-hidden="true">${svc.steps
        .map((s, i) => `<div class="step ${i < stage ? 'done' : ''} ${i === stage ? (exception ? 'exception' : 'current') : ''}">${esc(s)}</div>`)
        .join('')}</div>
      <div class="progress" role="progressbar" aria-label="Shipment progress" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><div class="fill" style="width:${pct}%"></div></div>
      ${exception ? notice(o.status === 'Delayed' ? 'warn' : 'error', esc(o.exception || o.delay || o.rts)) : ''}
      <div class="grid-2">
        ${group('Shipment', props([
          ['Tracking No.', `<span class="mono selectable" id="tracking-number">${esc(o.tracking)}</span>`],
          ['Order No.', esc(o.id)],
          ['Ship from', 'Hobbiton, SH'],
          ['Ship to', `${esc(o.recipient.town)}, ${esc(o.recipient.region)} ${esc(o.recipient.postcode)}`],
          ['Package', `Chilled box · ${esc(o.weight)}`],
        ]))}
        ${group('Delivery', props([
          ['Recipient', esc(o.recipient.name)],
          ['Instructions', esc(o.instructions)],
          o.deliveredAt ? ['Proof of delivery', esc(o.trackingEvents[o.trackingEvents.length - 1].text.replace(/^Delivered — /, ''))] : [estLabel(o), esc(estValue(o))],
        ]))}
      </div>
      ${group('Travel History', listView({ id: 'tracking-events', columns: [{ label: 'Date' }, { label: 'Time' }, { label: 'Location' }, { label: 'Activity', wrap: true }], rows, label: 'Travel history', maxHeight: 220 }))}
      <div class="button-row">
        <span class="left-note" id="tracking-note">Last updated ${esc(fmtDT(events[0]?.at))}</span>
        <button type="button" id="tracking-copy">Copy No.</button>
        <button type="button" id="tracking-refresh">Refresh</button>
        <button type="button" class="default" id="tracking-close">Close</button>
      </div>`,
    onClose: () => {
      if (parseRoute().name !== 'track') return;
      if (state.trackingFromOrder) {
        state.trackingFromOrder = false;
        history.back();
      } else {
        history.replaceState(null, '', `#/order/${o.id}?tab=shipment`);
        render();
      }
    },
  });
  dlg.el.querySelector('#tracking-close').addEventListener('click', () => dlg.close());
  dlg.el.querySelector('#tracking-copy').addEventListener('click', () => {
    copyText(o.tracking);
    dlg.el.querySelector('#tracking-note').textContent = 'Tracking number copied to clipboard.';
  });
  dlg.el.querySelector('#tracking-refresh').addEventListener('click', async () => {
    const note = dlg.el.querySelector('#tracking-note');
    note.textContent = `Contacting ${svc.carrier}...`;
    await sleep(900);
    note.textContent = `No new scans. Last updated ${fmtDT(events[0]?.at)}`;
  });
  dlg.el.querySelector('#tracking-close').focus();
}

// ---------------------------------------------------------------------------
// Refund wizard
// ---------------------------------------------------------------------------

function openRefundWizard(o) {
  const c = CUSTOMERS_BY_ID.get(o.customerId);
  const t = totalsFor(o);
  if (c.status === 'Suspended') {
    return messageBox({ icon: 'error', title: 'Refund Not Allowed', message: [`Refunds are disabled for customer ${c.id}.`, 'Reason: account suspended pending fraud review. Contact RiskOps (ext. 4400).'] });
  }
  if (o.chargeback) {
    return messageBox({ icon: 'error', title: 'Refund Not Allowed', message: [`A chargeback (${o.chargeback.case}) is open for order ${o.id}.`, 'Refunds cannot be issued while a dispute is open.'] });
  }
  if (!o.payment.captured) {
    return messageBox({ icon: 'error', title: 'Refund Not Allowed', message: ['Payment for this order has not been captured.', 'An uncaptured authorization must be voided, not refunded. Voids are not available in this console.'] });
  }
  if (t.refundable <= 0) {
    return messageBox({ icon: 'info', title: 'Issue Refund', message: `Order ${o.id} has already been refunded in full.` });
  }

  const W = { step: 0, type: 'full', partial: '', lines: new Set(), delivery: false, reason: '', caseNo: '', note: '', verified: false, notify: true, sup: '' };
  const watch = c.flags.includes('WATCH');
  const steps = [
    ['Refund Method', 'Choose where the refund will be sent.'],
    ['Refund Amount', 'Specify how much to refund.'],
    ['Reason and Authorization', 'Provide a reason code, case reference and required authorizations.'],
    ['Confirm Refund', 'Review the refund details.'],
  ];

  const itemsAmount = () => {
    let sub = 0;
    o.items.forEach((it, i) => {
      if (W.lines.has(i)) sub += it.price * it.qty;
    });
    return sub + Math.round(sub * o.taxRate) + (W.delivery ? o.totals.delivery : 0);
  };
  const amount = () => {
    if (W.type === 'full') return t.refundable;
    if (W.type === 'items') return itemsAmount();
    const raw = W.partial.replace(/[$,\s]/g, '');
    return /^\d+(\.\d{1,2})?$/.test(raw) ? Math.round(parseFloat(raw) * 100) : NaN;
  };
  const supRequired = () => watch || amount() > SUPERVISOR_THRESHOLD;

  const dlg = openDialog({
    title: 'Refund Wizard',
    width: 600,
    className: 'wizard',
    html: `<div class="wiz">
        <div class="wiz-side" aria-hidden="true">${ICON.flower(48)}<div class="wiz-side-text">Refund<br>Wizard</div></div>
        <div class="wiz-main">
          <div class="wiz-head"><div class="wiz-step" id="wiz-step"></div><b id="wiz-title"></b><div id="wiz-sub" class="muted"></div></div>
          <div class="wiz-body" id="wiz-body"></div>
        </div>
      </div>
      <div class="wiz-buttons">
        <button type="button" id="wiz-back">&lt; <u>B</u>ack</button>
        <button type="button" id="wiz-next" class="default"><u>N</u>ext &gt;</button>
        <button type="button" id="wiz-cancel">Cancel</button>
        <button type="button" id="wiz-help">Help</button>
      </div>`,
  });
  const $ = (sel) => dlg.el.querySelector(sel);

  function draw() {
    $('#wiz-step').textContent = `Step ${W.step + 1} of ${steps.length}`;
    $('#wiz-title').textContent = steps[W.step][0];
    $('#wiz-sub').textContent = steps[W.step][1];
    $('#wiz-back').disabled = W.step === 0;
    $('#wiz-next').innerHTML = W.step === steps.length - 1 ? 'Finish' : '<u>N</u>ext &gt;';
    const body = $('#wiz-body');

    if (W.step === 0) {
      const expired = cardExpired(o.card);
      body.innerHTML = `
        <p>This wizard refunds a captured payment for order <b>${esc(o.id)}</b> (${esc(c.name)}).</p>
        ${group('Original Transaction', props([
          ['Transaction ID', `<span class="mono">${esc(o.payment.txn)}</span>`],
          ['Captured', esc(money(t.total))],
          ['Previously refunded', esc(money(t.refunded))],
          ['Available to refund', `<b>${esc(money(t.refundable))}</b>`],
        ]))}
        ${group('Refund To', `
          <label class="opt block"><input type="radio" name="wiz-method" value="card" checked id="wiz-method-card"><span>Original payment method — <b>${esc(cardLabel(o.card))}</b> (exp ${esc(o.card.exp)})</span></label>
          <label class="opt block disabled"><input type="radio" name="wiz-method" disabled><span>Store credit (gift balance) — <i>module not licensed</i></span></label>
          <label class="opt block disabled"><input type="radio" name="wiz-method" disabled><span>Paper check by post — <i>requires Finance role</i></span></label>
          ${expired ? notice('warn', `The card on file expired ${esc(o.card.exp)}. Refunds to expired cards are routed by the issuing bank to the replacement card.`) : ''}
        `)}`;
    } else if (W.step === 1) {
      body.innerHTML = `
        ${group('Refund Amount', `
          <label class="opt block"><input type="radio" name="wiz-type" value="full" id="wiz-type-full" ${W.type === 'full' ? 'checked' : ''}><span>Full refund of available amount (<b>${esc(money(t.refundable))}</b>)</span></label>
          <label class="opt block"><input type="radio" name="wiz-type" value="partial" id="wiz-type-partial" ${W.type === 'partial' ? 'checked' : ''}><span>Partial amount:</span></label>
          <div class="money-input"><span>$</span><input type="text" id="wiz-partial" inputmode="decimal" value="${esc(W.partial)}" ${W.type === 'partial' ? '' : 'disabled'} aria-label="Partial refund amount"></div>
          <label class="opt block"><input type="radio" name="wiz-type" value="items" id="wiz-type-items" ${W.type === 'items' ? 'checked' : ''}><span>Selected line items (tax calculated automatically):</span></label>
          <div class="line-pick">
            ${o.items
              .map(
                (it, i) =>
                  `<label class="opt block"><input type="checkbox" class="wiz-line" data-line="${i}" id="wiz-line-${i}" ${W.lines.has(i) ? 'checked' : ''} ${W.type === 'items' ? '' : 'disabled'}><span><span class="mono">${esc(it.sku)}</span> ${esc(it.name)} — ${esc(money(it.price * it.qty))}</span></label>`,
              )
              .join('')}
            <label class="opt block"><input type="checkbox" id="wiz-line-delivery" ${W.delivery ? 'checked' : ''} ${W.type === 'items' ? '' : 'disabled'}><span>Delivery fee — ${esc(money(o.totals.delivery))}</span></label>
          </div>
        `)}
        <div class="wiz-amount">Refund amount: <b id="wiz-amount">${Number.isNaN(amount()) ? '—' : esc(money(amount()))}</b> <span class="muted">of ${esc(money(t.refundable))} available</span></div>`;
      const sync = () => {
        W.type = body.querySelector('input[name="wiz-type"]:checked').value;
        body.querySelector('#wiz-partial').disabled = W.type !== 'partial';
        body.querySelectorAll('.wiz-line, #wiz-line-delivery').forEach((cb) => (cb.disabled = W.type !== 'items'));
        const a = amount();
        body.querySelector('#wiz-amount').textContent = Number.isNaN(a) ? '—' : money(a);
      };
      body.querySelectorAll('input[name="wiz-type"]').forEach((r) => r.addEventListener('change', () => {
        sync();
        if (W.type === 'partial') body.querySelector('#wiz-partial').focus();
      }));
      body.querySelector('#wiz-partial').addEventListener('input', (e) => {
        W.partial = e.target.value;
        sync();
      });
      body.querySelectorAll('.wiz-line').forEach((cb) => cb.addEventListener('change', () => {
        const i = Number(cb.dataset.line);
        if (cb.checked) W.lines.add(i);
        else W.lines.delete(i);
        sync();
      }));
      body.querySelector('#wiz-line-delivery').addEventListener('change', (e) => {
        W.delivery = e.target.checked;
        sync();
      });
    } else if (W.step === 2) {
      const need = supRequired();
      body.innerHTML = `
        ${watch ? notice('warn', 'This customer is on the <b>refund watchlist</b>. Supervisor authorization is required.') : ''}
        <div class="form-grid wiz-form">
          <label for="wiz-reason">Reason code:</label>
          <select id="wiz-reason"><option value="">(Select a reason code)</option>${Object.entries(REFUND_REASONS)
            .map(([k, v]) => `<option value="${k}" ${W.reason === k ? 'selected' : ''}>${k} - ${esc(v)}</option>`)
            .join('')}</select>
          <label for="wiz-case">Case No.:</label>
          <input id="wiz-case" type="text" value="${esc(W.caseNo)}" placeholder="CS-000000" maxlength="9" spellcheck="false">
          <label for="wiz-note" class="top">Internal note:</label>
          <div><textarea id="wiz-note" rows="3" maxlength="500">${esc(W.note)}</textarea><div class="muted small" id="wiz-note-count">${W.note.trim().length} / 15 characters minimum</div></div>
          <label for="wiz-sup">Supervisor code:</label>
          <div><input id="wiz-sup" type="password" value="${esc(W.sup)}" ${need ? '' : 'disabled'} autocomplete="off" style="width:140px"> <span class="muted small">${need ? (watch ? 'Required (refund watchlist)' : `Required for refunds over ${money(SUPERVISOR_THRESHOLD)}`) : 'Not required'}</span></div>
        </div>
        <div class="checks">
          <label class="opt block"><input type="checkbox" id="wiz-verified" ${W.verified ? 'checked' : ''}><span>I have verified the customer’s identity (name, e-mail address and last four digits of the card).</span></label>
          <label class="opt block"><input type="checkbox" id="wiz-notify" ${W.notify ? 'checked' : ''}><span>Send refund confirmation e-mail to ${esc(c.email)}</span></label>
        </div>`;
      body.querySelector('#wiz-reason').addEventListener('change', (e) => (W.reason = e.target.value));
      body.querySelector('#wiz-case').addEventListener('input', (e) => (W.caseNo = e.target.value));
      body.querySelector('#wiz-note').addEventListener('input', (e) => {
        W.note = e.target.value;
        body.querySelector('#wiz-note-count').textContent = `${W.note.trim().length} / 15 characters minimum`;
      });
      body.querySelector('#wiz-sup').addEventListener('input', (e) => (W.sup = e.target.value));
      body.querySelector('#wiz-verified').addEventListener('change', (e) => (W.verified = e.target.checked));
      body.querySelector('#wiz-notify').addEventListener('change', (e) => (W.notify = e.target.checked));
    } else {
      body.innerHTML = `
        <p>You are about to issue the following refund:</p>
        <div class="summary-box">${props([
          ['Order No.', esc(o.id)],
          ['Customer', `${esc(c.name)} (${esc(c.id)})`],
          ['Refund to', esc(cardLabel(o.card))],
          ['Amount', `<b id="wiz-confirm-amount">${esc(money(amount()))}</b>${W.type === 'full' ? ' (full)' : W.type === 'items' ? ' (line items)' : ' (partial)'}`],
          ['Reason', `${esc(W.reason)} - ${esc(REFUND_REASONS[W.reason])}`],
          ['Case No.', `<span class="mono">${esc(W.caseNo.toUpperCase())}</span>`],
          ['Supervisor auth.', supRequired() ? 'Provided' : 'Not required'],
          ['Notify customer', W.notify ? `Yes (${esc(c.email)})` : 'No'],
        ])}</div>
        <p>Click <b>Finish</b> to submit the refund to the payment processor. Refunds cannot be reversed.</p>`;
    }
    const first = body.querySelector('input:not([disabled]):not([type="radio"]), select, textarea');
    if (W.step === 2 && first) first.focus();
    else $('#wiz-next').focus();
  }

  function validate() {
    if (W.step === 1) {
      const a = amount();
      if (W.type === 'partial' && Number.isNaN(a)) return ['Enter a valid dollar amount (for example, 25.00).', '#wiz-partial'];
      if (W.type === 'items' && W.lines.size === 0 && !W.delivery) return ['Select at least one line item or the delivery fee to refund.', null];
      if (!(a > 0)) return ['The refund amount must be greater than $0.00.', '#wiz-partial'];
      if (a > t.refundable) return [`The refund amount (${money(a)}) exceeds the amount available to refund (${money(t.refundable)}).`, '#wiz-partial'];
    }
    if (W.step === 2) {
      if (!W.reason) return ['Select a reason code.', '#wiz-reason'];
      if (!/^CS-\d{6}$/i.test(W.caseNo.trim())) return ['Enter a valid case number in the format CS-nnnnnn (for example, CS-004512).', '#wiz-case'];
      if (W.note.trim().length < 15) return ['The internal note must be at least 15 characters long.', '#wiz-note'];
      if (supRequired()) {
        if (!W.sup) return ['A supervisor authorization code is required for this refund.', '#wiz-sup'];
        if (W.sup.trim().toUpperCase() !== SUPERVISOR_CODE) return ['The supervisor authorization code is incorrect.', '#wiz-sup'];
      }
      if (!W.verified) return ['You must confirm that the customer’s identity has been verified.', '#wiz-verified'];
    }
    return null;
  }

  async function finish() {
    const a = amount();
    const answer = await messageBox({
      icon: 'question',
      title: 'Confirm Refund',
      message: [`Refund ${money(a)} to ${cardLabel(o.card)}?`, 'This action cannot be undone.'],
      buttons: ['Yes', 'No'],
    });
    if (answer !== 'Yes') return;
    dlg.el.classList.add('inactive');
    await progressDialog('Issue Refund', ['Connecting to payment processor...', 'Submitting refund request...', 'Waiting for authorization...', 'Recording transaction...'], 2000);
    const ref = {
      id: `RF-${randomCode(6)}`,
      amount: a,
      reason: W.reason,
      case: W.caseNo.trim().toUpperCase(),
      note: W.note.trim(),
      notify: W.notify,
      by: getSession()?.user || 'admin',
      at: new Date(),
    };
    addRefund(o, ref);
    dlg.close('done');
    state.status = `Refund ${ref.id} issued for ${money(a)}`;
    history.replaceState(null, '', `#/order/${o.id}?tab=billing`);
    render();
    await messageBox({
      icon: 'info',
      title: 'Refund Approved',
      message: [
        'The refund was approved by the payment processor.',
        `Reference: ${ref.id}\nAmount: ${money(a)}\nCard: ${cardLabel(o.card)}`,
        W.notify ? `A confirmation e-mail was queued to ${c.email}.` : 'The customer was not notified.',
        'Funds typically appear on the customer’s statement within 5–10 business days.',
      ],
    });
  }

  $('#wiz-back').addEventListener('click', () => {
    if (W.step > 0) {
      W.step--;
      draw();
    }
  });
  $('#wiz-next').addEventListener('click', async () => {
    const err = validate();
    if (err) {
      await messageBox({ icon: 'error', title: 'Refund Wizard', message: err[0] });
      if (err[1]) dlg.el.querySelector(err[1])?.focus();
      return;
    }
    if (W.step < steps.length - 1) {
      W.step++;
      draw();
    } else {
      finish();
    }
  });
  $('#wiz-cancel').addEventListener('click', () => dlg.close('cancel'));
  $('#wiz-help').addEventListener('click', () => showRefundPolicy());
  draw();
}

// ---------------------------------------------------------------------------
// Dialog system
// ---------------------------------------------------------------------------

const dialogs = [];
let dialogSeq = 0;

function openDialog({ title, html, width, className = '', onClose, closable = true, cancelValue = 'cancel' }) {
  const id = ++dialogSeq;
  const wrap = document.createElement('div');
  wrap.className = 'modal-layer';
  wrap.innerHTML = `<div class="window dialog ${className}" role="dialog" aria-modal="true" aria-labelledby="dlg-title-${id}" ${width ? `style="width:${width}px"` : ''}>
    <div class="titlebar"><span class="title-text" id="dlg-title-${id}">${esc(title)}</span>
      <div class="title-buttons">${closable ? `<button type="button" class="close" data-dlg-close aria-label="Close" title="Close">${GLYPH.close}</button>` : ''}</div>
    </div>
    <div class="dialog-body">${html}</div>
  </div>`;
  const prevFocus = document.activeElement;
  layer.appendChild(wrap);
  const el = wrap.querySelector('.dialog');
  let closed = false;
  const api = {
    el,
    wrap,
    cancelValue,
    close(result) {
      if (closed) return;
      closed = true;
      wrap.remove();
      dialogs.splice(dialogs.indexOf(api), 1);
      updateActiveWindows();
      if (prevFocus && document.contains(prevFocus)) prevFocus.focus();
      onClose?.(result);
    },
  };
  wrap.querySelector('[data-dlg-close]')?.addEventListener('click', () => api.close(cancelValue));
  makeDraggable(el, el.querySelector('.titlebar'));
  dialogs.push(api);
  updateActiveWindows();
  return api;
}

function closeAllDialogs() {
  while (dialogs.length) {
    const d = dialogs[dialogs.length - 1];
    d.close(d.cancelValue);
  }
}

function updateActiveWindows() {
  dialogs.forEach((d, i) => d.el.classList.toggle('inactive', i !== dialogs.length - 1));
  document.getElementById('main-window')?.classList.toggle('inactive', dialogs.length > 0);
}

function makeDraggable(el, handle) {
  let sx, sy, ox, oy;
  handle.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button') || e.button !== 0) return;
    const m = /translate\((-?\d+)px, (-?\d+)px\)/.exec(el.style.transform || '');
    ox = m ? Number(m[1]) : 0;
    oy = m ? Number(m[2]) : 0;
    sx = e.clientX;
    sy = e.clientY;
    handle.setPointerCapture(e.pointerId);
    const move = (ev) => {
      el.style.transform = `translate(${Math.round(ox + ev.clientX - sx)}px, ${Math.round(oy + ev.clientY - sy)}px)`;
    };
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
  });
}

function messageBox({ title = 'OrderDesk', icon = 'info', message, buttons = ['OK'], defaultButton = 0, cancelValue }) {
  return new Promise((resolve) => {
    const paras = (Array.isArray(message) ? message : [message]).filter(Boolean).map((p) => `<p>${esc(p)}</p>`).join('');
    const cancel = cancelValue ?? (buttons.includes('Cancel') ? 'Cancel' : buttons.includes('No') ? 'No' : buttons[buttons.length - 1]);
    const d = openDialog({
      title,
      className: 'msgbox',
      cancelValue: cancel,
      html: `<div class="msg">${DLG_ICON[icon]}<div class="msg-text">${paras}</div></div>
        <div class="button-row">${buttons.map((b, i) => `<button type="button" data-value="${esc(b)}" class="${i === defaultButton ? 'default' : ''}">${esc(b)}</button>`).join('')}</div>`,
      onClose: (v) => resolve(v),
    });
    d.el.querySelectorAll('[data-value]').forEach((b) => b.addEventListener('click', () => d.close(b.dataset.value)));
    d.el.querySelector('button.default')?.focus();
  });
}

function progressDialog(title, steps, total) {
  return new Promise((resolve) => {
    const d = openDialog({
      title,
      className: 'msgbox',
      closable: false,
      html: `<div class="progress-dlg"><p id="pg-text">${esc(steps[0])}</p><div class="progress"><div class="fill" id="pg-fill"></div></div></div>`,
    });
    d.cancelValue = null;
    const start = performance.now();
    const fill = d.el.querySelector('#pg-fill');
    const text = d.el.querySelector('#pg-text');
    const tick = () => {
      const p = Math.min(1, (performance.now() - start) / total);
      fill.style.width = `${Math.floor(p * 20) * 5}%`;
      text.textContent = steps[Math.min(steps.length - 1, Math.floor(p * steps.length))];
      if (p < 1) requestAnimationFrame(tick);
      else
        setTimeout(() => {
          d.close();
          resolve();
        }, 200);
    };
    requestAnimationFrame(tick);
  });
}

// ---------------------------------------------------------------------------
// Menus and the Start menu
// ---------------------------------------------------------------------------

let openMenu = null;

function menuItems(key) {
  const o = state.ctx.order;
  const session = getSession();
  switch (key) {
    case 'file':
      return [
        { label: 'New Lookup', action: 'nav-lookup' },
        { label: 'Customer Directory', action: 'nav-directory' },
        { label: 'Open Order...', action: 'open-order-dialog', accel: 'Ctrl+O' },
        '-',
        { label: 'Print...', action: 'print', accel: 'Ctrl+P' },
        { label: 'Export List...', action: 'export', disabled: true },
        '-',
        { label: 'Reset Sample Data...', action: 'reset-data' },
        '-',
        { label: `Log Off ${session?.user || ''}...`, action: 'logoff' },
        { label: 'Exit', action: 'close-app' },
      ];
    case 'action':
      return [
        { label: 'Open Customer Account', action: 'open-order-customer', disabled: !o },
        { label: 'Track Shipment...', action: 'track', disabled: !(o && o.tracking) },
        { label: 'Issue Refund...', action: 'refund', disabled: !o },
        '-',
        { label: 'Copy Order Number', action: 'copy-order', disabled: !o },
        { label: 'Resend Confirmation E-mail', action: 'resend', disabled: !o },
      ];
    case 'view': {
      const prefs = getPrefs();
      return [
        { label: 'Console Tree', action: 'toggle-tree', checked: prefs.tree },
        { label: 'Status Bar', action: 'toggle-statusbar', checked: prefs.statusBar },
        '-',
        { label: 'Status Code Legend...', action: 'legend' },
        '-',
        { label: 'Refresh', action: 'refresh', accel: 'F5' },
      ];
    }
    case 'tools':
      return [
        { label: 'Options...', action: 'options' },
        { label: 'Message of the Day...', action: 'motd' },
      ];
    case 'help':
      return [
        { label: 'Help Topics', action: 'help', accel: 'F1' },
        { label: 'Training Scenarios', action: 'nav-training' },
        { label: 'Refund Policy...', action: 'refund-policy' },
        '-',
        { label: 'About OrderDesk...', action: 'about' },
      ];
    default:
      return [];
  }
}

function showMenu(key, anchor) {
  closePopups();
  const items = menuItems(key);
  const m = document.createElement('div');
  m.className = 'menu';
  m.setAttribute('role', 'menu');
  m.innerHTML = items
    .map((it) =>
      it === '-'
        ? '<hr>'
        : `<button type="button" role="menuitem" class="${it.checked ? 'checked' : ''}" data-action="${it.action}" ${it.disabled ? 'disabled' : ''}><span>${esc(it.label)}</span><span class="accel">${esc(it.accel || '')}</span></button>`,
    )
    .join('');
  const r = anchor.getBoundingClientRect();
  m.style.left = `${r.left}px`;
  m.style.top = `${r.bottom}px`;
  document.body.appendChild(m);
  anchor.classList.add('open');
  openMenu = { key, el: m, anchor };
  m.querySelector('button:not([disabled])')?.focus();
}

function showStartMenu() {
  closePopups();
  const session = getSession();
  const m = document.createElement('div');
  m.className = 'start-menu';
  m.setAttribute('role', 'menu');
  m.innerHTML = `<div class="side"><b>Entwife</b> Workstation</div>
    <div class="items">
      <button type="button" role="menuitem" data-action="restore-main">${ICON.flower(16)}<span>OrderDesk</span></button>
      <button type="button" role="menuitem" data-action="nav-lookup">${ICON.find(16)}<span>Customer Lookup</span></button>
      <button type="button" role="menuitem" data-action="nav-directory">${ICON.user(16)}<span>Customer Directory</span></button>
      <button type="button" role="menuitem" data-action="nav-register">${ICON.list(16)}<span>Order Register</span></button>
      <button type="button" role="menuitem" data-action="nav-training">${ICON.help(16)}<span>Training Scenarios</span></button>
      <hr>
      <button type="button" role="menuitem" data-action="motd">${ICON.info(16)}<span>Message of the Day</span></button>
      <button type="button" role="menuitem" data-action="help">${ICON.help(16)}<span>Help</span></button>
      <hr>
      <button type="button" role="menuitem" data-action="logoff">${ICON.key(16)}<span>Log Off ${esc(session?.user || '')}...</span></button>
      <button type="button" role="menuitem" data-action="shutdown">${ICON.shutdown(16)}<span>Shut Down...</span></button>
    </div>`;
  document.body.appendChild(m);
  document.getElementById('start-button')?.classList.add('open');
  openMenu = { key: 'start', el: m, anchor: document.getElementById('start-button') };
}

function closePopups() {
  if (!openMenu) return;
  openMenu.el.remove();
  openMenu.anchor?.classList.remove('open');
  openMenu = null;
}

// ---------------------------------------------------------------------------
// Actions (all buttons/menu items use data-action)
// ---------------------------------------------------------------------------

const actions = {
  'nav-back': () => history.back(),
  'nav-forward': () => history.forward(),
  'nav-up': () => {
    const target = upTarget(state.ctx.route, state.ctx);
    go(target || '#/lookup');
  },
  'nav-lookup': () => {
    state.minimized = false;
    go('#/lookup');
  },
  'nav-register': () => {
    state.minimized = false;
    go(state.lastRegister || '#/orders');
  },
  'nav-directory': () => {
    state.minimized = false;
    go('#/customers');
  },
  'nav-training': () => {
    state.minimized = false;
    go('#/training');
  },
  refresh: () => {
    state.status = 'Refreshed';
    render();
  },
  properties: () => {
    const r = state.ctx.route;
    if (r.name === 'lookup' && state.sel.results) go(`#/customer/${state.sel.results}`);
    else if (r.name === 'orders' && state.sel.register) go(`#/order/${state.sel.register}`);
    else if (r.name === 'refunds' && state.sel['refund-ledger']) actions['open-ledger-row']();
    else if (r.name === 'customers' && state.sel.directory) go(`#/customer/${state.sel.directory}`);
    else messageBox({ icon: 'info', title: 'Properties', message: 'Select an item in the list first.' });
  },
  'open-account': () => state.sel.results && go(`#/customer/${state.sel.results}`),
  'open-directory-row': () => state.sel.directory && go(`#/customer/${state.sel.directory}`),
  'open-scenario-row': (tr) => tr?.dataset?.row && go(`#/order/${tr.dataset.row}`),
  'open-matched-order': (el) => go(`#/order/${el.dataset.order}`),
  'open-order': () => state.sel['cust-orders'] && go(`#/order/${state.sel['cust-orders']}`),
  'open-order-row': () => state.sel.register && go(`#/order/${state.sel.register}`),
  'open-customer-row': () => {
    const o = ORDERS.get(state.sel.register);
    if (o) go(`#/customer/${o.customerId}`);
  },
  'open-tracking-row': () => {
    if (!state.sel['active-shipments']) return;
    state.trackingFromOrder = false;
    go(`#/order/${state.sel['active-shipments']}/track`);
  },
  'open-ledger-row': () => {
    const v = state.sel['refund-ledger'];
    if (v) go(`#/order/${v.split('|')[0]}?tab=billing`);
  },
  'open-order-customer': () => state.ctx.order && go(`#/customer/${state.ctx.order.customerId}`),
  track: () => {
    const o = state.ctx.order;
    if (!o?.tracking) return;
    state.trackingFromOrder = true;
    go(`#/order/${o.id}/track`);
  },
  refund: () => state.ctx.order && openRefundWizard(state.ctx.order),
  'copy-order': () => {
    if (!state.ctx.order) return;
    copyText(state.ctx.order.id);
    setStatus(`${state.ctx.order.id} copied to clipboard`);
  },
  resend: () => {
    const o = state.ctx.order;
    if (!o) return;
    const c = CUSTOMERS_BY_ID.get(o.customerId);
    messageBox({ icon: 'info', title: 'Resend Confirmation', message: `The order confirmation for ${o.id} was queued for delivery to ${c.email}.` });
  },
  tab: (el) => setQueryParam('tab', el.dataset.tab),
  sort: (el) => {
    const key = el.dataset.key;
    if (state.ctx.route.name === 'customers') {
      const q = state.ctx.route.q;
      const cur = q.sort || 'name';
      const curDir = q.dir === 'desc' ? 'desc' : 'asc';
      const dir = cur === key ? (curDir === 'asc' ? 'desc' : 'asc') : ['orders', 'open', 'last', 'ltv'].includes(key) ? 'desc' : 'asc';
      setListParam('#/customers', { sort: key, dir });
      return;
    }
    const f = readFilters(state.ctx.route.q);
    const dir = f.sort === key ? (f.dir === 'asc' ? 'desc' : 'asc') : key === 'placed' || key === 'total' ? 'desc' : 'asc';
    setRegisterParam({ sort: key, dir, page: 1 });
  },
  page: (el) => setRegisterParam({ page: el.dataset.page }),
  'filter-reset': () => {
    if (state.ctx.route.name === 'customers') {
      state.sel.directory = undefined;
      go('#/customers');
      return;
    }
    state.sel.register = undefined;
    go(state.ctx.route.q.preset === 'exceptions' ? '#/orders?sts=ATTN&preset=exceptions' : '#/orders');
  },
  'lookup-clear': () => {
    state.sel.results = undefined;
    go('#/lookup');
  },
  'tree-toggle': (el) => {
    const k = el.dataset.node;
    if (state.treeCollapsed.has(k)) state.treeCollapsed.delete(k);
    else state.treeCollapsed.add(k);
    render();
  },
  locked: (el) =>
    messageBox({ icon: 'error', title: el.dataset.node, message: [`Access is denied.`, `You do not have permission to open "${el.dataset.node}". Contact your system administrator.`] }),
  print: () => messageBox({ icon: 'warning', title: 'Print', message: ['No printers are installed.', 'To install a printer, contact the Help Desk (ext. 4357).'] }),
  export: () => {},
  'open-order-dialog': () => openOrderDialog(),
  'reset-data': async () => {
    const a = await messageBox({
      icon: 'warning',
      title: 'Reset Sample Data',
      message: ['This removes every refund issued from this browser and restores the original sample data.', 'Do you want to continue?'],
      buttons: ['Yes', 'No'],
      defaultButton: 1,
    });
    if (a !== 'Yes') return;
    overlay = {};
    store.del(KEYS.refunds);
    state.status = 'Sample data restored';
    render();
  },
  logoff: async () => {
    const a = await messageBox({ icon: 'question', title: 'Log Off', message: 'Are you sure you want to log off?', buttons: ['Yes', 'No'] });
    if (a === 'Yes') logOff();
  },
  'close-app': async () => {
    const a = await messageBox({ icon: 'question', title: APP, message: ['Exit OrderDesk?', 'You will be logged off.'], buttons: ['Yes', 'No'] });
    if (a === 'Yes') logOff();
  },
  minimize: () => {
    state.minimized = true;
    document.getElementById('main-window').hidden = true;
    document.querySelector('.taskbar .task')?.classList.remove('active');
  },
  maximize: () => {
    state.maximized = !state.maximized;
    render();
  },
  'restore-main': () => {
    state.minimized = false;
    const w = document.getElementById('main-window');
    if (w) w.hidden = false;
    document.querySelector('.taskbar .task')?.classList.add('active');
  },
  'toggle-task': () => (state.minimized ? actions['restore-main']() : actions.minimize()),
  start: () => (openMenu?.key === 'start' ? closePopups() : showStartMenu()),
  recycle: () => messageBox({ icon: 'info', title: 'Recycle Bin', message: 'The Recycle Bin is empty.' }),
  'toggle-tree': () => {
    setPref('tree', !getPrefs().tree);
    render();
  },
  'toggle-statusbar': () => {
    setPref('statusBar', !getPrefs().statusBar);
    render();
  },
  legend: () => showLegend(),
  options: () =>
    messageBox({ icon: 'error', title: 'Options', message: ['You do not have permission to change console options.', 'Options are managed by Group Policy (ENTWIFE\\OrderDesk-Users).'] }),
  motd: () => showMotd(),
  help: () => showHelp(),
  'refund-policy': () => showRefundPolicy(),
  about: () => showAbout(),
  shutdown: () => showShutdown(),
};

function setStatus(text) {
  const el = document.getElementById('status-text');
  if (el) el.textContent = text;
}

// ---------------------------------------------------------------------------
// Misc dialogs
// ---------------------------------------------------------------------------

function openOrderDialog() {
  const d = openDialog({
    title: 'Open Order',
    className: 'msgbox',
    html: `<form id="open-order-form" novalidate>
      <div class="msg">${ICON.order(32)}<div class="msg-text"><p>Type the order number you want to open.</p>
        <div class="crit-grid"><label for="open-order-input">Order No.:</label><input id="open-order-input" type="text" spellcheck="false" placeholder="EF-nnnnnn"></div></div></div>
      <div class="button-row"><button type="submit" class="default">OK</button><button type="button" data-cancel>Cancel</button></div>
    </form>`,
  });
  const input = d.el.querySelector('#open-order-input');
  d.el.querySelector('[data-cancel]').addEventListener('click', () => d.close('cancel'));
  d.el.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault();
    const id = normalizeOrderId(input.value);
    if (!id || !ORDERS.get(id)) {
      messageBox({ icon: 'error', title: 'Open Order', message: `Order "${input.value.trim()}" was not found.` }).then(() => input.select());
      return;
    }
    d.close('ok');
    go(`#/order/${id}`);
  });
  input.focus();
}

function showMotd() {
  const prefs = getPrefs();
  const d = openDialog({
    title: `Message of the Day - ${DOMAIN_DEFAULT}`,
    width: 500,
    className: 'motd',
    html: `<div class="msg">${DLG_ICON.info}<div class="msg-text">
        <p><b>${esc(DATA_NOW.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }))}</b></p>
        <p>OrderDesk 4.0 Service Pack 2 has been installed on ${SERVER}. Report problems to the Help Desk (ext. 4357).</p>
        <ul class="motd-list">
          <li>Shadowfax Express: routes over Caradhras and through Moria are disrupted. Carriers have issued revised estimates for affected orders.</li>
          <li>Bill the Pony Fleet drivers must call ahead before delivering to Bamfurlong Farm (dogs).</li>
          <li>Supervisor refund authorization code for ${esc(DATA_NOW.toLocaleDateString('en-US', { month: 'long' }))}: <b class="mono" id="motd-code">${SUPERVISOR_CODE}</b>. Required for refunds over ${money(SUPERVISOR_THRESHOLD)} and for accounts on the refund watchlist.</li>
          <li>A walking tree has been reported near the North Farthing studio. If it asks about our founders, be polite and do not be hasty.</li>
          <li>New staff: sample orders for every situation are listed under Knowledge Base &gt; Training Scenarios.</li>
          <li>Never read full card numbers aloud. Verify identity with name, e-mail and last four digits only.</li>
          <li>Reminder: second breakfast is not a scheduled break.</li>
        </ul>
      </div></div>
      <div class="button-row spread">
        <label class="opt"><input type="checkbox" id="motd-show" ${prefs.motd ? 'checked' : ''}><span>Show this message at logon</span></label>
        <button type="button" class="default" id="motd-ok">OK</button>
      </div>`,
  });
  d.el.querySelector('#motd-ok').addEventListener('click', () => {
    setPref('motd', d.el.querySelector('#motd-show').checked);
    d.close('ok');
  });
  d.el.querySelector('#motd-ok').focus();
}

function showLegend() {
  const f = Object.entries(FULFILLMENT_STATUS).map(([n, m]) => `<tr><td>${statusTag('f', n)}</td><td>${esc(n)}</td></tr>`).join('');
  const p = Object.entries(PAYMENT_STATUS).map(([n, m]) => `<tr><td>${statusTag('p', n)}</td><td>${esc(n)}</td></tr>`).join('');
  const s = Object.values(SERVICES).map((x) => `<tr><td><b>${x.code}</b></td><td>${esc(x.carrier)} — ${esc(x.service)}</td></tr>`).join('');
  const d = openDialog({
    title: 'Status Code Legend',
    width: 420,
    html: `<div class="grid-2 legend">
        ${group('Fulfillment (Fulf.)', `<table class="legend-table">${f}</table>`)}
        ${group('Payment (Pmt.)', `<table class="legend-table">${p}</table>`)}
      </div>
      ${group('Service (Svc)', `<table class="legend-table">${s}</table>`)}
      <div class="button-row end"><button type="button" class="default" id="legend-ok">OK</button></div>`,
  });
  d.el.querySelector('#legend-ok').addEventListener('click', () => d.close('ok'));
  d.el.querySelector('#legend-ok').focus();
}

function showHelp() {
  const d = openDialog({
    title: 'OrderDesk Help',
    width: 520,
    html: `<div class="help-body">
      <h3>${ICON.help(16)} Quick Reference</h3>
      <dl class="help-list">
        <dt>Find a customer</dt><dd>Customer Care &gt; Customer Lookup. Search by order number (EF-nnnnnn) or e-mail address. Change <i>Match</i> to <i>Contains</i> for partial e-mail searches. Select a result and click <b>Open Account</b>, or double-click it. To browse everyone, use Customer Care &gt; Customer Directory.</dd>
        <dt>Browse all orders</dt><dd>Order Management &gt; Order Register. Enter criteria and click <b>Apply Filter</b>. Click a column heading to sort. Double-click a row to open the order.</dd>
        <dt>Order properties</dt><dd>Order details are split across the General, Line Items, Delivery, Billing, Shipment and History tabs.</dd>
        <dt>Track a shipment</dt><dd>Open the order's <b>Shipment</b> tab and click <b>Track Shipment...</b>, use Action &gt; Track Shipment, or go to Fulfillment &gt; Shipment Tracking.</dd>
        <dt>Issue a refund</dt><dd>Open the order's <b>Billing</b> tab and click <b>Issue Refund...</b>. See Help &gt; Refund Policy for requirements.</dd>
        <dt>Status codes</dt><dd>View &gt; Status Code Legend.</dd>
        <dt>Sample orders</dt><dd>Knowledge Base &gt; Training Scenarios lists one order for each situation (delayed, returned, refunded, and so on).</dd>
      </dl></div>
      <div class="button-row end"><button type="button" class="default" id="help-ok">Close</button></div>`,
  });
  d.el.querySelector('#help-ok').addEventListener('click', () => d.close('ok'));
  d.el.querySelector('#help-ok').focus();
}

function showRefundPolicy() {
  return messageBox({
    icon: 'info',
    title: 'Refund Policy',
    message: [
      'Refunds are issued to the original card on file only.',
      'Every refund requires: a reason code, a case number in the format CS-nnnnnn, an internal note of at least 15 characters, and confirmation that the customer’s identity was verified.',
      `Refunds over ${money(SUPERVISOR_THRESHOLD)}, and any refund for a customer on the refund watchlist, also require the supervisor authorization code. The current code is published in the Message of the Day (Tools > Message of the Day).`,
      'Refunds cannot be issued for suspended accounts, orders with an open chargeback, or uncaptured payments.',
    ],
  });
}

function showAbout() {
  const d = openDialog({
    title: 'About OrderDesk',
    width: 420,
    html: `<div class="msg">${ICON.flower(48)}<div class="msg-text">
        <p><b>${esc(APP)}</b><br>Version 4.0 (Build 1381: Service Pack 2)<br>Copyright © 1996–${DATA_NOW.getFullYear()} ${esc(COMPANY)}</p>
        <p>This product is licensed to:<br>${esc(COMPANY)} — Customer Care<br>Hobbiton, The Shire</p>
        <p class="muted">${esc(COMPANY)} was founded in the Second Age by Fimbrethil and associates. The founders’ current whereabouts are unknown. If you have any information, please contact Treebeard, Fangorn Forest.</p>
        <hr class="etched">
        <p class="muted">Physical memory available to OrderDesk: 65,024 KB<br>Modules: Customer Care, Orders, Fulfillment, Payments<br>Not licensed: Reporting, Store Credit</p>
      </div></div>
      <div class="button-row end"><button type="button" class="default" id="about-ok">OK</button></div>`,
  });
  d.el.querySelector('#about-ok').addEventListener('click', () => d.close('ok'));
  d.el.querySelector('#about-ok').focus();
}

function showShutdown() {
  closePopups();
  const d = openDialog({
    title: 'Shut Down Workstation',
    width: 400,
    html: `<div class="msg">${ICON.shutdown(32)}<div class="msg-text">
        <p>Are you sure you want to:</p>
        <label class="opt block"><input type="radio" name="sd" value="shutdown" checked><span>Shut down the workstation?</span></label>
        <label class="opt block"><input type="radio" name="sd" value="restart"><span>Restart the workstation?</span></label>
        <label class="opt block"><input type="radio" name="sd" value="logoff"><span>Close all programs and log on as a different user?</span></label>
      </div></div>
      <div class="button-row"><button type="button" class="default" id="sd-yes">Yes</button><button type="button" id="sd-no">No</button><button type="button" disabled>Help</button></div>`,
  });
  d.el.querySelector('#sd-no').addEventListener('click', () => d.close('no'));
  d.el.querySelector('#sd-yes').addEventListener('click', () => {
    const choice = d.el.querySelector('input[name="sd"]:checked').value;
    d.close('yes');
    if (choice === 'shutdown') {
      clearSession();
      history.replaceState(null, '', location.pathname);
      app.innerHTML = `<div class="shutdown-screen"><div>It is now safe to turn off your computer.<br><button type="button" id="restart-btn">Restart</button></div></div>`;
      document.getElementById('restart-btn').addEventListener('click', () => render());
    } else {
      logOff();
    }
  });
  d.el.querySelector('#sd-yes').focus();
}

// ---------------------------------------------------------------------------
// Logon
// ---------------------------------------------------------------------------

function renderLogon() {
  document.title = `Logon - ${APP}`;
  app.innerHTML = `<div class="logon-screen">
    <div class="logon-wrap">
      <div class="window dialog logon" role="dialog" aria-labelledby="logon-title">
        <div class="titlebar"><span class="title-text" id="logon-title">Logon Information</span>
          <div class="title-buttons"><button type="button" data-action="logon-help" aria-label="Help" title="Help">${GLYPH.help}</button></div>
        </div>
        <div class="logon-banner">${ICON.flower(48)}<div class="brand">${esc(COMPANY)}<small>GARDENERS SINCE THE SECOND AGE · ORDERDESK WORKSTATION</small></div></div>
        <form id="logon-form" class="logon-body" novalidate>
          <div class="logon-key">${ICON.key(32)}<p>Enter a user name and password that is valid for this system.</p></div>
          <div class="form-grid logon-grid">
            <label for="logon-user"><u>U</u>ser name:</label><input id="logon-user" name="username" type="text" autocomplete="username" spellcheck="false">
            <label for="logon-pass"><u>P</u>assword:</label><input id="logon-pass" name="password" type="password" autocomplete="current-password">
            <label for="logon-domain"><u>D</u>omain:</label>
            <select id="logon-domain" name="domain"><option>ENTWIFE</option><option>ENTWIFE-BREE</option><option>HOBBITON-01 (this computer)</option></select>
          </div>
          <div class="button-row end">
            <button type="submit" class="default" id="logon-ok">OK</button>
            <button type="button" id="logon-cancel">Cancel</button>
            <button type="button" data-action="logon-help">Help</button>
            <button type="button" data-action="logon-shutdown">Shut Down...</button>
          </div>
        </form>
      </div>
      <div class="legal-strip">This system is for the use of authorized ${esc(COMPANY)} staff only. Activity is logged. Ents: please do not ask staff where the founders are.</div>
    </div>
  </div>`;
  const form = document.getElementById('logon-form');
  const user = form.querySelector('#logon-user');
  const pass = form.querySelector('#logon-pass');
  form.querySelector('#logon-cancel').addEventListener('click', () => {
    user.value = '';
    pass.value = '';
    user.focus();
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (user.value.trim().toLowerCase() !== VALID_USER || pass.value !== VALID_PASS) {
      await messageBox({
        icon: 'error',
        title: 'Logon Message',
        message: [
          'The system could not log you on. Make sure your User name and domain are correct, then type your password again.',
          'Letters in passwords must be typed using the correct case.',
        ],
      });
      pass.value = '';
      pass.focus();
      return;
    }
    const domain = selectedDomain();
    saveLoginToBrowser(user.value.trim(), pass.value, domain);
    completeLogon(VALID_USER, domain);
  });
  user.focus();
}

const selectedDomain = () => document.getElementById('logon-domain')?.value.split(' ')[0] || DOMAIN_DEFAULT;

async function completeLogon(user, domain) {
  const d = openDialog({
    title: 'Logon',
    className: 'msgbox',
    closable: false,
    html: `<div class="msg">${ICON.computer(32)}<div class="msg-text"><p>Loading your personal settings...</p></div></div>`,
  });
  await sleep(700);
  d.close();
  store.set(KEYS.session, { user, domain, at: new Date().toISOString() });
  render();
  if (getPrefs().motd) showMotd();
}

// The page never navigates after logon, so ask the browser's password manager to save the
// login explicitly where the Credential Management API exists (Chrome, Edge). Other browsers
// detect the submitted form themselves, or not at all.
function saveLoginToBrowser(id, password, domain) {
  if (!window.PasswordCredential || !navigator.credentials) return;
  try {
    navigator.credentials.store(new PasswordCredential({ id, password, name: `${id}@${domain}` })).catch(() => {});
  } catch {
    /* not available in this context */
  }
}

function logOff() {
  clearSession();
  state.minimized = false;
  state.sel = {};
  history.replaceState(null, '', location.pathname);
  render();
}

actions['logon-help'] = async () => {
  const a = await messageBox({
    icon: 'info',
    title: 'Logon Help',
    message: [
      'If you have forgotten your password, contact the Help Desk at ext. 4357.',
      'Passwords expire every 30 days.',
      'No account? Choose Guest Sign In to enter without a user name or password. Speak, friend, and enter.',
    ],
    buttons: ['OK', 'Guest Sign In'],
    cancelValue: 'OK',
  });
  if (a === 'Guest Sign In' && !getSession()) completeLogon(GUEST_USER, selectedDomain());
};
actions['logon-shutdown'] = () =>
  messageBox({ icon: 'error', title: 'Shut Down', message: 'You do not have permission to shut down this workstation before logging on.' });

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function randomCode(n) {
  const cs = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const buf = new Uint32Array(n);
  crypto.getRandomValues(buf);
  return Array.from(buf, (x) => cs[x % cs.length]).join('');
}

function copyText(text) {
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
  } else fallbackCopy(text);
}
function fallbackCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
  } catch {
    /* ignore */
  }
  ta.remove();
}

// ---------------------------------------------------------------------------
// List view selection + keyboard
// ---------------------------------------------------------------------------

function selectRow(tr, focus = true) {
  const lv = tr.closest('.listview');
  const id = lv.dataset.list;
  lv.querySelectorAll('tbody tr.selected').forEach((r) => {
    r.classList.remove('selected');
    r.setAttribute('aria-selected', 'false');
    r.tabIndex = -1;
  });
  tr.classList.add('selected');
  tr.setAttribute('aria-selected', 'true');
  tr.tabIndex = 0;
  state.sel[id] = tr.dataset.row;
  document.querySelectorAll(`[data-requires="${id}"]`).forEach((b) => (b.disabled = false));
  if (focus) tr.focus({ preventScroll: true });
}

function openRow(tr) {
  const lv = tr.closest('.listview');
  const act = lv?.dataset.open;
  if (act && actions[act]) actions[act](tr);
}

// ---------------------------------------------------------------------------
// Global event wiring
// ---------------------------------------------------------------------------

document.addEventListener('click', (e) => {
  const menuBtn = e.target.closest('.menubar [data-menu]');
  if (menuBtn) {
    if (openMenu?.key === menuBtn.dataset.menu) closePopups();
    else showMenu(menuBtn.dataset.menu, menuBtn);
    return;
  }
  const tr = e.target.closest('.listview tbody tr[data-row]');
  if (tr) selectRow(tr);

  const el = e.target.closest('[data-action]');
  if (el && !el.disabled) {
    const inPopup = el.closest('.menu, .start-menu');
    if (inPopup) closePopups();
    const fn = actions[el.dataset.action];
    if (fn) {
      e.preventDefault();
      fn(el, e);
    }
    return;
  }
  if (openMenu && !e.target.closest('.menu, .start-menu, .start')) closePopups();
});

document.addEventListener('mouseover', (e) => {
  if (!openMenu || openMenu.key === 'start') return;
  const btn = e.target.closest('.menubar [data-menu]');
  if (btn && btn.dataset.menu !== openMenu.key) showMenu(btn.dataset.menu, btn);
});

document.addEventListener('dblclick', (e) => {
  const tr = e.target.closest('.listview tbody tr[data-row]');
  if (tr) {
    selectRow(tr);
    openRow(tr);
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (openMenu) {
      closePopups();
      return;
    }
    const top = dialogs[dialogs.length - 1];
    if (top && top.cancelValue !== null && top.el.querySelector('[data-dlg-close]')) {
      e.preventDefault();
      top.close(top.cancelValue);
    }
    return;
  }
  if (e.key === 'F1' && getSession()) {
    e.preventDefault();
    showHelp();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o' && getSession() && !dialogs.length) {
    e.preventDefault();
    openOrderDialog();
    return;
  }
  const tr = e.target.closest?.('.listview tbody tr[data-row]');
  if (tr) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = e.key === 'ArrowDown' ? tr.nextElementSibling : tr.previousElementSibling;
      if (next?.dataset.row) {
        selectRow(next);
        next.scrollIntoView({ block: 'nearest' });
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      selectRow(tr);
      openRow(tr);
    } else if (e.key === ' ') {
      e.preventDefault();
      selectRow(tr);
    }
  }
});

// Keep the menu bar's dropdowns aligned if the window resizes.
window.addEventListener('resize', () => closePopups());
window.addEventListener('hashchange', render);
// The session is shared across tabs: follow a logon or logoff made in another one.
window.addEventListener('storage', (e) => {
  if (e.key === KEYS.session && !e.newValue !== !e.oldValue) render();
});

setInterval(() => {
  const c = document.getElementById('clock');
  if (c) c.textContent = fmtTime(new Date());
}, 15000);

render();
