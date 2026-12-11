/*
 * Entwife OrderDesk: sample data.
 * Everything here is fake and Lord of the Rings flavored: customers, recipients, carriers, products,
 * cards, phone numbers and tracking numbers are all invented.
 *
 * Orders are generated deterministically (seeded per customer), so order numbers, names, items,
 * statuses and amounts are identical on every load. Dates are not frozen: the whole timeline is
 * anchored to the moment the page loads, so "delivered yesterday" stays yesterday and delayed
 * orders always show a revised estimate two weeks from today.
 */

// ---------------------------------------------------------------------------
// Seeded randomness
// ---------------------------------------------------------------------------

function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRng(seed) {
  const r = mulberry32(hashStr(seed));
  return {
    int: (a, b) => a + Math.floor(r() * (b - a + 1)),
    pick: (arr) => arr[Math.floor(r() * arr.length)],
    chance: (p) => r() < p,
    digits: (n) => Array.from({ length: n }, () => Math.floor(r() * 10)).join(''),
    alnum: (n) => {
      const cs = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
      return Array.from({ length: n }, () => cs[Math.floor(r() * cs.length)]).join('');
    },
    weighted: (entries) => {
      const total = entries.reduce((s, [, w]) => s + w, 0);
      let x = r() * total;
      for (const [v, w] of entries) if ((x -= w) < 0) return v;
      return entries[entries.length - 1][0];
    },
  };
}

// ---------------------------------------------------------------------------
// Dates (local time). Random draws never depend on the date, so the data only
// shifts in time; it never changes shape.
// ---------------------------------------------------------------------------

const pad2 = (n) => String(n).padStart(2, '0');

function at(base, days = 0, h = null, m = 0) {
  const d = new Date(base.getTime());
  d.setDate(d.getDate() + days);
  if (h !== null) d.setHours(h, m, 0, 0);
  return d;
}
const addMin = (d, mins) => new Date(d.getTime() + mins * 60000);

function nextBusinessDay(d) {
  let n = at(d, 1, 9, 0);
  while (n.getDay() === 0 || n.getDay() === 6) n = at(n, 1, 9, 0);
  return n;
}
const shortDay = (d) => `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}/${d.getFullYear()}`;

/** The moment the sample data is "as of": page load, to the minute. Nothing in the data happens after it. */
export const DATA_NOW = (() => {
  const t = globalThis.__ORDERDESK_NOW__ ? new Date(globalThis.__ORDERDESK_NOW__) : new Date();
  t.setSeconds(0, 0);
  return t;
})();
const TODAY = at(DATA_NOW, 0, 0, 0);

/**
 * Relative dates used in the specs below:
 *   '-3d 09:30'  three days before today, at 9:30 AM
 *   '+6d'        six days after today
 *   '-200m'      200 minutes before now (for things that happened "earlier today")
 */
function when(s) {
  const mins = /^([+-]\d+)m$/.exec(s);
  if (mins) return addMin(DATA_NOW, Number(mins[1]));
  const d = /^([+-]\d+)d(?:\s+(\d{1,2}):(\d{2}))?$/.exec(s);
  if (!d) throw new Error(`Bad relative date: ${s}`);
  return at(TODAY, Number(d[1]), d[2] ? Number(d[2]) : 0, d[3] ? Number(d[3]) : 0);
}
const isMinutes = (s) => /m$/.test(s);

/** Card expiry (MM/YY), `months` from now. Negative means already expired. */
function expIn(months) {
  const d = new Date(DATA_NOW.getFullYear(), DATA_NOW.getMonth() + months, 1);
  return `${pad2(d.getMonth() + 1)}/${String(d.getFullYear()).slice(2)}`;
}

/** An estimate for an order that is still moving should never be in the past. */
const notPast = (d) => (d && d < DATA_NOW ? at(DATA_NOW, 0, DATA_NOW.getHours() + 2, 0) : d);

// ---------------------------------------------------------------------------
// Reference tables
// ---------------------------------------------------------------------------

export const REGIONS = {
  SH: 'The Shire',
  BK: 'Buckland',
  BR: 'Bree-land',
  OF: 'Old Forest',
  RV: 'Rivendell',
  LO: 'Lothlórien',
  MK: 'Woodland Realm',
  ER: 'Erebor & Dale',
  RH: 'Rohan',
  FA: 'Fangorn Forest',
  GN: 'Gondor',
  IT: 'Ithilien',
  IS: 'Isengard',
  MM: 'Misty Mountains',
  BL: 'The Brown Lands',
  MO: 'Mordor (not serviced)',
};

const TAX = { SH: 0.05, BK: 0.05, BR: 0.07, OF: 0, RV: 0, LO: 0, MK: 0.04, ER: 0.08, RH: 0.06, FA: 0, GN: 0.0825, IT: 0.0825, IS: 0.1, MM: 0, BL: 0, MO: 0 };
const TRANSIT_DAYS = { BR: 1, OF: 1, RV: 2, IS: 2, RH: 2, LO: 2, FA: 3, MM: 3, MK: 3, ER: 3, GN: 3, IT: 3, BL: 5, MO: 9 };
const DEST_FACILITY = {
  BR: 'Bree, BR', OF: 'Bree, BR', RV: 'Imladris Depot, RV', IS: 'Isengard Gate, IS', RH: 'Edoras, RH',
  LO: 'Caras Galadhon, LO', MK: 'Esgaroth, MK', ER: 'Dale, ER', GN: 'Minas Tirith, GN', IT: 'Osgiliath, IT',
  FA: 'Derndingle, FA', MM: 'High Pass Depot, MM', BL: 'Sarn Gebir Landing, BL', MO: 'Osgiliath, IT',
};
const SECOND_HUB = {
  MK: 'Imladris Depot, RV', ER: 'Imladris Depot, RV', GN: 'Edoras, RH', IT: 'Edoras, RH', FA: 'Edoras, RH',
  MM: 'Imladris Depot, RV', BL: 'Caras Galadhon, LO', MO: 'Edoras, RH',
};

export const FULFILLMENT_STATUS = {
  Processing: { code: 'PRC', dot: 'yellow' },
  Scheduled: { code: 'SCH', dot: 'yellow' },
  'In Transit': { code: 'INT', dot: 'blue' },
  'Out for Delivery': { code: 'OFD', dot: 'teal' },
  Delivered: { code: 'DLV', dot: 'green' },
  Delayed: { code: 'DLY', dot: 'orange' },
  'Delivery Exception': { code: 'EXC', dot: 'red' },
  'Returned to Sender': { code: 'RTS', dot: 'purple' },
  'On Hold': { code: 'HLD', dot: 'red' },
  Cancelled: { code: 'CXL', dot: 'gray' },
};

export const PAYMENT_STATUS = {
  Authorized: { code: 'AUT', dot: 'yellow' },
  Captured: { code: 'CAP', dot: 'green' },
  'Partially Refunded': { code: 'PRF', dot: 'yellow' },
  Refunded: { code: 'RFD', dot: 'gray' },
  Chargeback: { code: 'CBK', dot: 'red' },
};

export const REFUND_REASONS = {
  R01: 'Damaged in transit',
  R02: 'Late delivery',
  R03: 'Wrong item delivered',
  R04: 'Quality complaint (wilted / poor condition)',
  R05: 'Order not delivered',
  R06: 'Duplicate order',
  R07: 'Customer cancellation',
  R08: 'Pricing adjustment / promotion not applied',
  R99: 'Other (explain in note)',
};

export const SERVICES = {
  fleet: {
    code: 'BPF',
    carrier: 'Bill the Pony Fleet',
    short: 'Pony Fleet',
    service: 'Same-Day Pony Cart (Shire & Buckland)',
    fee: 1499,
    steps: ['Received', 'In Design', 'Ready', 'Out for Delivery', 'Delivered'],
  },
  swift: {
    code: 'SFX',
    carrier: 'Shadowfax Express',
    short: 'Shadowfax',
    service: 'Shadowfax Express (Chilled)',
    fee: 1999,
    pace: 1,
    steps: ['Label Created', 'Picked Up', 'In Transit', 'Out for Delivery', 'Delivered'],
  },
  ent: {
    code: 'ENT',
    carrier: 'Entwash Freight',
    short: 'Entwash',
    service: 'Ent-Speed Economy ("Do not be hasty")',
    fee: 499,
    pace: 4,
    steps: ['Label Created', 'Picked Up', 'Deliberating', 'Out for Delivery', 'Delivered'],
  },
};

export const PRODUCTS = {
  'EF-RSE-12': { name: 'Evenstar Dozen Red Roses', price: 7900 },
  'EF-RSE-24': { name: 'Two Dozen Long-Stem Roses of Gondor', price: 13900 },
  'EF-PNY-01': { name: 'Prancing Peony Bouquet', price: 9400 },
  'EF-TUL-20': { name: 'Tuckborough Tulip Bundle (20 stems)', price: 5800 },
  'EF-RNC-01': { name: 'Rivendell Ranunculus & Eucalyptus', price: 7200 },
  'EF-ORC-02': { name: 'Orchid, Double Stem (no relation to Orcs)', price: 8900 },
  'EF-SUN-01': { name: 'Rohirrim Sunflower Bouquet', price: 5400 },
  'EF-HYD-01': { name: 'Misty Mountain Hydrangea Cloud', price: 8600 },
  'EF-WLD-01': { name: 'Old Forest Wildflower Jar', price: 4600 },
  'EF-ELN-01': { name: 'Golden Elanor Posy', price: 6200 },
  'EF-ATH-01': { name: 'Kingsfoil Get-Well Bundle', price: 4800 },
  'EF-SIM-01': { name: 'Simbelmynë Memorial Wreath', price: 16500 },
  'EF-WHT-01': { name: 'White Tree of Gondor Basket (Lily & Rose)', price: 11200 },
  'EF-WTL-01': { name: 'River-daughter Water-Lily Bowl', price: 7600 },
  'EF-LBY-01': { name: 'Common Room Arrangement (Large)', price: 14500 },
  'EF-ORB-01': { name: 'Orchard Blossom & Fruit Basket', price: 9800 },
  'EF-ROW-01': { name: 'Rowan Berry Wreath', price: 6800 },
  'EF-RNG-01': { name: 'Precious Gold-Band Bouquet', price: 9900 },
  'AD-VAS-01': { name: 'Mirrormere Glass Vase', price: 2400 },
  'AD-CHC-12': { name: 'Second Breakfast Truffles (12 pc)', price: 2200 },
  'AD-CRD-01': { name: 'Letterpress Card (Elvish script)', price: 600 },
  'AD-BAL-HB': { name: 'Balloon, "Happy Eleventy-First!"', price: 900 },
  'AD-CDL-01': { name: 'Candle, "Light of Eärendil" (Fig & Cedar)', price: 2800 },
  'AD-PIP-01': { name: 'Pipe-weed Sampler Tin (Old Toby)', price: 1600 },
  'AD-SEED-01': { name: 'Garden Soil & Seed Box (Lórien)', price: 1200 },
  'AD-RIB-GD': { name: 'Gold Ribbon Upgrade (three strands)', price: 500 },
  'AD-FSH-01': { name: 'Fresh Fish Add-on (raw, wriggling)', price: 800 },
};

const OCCASIONS = {
  Birthday: {
    main: ['EF-SUN-01', 'EF-TUL-20', 'EF-RNC-01', 'EF-WLD-01', 'EF-HYD-01', 'EF-ELN-01'],
    addons: ['AD-BAL-HB', 'AD-CHC-12', 'AD-CRD-01', 'AD-VAS-01', 'AD-PIP-01'],
    messages: [
      'Happy birthday, {to}! Wishing you a year as bright as these. Love, {from}',
      'Happy birthday! Save me a seat at the party. — {from}',
      'Another year older and not a day wiser. Happy birthday, {to}! — {from}',
    ],
  },
  Anniversary: {
    main: ['EF-RSE-12', 'EF-RSE-24', 'EF-PNY-01'],
    addons: ['AD-CHC-12', 'AD-VAS-01', 'AD-CDL-01', 'AD-CRD-01'],
    messages: [
      'Happy anniversary, {to}. Every year better than the last. All my love, {from}',
      'To many more years together. — {from}',
    ],
  },
  Sympathy: {
    main: ['EF-SIM-01', 'EF-WHT-01', 'EF-HYD-01'],
    addons: ['AD-CRD-01', 'AD-CDL-01'],
    messages: [
      'With deepest sympathy. Thinking of you and your family. — {from}',
      'Holding you close in our thoughts. With love, {from}',
    ],
  },
  'Thank You': {
    main: ['EF-RNC-01', 'EF-ORC-02', 'EF-WLD-01', 'EF-ELN-01'],
    addons: ['AD-CRD-01', 'AD-CHC-12', 'AD-PIP-01'],
    messages: [
      'Thank you for everything, {to}. You made it look easy. — {from}',
      'A small thank-you for a very large favor. — {from}',
    ],
  },
  'Get Well': {
    main: ['EF-ATH-01', 'EF-SUN-01', 'EF-TUL-20', 'EF-ORC-02'],
    addons: ['AD-CRD-01', 'AD-CHC-12'],
    messages: [
      'Feel better soon, {to}! Sending sunshine your way. — {from}',
      'Rest up and get well. Second breakfast is not the same without you. — {from}',
    ],
  },
  'Just Because': {
    main: ['EF-PNY-01', 'EF-RNC-01', 'EF-TUL-20', 'EF-WLD-01', 'EF-ELN-01'],
    addons: ['AD-VAS-01', 'AD-CHC-12', 'AD-CDL-01', 'AD-SEED-01'],
    messages: ['No reason. Just thinking of you. — {from}', 'Saw these and thought of you. — {from}'],
  },
  Congratulations: {
    main: ['EF-ORC-02', 'EF-SUN-01', 'EF-RSE-12'],
    addons: ['AD-CHC-12', 'AD-CRD-01'],
    messages: ['Congratulations, {to}! Well deserved. — {from}', 'You did it! So proud of you. — {from}'],
  },
  'Standing Order': {
    main: ['EF-LBY-01'],
    addons: [],
    messages: ['Standing weekly arrangement — front bar and common room.'],
  },
};

const OCCASION_WEIGHTS = [
  ['Birthday', 4], ['Just Because', 2], ['Thank You', 2], ['Anniversary', 1],
  ['Get Well', 1], ['Sympathy', 1], ['Congratulations', 1],
];

// Address book for everyone who sends or receives flowers.
const ADDR = {
  'Frodo Baggins': { call: 'Frodo', street: 'Bag End, Bagshot Row', town: 'Hobbiton', region: 'SH', postcode: 'HB1 1BE', phone: '(744) 555-0101' },
  'Samwise Gamgee': { call: 'Sam', street: '3 Bagshot Row', town: 'Hobbiton', region: 'SH', postcode: 'HB1 3BR', phone: '(744) 555-0103' },
  'Hamfast Gamgee': { call: 'Gaffer', street: '3 Bagshot Row', town: 'Hobbiton', region: 'SH', postcode: 'HB1 3BR', phone: '(744) 555-0104' },
  'Rosie Cotton': { call: 'Rosie', street: 'Cotton Farm, South Lane', town: 'Bywater', region: 'SH', postcode: 'BW2 7SL', phone: '(744) 555-0122' },
  'Meriadoc Brandybuck': { call: 'Merry', street: 'Brandy Hall', town: 'Bucklebury', region: 'BK', postcode: 'BK1 1BH', phone: '(745) 555-0111' },
  'Esmeralda Brandybuck': { call: 'Esmeralda', street: 'Brandy Hall', town: 'Bucklebury', region: 'BK', postcode: 'BK1 1BH', phone: '(745) 555-0112' },
  'Peregrin Took': { call: 'Pippin', street: 'Great Smials', town: 'Tuckborough', region: 'SH', postcode: 'TB4 1GS', phone: '(744) 555-0131' },
  'Paladin Took': { call: 'Paladin', street: 'Great Smials', town: 'Tuckborough', region: 'SH', postcode: 'TB4 1GS', phone: '(744) 555-0132' },
  'Fredegar Bolger': { call: 'Fatty', street: 'The House at Crickhollow', town: 'Crickhollow', region: 'BK', postcode: 'BK3 2CH', phone: '(745) 555-0141' },
  'Farmer Maggot': { call: 'Maggot', street: 'Bamfurlong Farm', town: 'The Marish', region: 'SH', postcode: 'MR6 2BF', phone: '(744) 555-0150' },
  'Mrs. Maggot': { call: 'Mrs. Maggot', street: 'Bamfurlong Farm', town: 'The Marish', region: 'SH', postcode: 'MR6 2BF', phone: '(744) 555-0151' },
  'Lobelia Sackville-Baggins': { call: 'Lobelia', street: 'Sackville House, 1 Hill Rd', town: 'Hardbottle', region: 'SH', postcode: 'HD9 1SV', phone: '(744) 555-0166' },
  'Bilbo Baggins': { call: 'Bilbo', street: 'The Last Homely House', town: 'Rivendell', region: 'RV', postcode: 'IM1 1LH', phone: '(701) 555-0109' },
  'Elrond Half-elven': { call: 'Elrond', street: 'The Last Homely House', town: 'Rivendell', region: 'RV', postcode: 'IM1 1LH', phone: '(701) 555-0100' },
  'Arwen Undómiel': { call: 'Arwen', street: 'The Citadel, Seventh Circle', town: 'Minas Tirith', region: 'GN', postcode: 'MT7 1WT', phone: '(706) 555-0102' },
  'Aragorn Elessar': { call: 'Aragorn', street: 'The Citadel, Seventh Circle', town: 'Minas Tirith', region: 'GN', postcode: 'MT7 1WT', phone: '(706) 555-0101' },
  Boromir: { call: 'Boromir', street: 'The White Tower, Seventh Circle', town: 'Minas Tirith', region: 'GN', postcode: 'MT7 2WT', phone: '(706) 555-0103' },
  Beregond: { call: 'Beregond', street: 'Guard of the Citadel, Barracks 3', town: 'Minas Tirith', region: 'GN', postcode: 'MT6 3GC', phone: '(706) 555-0144' },
  Ioreth: { call: 'Ioreth', company: 'Houses of Healing', street: 'Sixth Circle', town: 'Minas Tirith', region: 'GN', postcode: 'MT6 1HH', phone: '(706) 555-0160' },
  'Imrahil of Dol Amroth': { call: 'Imrahil', street: 'Castle of Dol Amroth', town: 'Dol Amroth', region: 'GN', postcode: 'DA1 1SW', phone: '(706) 555-0170' },
  Faramir: { call: 'Faramir', street: 'The White House, Emyn Arnen', town: 'Emyn Arnen', region: 'IT', postcode: 'EA2 1WH', phone: '(707) 555-0120' },
  'Éowyn': { call: 'Éowyn', street: 'The White House, Emyn Arnen', town: 'Emyn Arnen', region: 'IT', postcode: 'EA2 1WH', phone: '(707) 555-0121' },
  'Théoden': { call: 'Théoden', street: 'Meduseld', town: 'Edoras', region: 'RH', postcode: 'ED1 1MD', phone: '(705) 555-0100' },
  'Éomer': { call: 'Éomer', street: 'Meduseld', town: 'Edoras', region: 'RH', postcode: 'ED1 1MD', phone: '(705) 555-0110' },
  'Gimli son of Glóin': { call: 'Gimli', street: 'The Glittering Caves', town: 'Aglarond', region: 'RH', postcode: 'AG3 9GC', phone: '(705) 555-0188' },
  'Glóin': { call: 'Glóin', street: 'Halls of Erebor', town: 'Erebor', region: 'ER', postcode: 'ER1 1LM', phone: '(704) 555-0130' },
  'Legolas Greenleaf': { call: 'Legolas', street: 'Thranduil’s Halls', town: 'Woodland Realm', region: 'MK', postcode: 'WR1 1TH', phone: '(703) 555-0105' },
  Thranduil: { call: 'Thranduil', street: 'Thranduil’s Halls', town: 'Woodland Realm', region: 'MK', postcode: 'WR1 1TH', phone: '(703) 555-0100' },
  'Radagast the Brown': { call: 'Radagast', street: 'Rhosgobel', town: 'Rhosgobel', region: 'MK', postcode: 'RG1 1BR', phone: '(703) 555-0150' },
  Galadriel: { call: 'Lady Galadriel', street: 'Caras Galadhon', town: 'Lothlórien', region: 'LO', postcode: 'LO1 1CG', phone: '(702) 555-0100' },
  Celeborn: { call: 'Celeborn', street: 'Caras Galadhon', town: 'Lothlórien', region: 'LO', postcode: 'LO1 1CG', phone: '(702) 555-0101' },
  'Barliman Butterbur': { call: 'Barliman', company: 'The Prancing Pony', street: 'Great East Road', town: 'Bree', region: 'BR', postcode: 'BR1 1PP', phone: '(746) 555-0119' },
  'Gandalf the Grey': { call: 'Gandalf', company: 'c/o The Prancing Pony', street: 'Great East Road', town: 'Bree', region: 'BR', postcode: 'BR1 1PP', phone: '(746) 555-0199' },
  'Tom Bombadil': { call: 'Tom', street: 'House of Tom Bombadil, Withywindle', town: 'Old Forest', region: 'OF', postcode: 'OF1 1WW', phone: '(747) 555-0111' },
  Goldberry: { call: 'Goldberry', street: 'House of Tom Bombadil, Withywindle', town: 'Old Forest', region: 'OF', postcode: 'OF1 1WW', phone: '(747) 555-0112' },
  Treebeard: { call: 'Treebeard', street: 'Wellinghall', town: 'Fangorn Forest', region: 'FA', postcode: 'FG1 1WH', phone: '(711) 555-0100' },
  Quickbeam: { call: 'Quickbeam', street: 'The Rowan Grove', town: 'Fangorn Forest', region: 'FA', postcode: 'FG2 4RW', phone: '(711) 555-0102' },
  Fimbrethil: { call: 'Fimbrethil', street: 'Last known: the Entwives’ Gardens', town: 'The Brown Lands', region: 'BL', postcode: 'BL0 0SA', phone: '(713) 555-0000' },
  Saruman: { call: 'Saruman', street: 'Orthanc, Ring of Isengard', town: 'Isengard', region: 'IS', postcode: 'IS1 1OR', phone: '(708) 555-0166' },
  'Gríma Wormtongue': { call: 'Gríma', street: 'Orthanc, Ring of Isengard', town: 'Isengard', region: 'IS', postcode: 'IS1 1OR', phone: '(708) 555-0167' },
  'Sméagol': { call: 'Sméagol', street: 'The Island, Underground Lake', town: 'Goblin-town (Lower Levels)', region: 'MM', postcode: 'MM9 1RG', phone: '(712) 555-0101' },
  Gollum: { call: 'Gollum', street: 'The Island, Underground Lake', town: 'Goblin-town (Lower Levels)', region: 'MM', postcode: 'MM9 1RG', phone: '(712) 555-0102' },
  'The Mouth of Sauron': { call: 'The Mouth', street: 'The Black Gate (Morannon)', town: 'Udûn', region: 'MO', postcode: 'MO2 1BG', phone: '(799) 555-0002' },
  Sauron: { call: 'Dark Lord', company: 'Barad-dûr', street: 'The Dark Tower, Top Floor', town: 'Gorgoroth', region: 'MO', postcode: 'MO1 1EYE', phone: '(799) 555-0001' },
};

const INSTRUCTIONS = [
  'Leave with whoever answers',
  'Round door — knock, do not ring',
  'Gate code 4512',
  'Do not leave unattended; perishable',
  'Side door by the garden',
  'Deliver after second breakfast (approx. 11 AM)',
  'Surprise — please do not call ahead',
  '',
  '',
];
const DESIGNERS = [
  ['Elanor G.', 'egamgee'], ['Holman G.', 'hgreenhand'], ['Lily C.', 'lcotton'], ['Daisy G.', 'dgamgee'], ['Marigold G.', 'mgamgee'],
];
const DRIVERS = ['Bob', 'Nob', 'Hob', 'Willie', 'Tolman'];
const PHONE_STAFF = ['hhayward', 'ncotton', 'mbracegirdle', 'wwhitfoot'];

const HOLD_FRAUD = {
  text: 'Order placed on hold — account flagged by RiskOps (case RK-20194)',
  user: 'riskops',
  notice: 'Account flagged for fraud review (RiskOps case RK-20194). Fulfillment suspended.',
};

// ---------------------------------------------------------------------------
// Customers. `orders` maps an index to overrides; orders without a `placed`
// date are generated 2-7 weeks before the previous one. Orders are re-sorted
// newest first afterwards. `tag` marks an order for the Training Scenarios page.
// ---------------------------------------------------------------------------

const CUSTOMER_SPECS = [
  {
    id: 'C-10231', name: 'Frodo Baggins', email: 'frodo.baggins@bagend.example', since: '2019-03-14',
    tier: 'GLD', count: 7, circle: ['Samwise Gamgee', 'Bilbo Baggins', 'Meriadoc Brandybuck', 'Peregrin Took', 'Rosie Cotton', 'Hamfast Gamgee'],
    cards: [
      { brand: 'Visa', last4: '4242', exp: 20 },
      { brand: 'American Express', last4: '0005', exp: 9 },
    ],
    notes: 'Frequently away on long trips. If no answer at Bag End, deliveries may be left with Samwise Gamgee at 3 Bagshot Row. Has asked that we never include rings in any arrangement.',
    orders: {
      0: {
        tag: 'ofd-local', placed: '-200m', status: 'Out for Delivery', occasion: 'Thank You', main: 'EF-ELN-01',
        addons: ['AD-PIP-01', 'AD-CRD-01'], card: 0, channel: 'Web', to: 'Samwise Gamgee',
        message: 'Sam — for everything, and for carrying more than your share. I could not have done it without you. Your friend, Frodo',
        instructions: 'If no answer, leave with Mr. Hamfast Gamgee (same address)',
      },
    },
  },
  {
    calls: { 'Hamfast Gamgee': 'Dad' }, id: 'C-10244', name: 'Samwise Gamgee', email: 'sam.gamgee@shiremail.example', since: '2020-04-06',
    tier: 'SLV', count: 7, partner: 'Rosie Cotton', circle: ['Rosie Cotton', 'Hamfast Gamgee', 'Frodo Baggins', 'Mrs. Maggot'],
    cards: [{ brand: 'Mastercard', last4: '4444', exp: 11 }],
    notes: 'Professional gardener; will notice heat-stressed stems. Very loyal. Prefers to be called "Sam". Will not let anyone else carry his order.',
    orders: {
      0: { tag: 'dlv-recent', placed: '-1d 10:41', status: 'Delivered', occasion: 'Just Because', to: 'Rosie Cotton' },
      2: {
        tag: 'partial-refund',
        refund: { amount: 2500, reason: 'R04', by: 'wwhitfoot', note: 'Customer identified heat-stressed stems on arrival (he would know). Partial credit approved.' },
      },
    },
  },
  {
    calls: { 'Esmeralda Brandybuck': 'Mum' }, id: 'C-10257', name: 'Meriadoc Brandybuck', email: 'merry@brandyhall.example', since: '2021-01-19',
    tier: 'SLV', count: 5, circle: ['Esmeralda Brandybuck', 'Peregrin Took', 'Frodo Baggins', 'Fredegar Bolger', 'Éowyn', 'Éomer'],
    cards: [{ brand: 'Visa', last4: '1881', exp: 26 }],
    notes: 'Goes by "Merry". Scheduled orders are often placed a day ahead.',
    orders: {
      0: { tag: 'dlv-today', placed: '-330m', status: 'Delivered', occasion: 'Thank You', to: 'Fredegar Bolger' },
      1: { placed: '-1d 16:20', status: 'Scheduled', requested: '+1d', occasion: 'Birthday', to: 'Esmeralda Brandybuck' },
    },
  },
  {
    calls: { 'Paladin Took': 'Dad' }, id: 'C-10262', name: 'Peregrin Took', email: 'pippin.took@greatsmials.example', since: '2021-02-02',
    tier: 'STD', count: 5, circle: ['Paladin Took', 'Meriadoc Brandybuck', 'Beregond', 'Frodo Baggins'],
    cards: [{ brand: 'Discover', last4: '1117', exp: 7 }],
    notes: 'Has placed duplicate orders by accident. Please read back phone orders before submitting. Internal nickname "Fool of a Took" is not to be used on calls.',
    orders: {
      0: {
        tag: 'dly-moria', placed: '-11d 09:10', status: 'Delayed', occasion: 'Thank You', to: 'Beregond', main: 'EF-ELN-01',
        message: 'Beregond — thanks for looking after me in the Citadel. Sorry about the palantír thing. — Pippin',
        delay: {
          reason: 'Package was dropped down a well in Moria during transit. It has been recovered and re-routed via the Gap of Rohan.',
          events: [
            ['-10d 18:30', 'Imladris Depot, RV', 'Rerouted east via Khazad-dûm: the High Pass is closed'],
            ['-8d 06:55', 'West-gate of Moria, MM', 'Arrived at the West-gate. Doors opened on the second try (password: "mellon").'],
            ['-8d 13:20', 'Chamber of Mazarbul, MM', 'A seasonal handler (a Took, no relation) dropped the package down a well. Recovery team dispatched.'],
            ['-7d 02:10', 'Chamber of Mazarbul, MM', 'Recovery suspended: drums heard in the deep. All staff evacuated.'],
            ['-3d 10:00', 'Imladris Depot, RV', 'Package recovered. Re-dispatched via the Gap of Rohan (the long way round).'],
          ],
        },
      },
      1: { tag: 'cxl-dup', placed: '-24d 20:14', status: 'Cancelled', occasion: 'Birthday', to: 'Meriadoc Brandybuck', main: 'EF-SUN-01', addons: ['AD-BAL-HB', 'AD-PIP-01'], channel: 'Mobile App' },
      2: { placed: '-24d 20:11', status: 'Delivered', occasion: 'Birthday', to: 'Meriadoc Brandybuck', main: 'EF-SUN-01', addons: ['AD-BAL-HB', 'AD-PIP-01'], channel: 'Mobile App', instructions: 'Surprise — please do not call ahead' },
    },
  },
  {
    id: 'C-10279', name: 'Bilbo Baggins', email: 'bilbo@rivendell.example', since: '2003-09-22',
    tier: 'GLD', count: 6, circle: ['Frodo Baggins', 'Elrond Half-elven', 'Arwen Undómiel', 'Glóin', 'Samwise Gamgee'],
    cards: [{ brand: 'Visa', last4: '3220', exp: 22 }],
    notes: 'Account moved from Bag End (Hobbiton) to Rivendell. Enjoys long conversations. Occasionally vanishes mid-call; please hold, he usually comes back.',
    orders: { 0: { tag: 'int', placed: '-1d 10:05', status: 'In Transit', occasion: 'Just Because', to: 'Arwen Undómiel' } },
  },
  {
    id: 'C-10283', name: 'Gandalf the Grey', email: 'mithrandir@istari.example', since: '2001-06-01',
    tier: 'STD', count: 4, circle: ['Frodo Baggins', 'Bilbo Baggins', 'Barliman Butterbur', 'Galadriel', 'Aragorn Elessar'],
    cards: [{ brand: 'American Express', last4: '8431', exp: 13 }],
    flags: ['NOADDR'],
    notes: 'No fixed address. Billing address is c/o The Prancing Pony, Bree. A wizard is never late; do not quote delivery windows to him, and do not ask about his age.',
    orders: {
      0: {
        tag: 'exc-noaddr', placed: '-2d 08:47', status: 'Delivery Exception', occasion: 'Congratulations', to: 'Gandalf the Grey', main: 'EF-ORC-02',
        message: 'For the common room, with thanks for the usual discretion. — G.',
        exception: 'Delivery attempted — recipient not at address. Innkeeper states he "comes and goes."',
      },
    },
  },
  {
    id: 'C-10298', name: 'Aragorn Elessar', email: 'elessar@citadel.example', since: '2018-03-25',
    tier: 'GLD', count: 6, partner: 'Arwen Undómiel', circle: ['Arwen Undómiel', 'Elrond Half-elven', 'Faramir', 'Imrahil of Dol Amroth', 'Frodo Baggins'],
    cards: [
      { brand: 'Visa', last4: '1959', exp: 30 },
      { brand: 'Mastercard', last4: '5100', exp: 1 },
    ],
    flags: ['VIP'],
    notes: 'Previously listed under the alias "Strider" (Bree account C-09912, merged 03/2018). VIP: route escalations to a supervisor.',
    orders: {
      0: { tag: 'ofd-vip', placed: '-3d 09:30', status: 'Out for Delivery', occasion: 'Anniversary', to: 'Arwen Undómiel', main: 'EF-RSE-24' },
      1: { tag: 'refund-over-100', placed: '-21d 18:30', status: 'Delivered', occasion: 'Anniversary', to: 'Arwen Undómiel', main: 'EF-RSE-24', addons: ['AD-CHC-12'], card: 0 },
    },
  },
  {
    id: 'C-10305', name: 'Arwen Undómiel', email: 'evenstar@citadel.example', since: '2018-05-01',
    tier: 'GLD', count: 4, partner: 'Aragorn Elessar', circle: ['Aragorn Elessar', 'Elrond Half-elven', 'Galadriel', 'Éowyn'],
    cards: [{ brand: 'Visa', last4: '0366', exp: 18 }],
    flags: ['VIP'],
    notes: '',
    orders: { 0: { placed: '-13d 11:02', status: 'Delivered' } },
  },
  {
    calls: { Thranduil: 'Father' }, id: 'C-10311', name: 'Legolas Greenleaf', email: 'legolas@woodlandrealm.example', since: '2019-11-11',
    tier: 'SLV', count: 4, circle: ['Gimli son of Glóin', 'Thranduil', 'Aragorn Elessar', 'Galadriel'],
    cards: [{ brand: 'Mastercard', last4: '9424', exp: 19 }],
    notes: 'Orders frequently for Gimli son of Glóin (Aglarond). Customer asks that we "spare no flowers from Mirkwood."',
    orders: { 0: { placed: '-1d 10:40', status: 'In Transit', occasion: 'Birthday', to: 'Thranduil' } },
  },
  {
    calls: { 'Glóin': 'Father' }, id: 'C-10326', name: 'Gimli son of Glóin', email: 'gimli@aglarond.example', since: '2019-12-02',
    tier: 'SLV', count: 5, circle: ['Galadriel', 'Galadriel', 'Galadriel', 'Legolas Greenleaf', 'Glóin'],
    cards: [{ brand: 'Discover', last4: '6011', exp: 12 }],
    notes: 'Standing preference: every arrangement for Lady Galadriel gets the Gold Ribbon Upgrade (three strands). Do not substitute silver.',
    orders: {
      0: {
        tag: 'dly-lorien', placed: '-9d 13:15', status: 'Delayed', occasion: 'Just Because', to: 'Galadriel', main: 'EF-ELN-01', addons: ['AD-RIB-GD'],
        message: 'My lady — three strands of gold, as before. With the deepest respect, Gimli',
        delay: {
          reason: 'Held at the Lórien border by the Marchwardens. Consignments sent by Dwarves require an escort.',
          events: [
            ['-6d 05:30', 'Nimrodel crossing, LO', 'Arrived at the Lórien border checkpoint'],
            ['-6d 09:15', 'Nimrodel crossing, LO', 'Held by the Marchwardens: consignments from Dwarves require an escort. Package has been blindfolded.'],
            ['-3d 16:40', 'Nimrodel crossing, LO', 'Escort request pending (Marchwarden Haldir unavailable)'],
          ],
        },
      },
    },
  },
  {
    id: 'C-10334', name: 'Faramir', email: 'faramir@ithilien.example', since: '2020-03-15',
    tier: 'SLV', count: 5, partner: 'Éowyn', circle: ['Éowyn', 'Beregond', 'Imrahil of Dol Amroth', 'Aragorn Elessar'],
    cards: [{ brand: 'Visa', last4: '6638', exp: 16 }],
    notes: 'Steward of Gondor, Prince of Ithilien. Billing and delivery share the Emyn Arnen address.',
    orders: {
      0: { placed: '-2d 19:48', status: 'Scheduled', requested: '+12d', occasion: 'Anniversary', to: 'Éowyn', main: 'EF-WHT-01', message: 'To the White Lady of Rohan, from the Steward who is still glad he waited. — F.' },
      1: {
        tag: 'exc-lost', placed: '-8d 10:30', status: 'Delivery Exception', occasion: 'Thank You', to: 'Imrahil of Dol Amroth',
        lost: {
          claim: 'CL-30019',
          summary: 'Package lost in transit. The courier followed a shortcut suggested by a local guide and was last scanned at the Stairs of Cirith Ungol. Carrier claim CL-30019 is open.',
          events: [
            ['-6d 11:20', 'Osgiliath, IT', 'Courier accepted a shortcut recommended by a local guide ("S.")'],
            ['-6d 19:05', 'Stairs of Cirith Ungol, MO', 'Last scan. Courier reports "a very large spider." Contact lost.'],
            ['-2d 09:00', 'Minas Tirith, GN', 'No scans for 4 days. Carrier claim CL-30019 opened; package presumed lost.'],
          ],
        },
      },
    },
  },
  {
    id: 'C-10347', name: 'Éowyn', email: 'eowyn@ithilien.example', since: '2020-03-15',
    tier: 'STD', count: 3, partner: 'Faramir', circle: ['Faramir', 'Éomer', 'Meriadoc Brandybuck'],
    cards: [{ brand: 'American Express', last4: '8042', exp: 15 }],
    notes: 'Same household as C-10334 (Faramir). Separate account and card. Not a man; do not address correspondence to "Sir."',
    orders: { 0: { placed: '-6d 16:20', status: 'Delivered', occasion: 'Thank You', to: 'Meriadoc Brandybuck' } },
  },
  {
    id: 'C-10352', name: 'Éomer', email: 'eomer@meduseld.example', since: '2020-08-08',
    tier: 'STD', count: 3, circle: ['Éowyn', 'Aragorn Elessar', 'Imrahil of Dol Amroth', 'Meriadoc Brandybuck'],
    cards: [{ brand: 'Mastercard', last4: '2223', exp: 21 }],
    notes: '',
    orders: { 0: { placed: '-1d 11:20', status: 'In Transit', occasion: 'Birthday', to: 'Éowyn' } },
  },
  {
    id: 'C-10368', name: 'Galadriel', email: 'galadriel@lorien.example', since: '2002-01-01',
    tier: 'GLD', count: 2, circle: ['Celeborn', 'Arwen Undómiel'],
    cards: [{ brand: 'American Express', last4: '1000', exp: 48 }],
    flags: ['VIP'],
    notes: 'VIP. Do not upsell. She already knows what you are going to say.',
    orders: { 0: { tag: 'dlv-old', placed: '-42d 07:05', status: 'Delivered', occasion: 'Just Because', to: 'Arwen Undómiel' } },
  },
  {
    id: 'C-10371', name: 'Elrond Half-elven', email: 'elrond@rivendell.example', since: '2002-02-14',
    tier: 'GLD', count: 3, circle: ['Arwen Undómiel', 'Bilbo Baggins', 'Galadriel', 'Celeborn'],
    cards: [{ brand: 'Visa', last4: '7710', exp: 31 }],
    flags: ['VIP'],
    notes: '',
    orders: {
      0: {
        tag: 'dly-dead', placed: '-10d 12:10', status: 'Delayed', occasion: 'Just Because', to: 'Arwen Undómiel',
        delay: {
          reason: 'The courier refused the route through the Paths of the Dead ("The way is shut"). Waiting for a courier to take the long road through Anórien.',
          events: [
            ['-7d 09:10', 'Edoras, RH', 'Anduin barge service suspended (Corsairs of Umbar). Rerouting overland.'],
            ['-6d 14:45', 'Dunharrow, RH', 'Courier refused the route through the Paths of the Dead ("The way is shut")'],
            ['-3d 11:30', 'Edoras, RH', 'Awaiting a courier willing to take the long road through Anórien'],
          ],
        },
      },
    },
  },
  {
    id: 'C-10385', name: 'Barliman Butterbur', email: 'barliman@prancingpony.example', since: '2016-07-04',
    tier: 'SLV', count: 7, circle: ['Barliman Butterbur'], business: 'The Prancing Pony',
    cards: [{ brand: 'Mastercard', last4: '8210', exp: -3 }],
    notes: 'Business account (The Prancing Pony). Weekly standing order for the common room. Card on file is EXPIRED — ask for an updated card on next contact. Customer frequently forgets things (letters especially).',
    occasionOverride: 'Standing Order',
    orders: { 0: { tag: 'expired-card', placed: '-1d 09:30', status: 'Out for Delivery' } },
  },
  {
    id: 'C-10392', name: 'Rosie Cotton', email: 'rosie.cotton@shiremail.example', since: '2021-05-30',
    tier: 'STD', count: 3, circle: ['Samwise Gamgee', 'Frodo Baggins', 'Mrs. Maggot'],
    cards: [{ brand: 'Visa', last4: '3005', exp: 14 }],
    notes: '',
    orders: {
      0: {
        tag: 'scheduled', placed: '-150m', status: 'Scheduled', requested: '+6d', occasion: 'Anniversary', to: 'Samwise Gamgee', main: 'EF-PNY-01',
        message: 'Sam — happy anniversary. The garden has never looked better, and neither have you. Love, Rosie',
      },
      1: { placed: '-8d 10:15', status: 'Delivered', to: 'Samwise Gamgee' },
    },
  },
  {
    id: 'C-10406', name: 'Lobelia Sackville-Baggins', email: 'lobelia.sb@hardbottle.example', since: '2017-10-12',
    tier: 'STD', count: 5, circle: ['Lobelia Sackville-Baggins'],
    cards: [{ brand: 'Discover', last4: '0009', exp: 14 }],
    flags: ['WATCH'],
    notes: 'REFUND WATCHLIST. Multiple refunds in the last 90 days. Supervisor approval required before issuing further refunds. Has asked twice whether we deliver to Bag End "for when it is vacant." Silver spoons are not an approved add-on.',
    orders: {
      0: {
        tag: 'rts-watch', placed: '-4d 09:55', status: 'Returned to Sender', occasion: 'Just Because', to: 'Frodo Baggins', main: 'EF-TUL-20',
        message: 'For Bag End. I trust it is being kept properly. — L. S-B.',
        rts: 'Delivery refused at the Bag End gate. Sign reads "No admittance except on party business."',
      },
      1: {
        tag: 'full-refund', occasion: 'Just Because',
        refund: { amount: 'full', reason: 'R04', by: 'mbracegirdle', note: 'Customer states the roses "looked at her funny." Full refund approved by supervisor to avoid escalation.' },
      },
      3: { occasion: 'Just Because', refund: { amount: 1499, reason: 'R02', by: 'hhayward', note: 'Delivered 40 minutes after the requested window. Delivery fee refunded.' } },
    },
  },
  {
    id: 'C-10413', name: 'Tom Bombadil', email: 'tom@oldforest.example', since: '2001-01-01',
    tier: 'STD', count: 4, partner: 'Goldberry', circle: ['Goldberry'],
    cards: [{ brand: 'Visa', last4: '5556', exp: 35 }],
    notes: 'Always orders for Goldberry. Pays promptly. Phone calls tend to turn into songs; allow extra handle time. The usual rules do not seem to apply to him.',
    mainOverride: 'EF-WTL-01',
    orders: { 0: { placed: '-11d 08:20', status: 'Delivered', occasion: 'Just Because' } },
  },
  {
    calls: { 'Mrs. Maggot': 'dear' }, id: 'C-10427', name: 'Farmer Maggot', email: 'f.maggot@bamfurlong.example', since: '2022-08-19',
    tier: 'STD', count: 3, partner: 'Mrs. Maggot', circle: ['Mrs. Maggot', 'Samwise Gamgee', 'Frodo Baggins'],
    cards: [{ brand: 'Mastercard', last4: '0505', exp: 10 }],
    flags: ['CALLAHEAD'],
    notes: 'Dogs on premises (Grip, Fang and Wolf). Drivers must call ahead before entering the farm. Has reported young hobbits taking mushrooms from his fields. Not our department.',
    orders: {
      0: {
        tag: 'exc-dogs', placed: '-300m', status: 'Delivery Exception', occasion: 'Anniversary', to: 'Mrs. Maggot', channel: 'Phone',
        instructions: 'CALL AHEAD — dogs on property',
        exception: 'Delivery attempted — driver unable to reach the door (dogs loose on property, no answer on call-ahead).',
      },
    },
  },
  {
    id: 'C-10434', name: 'Fredegar Bolger', email: 'fatty.bolger@crickhollow.example', since: '2023-03-03',
    tier: 'STD', count: 3, circle: ['Meriadoc Brandybuck', 'Frodo Baggins', 'Peregrin Took'],
    cards: [{ brand: 'Visa', last4: '9995', exp: 8 }],
    notes: '',
    orders: {
      0: { tag: 'processing', placed: '-50m', status: 'Processing', occasion: 'Thank You', to: 'Meriadoc Brandybuck' },
      1: { placed: '-16d 14:45', status: 'Delivered' },
    },
  },
  {
    id: 'C-10449', name: 'Saruman', email: 'saruman.white@orthanc.example', since: '2015-02-28',
    tier: 'STD', count: 3, circle: ['Gríma Wormtongue', 'Saruman'],
    cards: [{ brand: 'American Express', last4: '9999', exp: 17 }],
    flags: ['FRAUD'], accountStatus: 'Suspended',
    notes: 'ACCOUNT SUSPENDED pending fraud review (RiskOps case RK-20194). Chargeback filed on a prior order. Do not issue refunds or credits. Customer insists his name is "Saruman of Many Colours" and asked us to update it. Do not update.',
    orders: {
      0: { tag: 'hold-fraud', placed: '-2d 23:40', status: 'On Hold', occasion: 'Congratulations', to: 'Saruman', main: 'EF-RSE-24', addons: ['AD-CHC-12'], message: 'To myself. Well deserved. — S.' },
      1: { tag: 'chargeback', placed: '-45d 14:20', chargeback: true, occasion: 'Thank You', to: 'Gríma Wormtongue' },
    },
  },
  {
    id: 'C-10458', name: 'Treebeard', email: 'treebeard@fangorn.example', since: '2001-01-01',
    tier: 'SLV', count: 4, circle: ['Fimbrethil'],
    cards: [{ brand: 'Visa', last4: '1111', exp: 40 }],
    notes: 'Has been trying to reach Fimbrethil since the Second Age. Every delivery so far has come back "addressee unknown." Customer believes our company name is a sign. It is not. Average call length: four hours (he had not finished saying hello). Do not be hasty with him.',
    orders: {
      0: {
        tag: 'dly-ent', placed: '-26d 09:00', status: 'Delayed', service: 'ent', occasion: 'Just Because', to: 'Fimbrethil', main: 'EF-ORB-01', addons: ['AD-SEED-01'],
        message: 'Fimbrethil — the beeches are in leaf again and the orchard is ready. Come home when you can. — Fangorn',
        delay: {
          reason: 'Recipient address unverified (last confirmed in the Second Age). Entwash Freight is searching the Brown Lands. Do not be hasty.',
          events: [
            ['-24d 15:00', 'Derndingle, FA', 'Carrier called an Entmoot to discuss the route'],
            ['-21d 15:00', 'Derndingle, FA', 'Entmoot still in session. No decision yet ("we have only just finished saying good morning")'],
            ['-12d 08:30', 'Wellinghall, FA', 'Route agreed: east over the Anduin to the Brown Lands'],
            ['-5d 17:45', 'The Brown Lands, BL', 'Recipient address unverified (last confirmed in the Second Age). Carrier searching the area.'],
            ['-2d 10:20', 'The Brown Lands, BL', 'Search continues. Found a garden that may once have been hers. Hoom.'],
          ],
        },
      },
      1: {
        placed: '-110d 09:00', status: 'Returned to Sender', service: 'ent', occasion: 'Just Because', to: 'Fimbrethil', main: 'EF-ORB-01',
        message: 'Fimbrethil — still looking. The rowans miss you. — Fangorn',
        rts: 'Addressee unknown. No forwarding address on file (last update: Second Age).',
        refund: { amount: 'full', reason: 'R05', by: 'ncotton', note: 'Returned "addressee unknown." Refunded in full. Customer said he would try again in a little while (he means a century).' },
      },
      2: {
        placed: '-220d 09:00', status: 'Returned to Sender', service: 'ent', occasion: 'Just Because', to: 'Fimbrethil', main: 'EF-WLD-01',
        message: 'Fimbrethil — have you seen the Entwives? I mean, are you all right? — Fangorn',
        rts: 'Addressee unknown. The gardens at this address have been gone for an Age.',
        refund: { amount: 'full', reason: 'R05', by: 'hhayward', note: 'Returned again. Refunded. Customer was not hasty about it.' },
      },
      3: {
        tag: 'dlv-ent', placed: '-300d 09:00', status: 'Delivered', service: 'ent', occasion: 'Just Because', to: 'Quickbeam', main: 'EF-ROW-01',
        message: 'For the rowans, which are doing well again. — Treebeard',
      },
    },
  },
  {
    id: 'C-10462', name: 'Sméagol', email: 'smeagol@mistymountains.example', since: '2019-06-21',
    tier: 'STD', count: 3, circle: ['Gollum'],
    cards: [{ brand: 'Visa', last4: '0001', exp: 10 }],
    notes: 'Two names on this account: Sméagol (primary) and Gollum (authorized user). Only take orders from Sméagol. If the caller refers to himself as "we" or "us," ask which one is calling. Has asked repeatedly whether we stock "the Precious." We do not.',
    orders: {
      0: {
        tag: 'rts-refund-due', placed: '-7d 10:15', status: 'Returned to Sender', occasion: 'Just Because', to: 'Gollum', main: 'EF-RNG-01', addons: ['AD-FSH-01'],
        message: 'For us. Sméagol promised. — S.',
        rts: 'Delivery refused by the recipient (Gollum): "We hates it! Sméagol sent it, not us!" Courier reports being bitten.',
      },
      1: {
        placed: '-30d 21:40', status: 'Delivered', occasion: 'Birthday', to: 'Sméagol', main: 'EF-RNG-01', addons: ['AD-FSH-01'],
        message: 'Happy birthday to me. My birthday-present. — Sméagol',
      },
      2: {
        placed: '-31d 02:10', status: 'Cancelled', occasion: 'Birthday', to: 'Sméagol', main: 'EF-RNG-01', channel: 'Phone',
        cancel: {
          reason: 'R07', user: 'mbracegirdle', text: 'Order cancelled at customer request (after two un-cancellations)',
          note: 'Customer cancelled, un-cancelled, then cancelled again within six minutes. Final answer confirmed by both names on the account.',
        },
      },
    },
  },
  {
    calls: { Faramir: 'little brother' }, id: 'C-10470', name: 'Boromir', email: 'boromir@whitetower.example', since: '2018-02-14',
    tier: 'SLV', count: 4, circle: ['Faramir', 'Aragorn Elessar'],
    cards: [{ brand: 'Mastercard', last4: '1414', exp: 16 }],
    notes: 'Wants to carry his orders to Mordor personally. Advised that one does not simply walk into Mordor. Has asked twice whether he could "borrow" an item from another customer\'s order (Frodo Baggins). Declined both times.',
    orders: {
      0: {
        tag: 'dly-caradhras', placed: '-12d 09:40', status: 'Delayed', occasion: 'Birthday', to: 'Faramir', main: 'EF-SUN-01',
        delay: {
          reason: 'The Redhorn Pass (Caradhras) was closed by an unseasonal snowstorm. Rerouted via the Gap of Rohan.',
          events: [
            ['-11d 18:20', 'Imladris Depot, RV', 'Departed Imladris for the Redhorn Pass (Caradhras)'],
            ['-10d 23:50', 'Redhorn Pass, MM', 'Pass closed by heavy snow. Courier reports "a fell voice on the air." Turned back.'],
            ['-7d 12:00', 'Imladris Depot, RV', 'Returned to depot. Rerouting via the Gap of Rohan.'],
          ],
        },
      },
      1: {
        placed: '-35d 11:00', status: 'Delivered', occasion: 'Just Because', to: 'Frodo Baggins', main: 'EF-WLD-01',
        message: 'Frodo — sorry about Amon Hen. No hard feelings? — Boromir',
      },
    },
  },
  {
    id: 'C-10483', name: 'Théoden', email: 'theoden@meduseld.example', since: '2014-03-01',
    tier: 'GLD', count: 4, circle: ['Éowyn', 'Éomer', 'Meriadoc Brandybuck'],
    cards: [{ brand: 'American Express', last4: '3003', exp: 22 }],
    flags: ['VIP'],
    notes: 'Account delegate access for G. Wormtongue revoked after a security review. Orders placed by the delegate were cancelled. Customer reports feeling "much better, thank you" and has taken up riding again.',
    orders: {
      0: { placed: '-5d 14:00', status: 'Delivered', occasion: 'Thank You', to: 'Éowyn', main: 'EF-SUN-01' },
      1: {
        tag: 'cxl-delegate', placed: '-19d 10:00', status: 'Cancelled', occasion: 'Congratulations', to: 'Saruman', main: 'EF-ORC-02', channel: 'Phone',
        message: 'To my dear friend Saruman. Do let me know if there is anything else Rohan can give you. — Théoden (per G.W.)',
        cancel: {
          reason: 'R07', user: 'hhayward', text: 'Order cancelled — placed by account delegate G. Wormtongue without the customer’s consent',
          note: 'Customer revoked delegate access and asked us to cancel. Says he "has not been himself lately."',
        },
      },
    },
  },
  {
    id: 'C-10491', name: 'The Mouth of Sauron', email: 'mouth@barad-dur.example', since: '2024-10-31',
    tier: 'STD', count: 2, circle: ['Sauron'],
    cards: [{ brand: 'Discover', last4: '6666', exp: 12 }],
    notes: 'Destination is outside our service area (MO — Mordor). One does not simply walk in, and no carrier will. Customer asked whether we could "just use the Eagles." See KB-0042. Customer does not remember his own name.',
    orders: {
      0: {
        tag: 'hold-mordor', placed: '-1d 13:13', status: 'On Hold', occasion: 'Congratulations', to: 'Sauron', main: 'EF-RSE-24',
        message: 'To the Lord of the Rings, from your humble Mouth.',
        hold: {
          text: 'Order placed on hold — destination outside service area (MO)',
          user: 'system',
          notice: 'Destination is outside the service area (MO — Mordor). No carrier will accept the consignment. Payment was authorized but not captured.',
        },
      },
      1: {
        placed: '-60d 13:13', status: 'Cancelled', occasion: 'Congratulations', to: 'Sauron', main: 'EF-ORC-02',
        cancel: {
          reason: 'R99', user: 'ncotton', text: 'Order cancelled — no carrier will go past the Black Gate',
          note: 'Courier turned back at the Morannon. Refunded in full. Customer advised that we do not deliver to Mordor.',
        },
      },
    },
  },
  {
    id: 'C-10504', name: 'Radagast the Brown', email: 'radagast@rhosgobel.example', since: '2012-04-01',
    tier: 'STD', count: 4, circle: ['Gandalf the Grey', 'Thranduil', 'Bilbo Baggins'],
    cards: [{ brand: 'Visa', last4: '2468', exp: 6 }],
    notes: 'Prefers wildflowers and seed boxes. Has offered to pay in mushrooms. Do not accept mushrooms. Deliveries to Rhosgobel may be signed for by a hedgehog (accept).',
    mainOverride: 'EF-WLD-01',
    orders: { 0: { placed: '-3d 10:30', status: 'Delivered', occasion: 'Thank You', to: 'Gandalf the Grey' } },
  },
  {
    id: 'C-10517', name: 'Celeborn', email: 'celeborn@lorien.example', since: '2002-01-01',
    tier: 'GLD', count: 3, partner: 'Galadriel', circle: ['Galadriel', 'Arwen Undómiel', 'Elrond Half-elven'],
    cards: [{ brand: 'American Express', last4: '2000', exp: 44 }],
    flags: ['VIP'],
    notes: 'Same household as C-10368 (Galadriel). Customer has asked staff to stop forgetting that he is on the account. Greet him by name, and do not ask whether Lady Galadriel is available.',
    orders: { 0: { placed: '-25m', status: 'Processing', occasion: 'Anniversary', to: 'Galadriel' } },
  },
  {
    id: 'C-10529', name: 'Ioreth', email: 'ioreth@housesofhealing.example', since: '2019-03-16',
    tier: 'STD', count: 4, circle: ['Faramir', 'Éowyn', 'Meriadoc Brandybuck'],
    cards: [{ brand: 'Mastercard', last4: '7272', exp: 9 }],
    notes: 'Orders the Kingsfoil Get-Well Bundle for every occasion and will explain why, at length. "The hands of the king are the hands of a healer" is not a delivery instruction.',
    mainOverride: 'EF-ATH-01',
    orders: { 0: { placed: '-4d 08:15', status: 'Delivered', occasion: 'Get Well', to: 'Faramir' } },
  },
];

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------

function recipientFor(name) {
  const a = ADDR[name];
  if (!a) throw new Error(`No address for ${name}`);
  return { name, company: a.company || '', street: a.street, town: a.town, region: a.region, postcode: a.postcode, phone: a.phone, call: a.call };
}

function buildItems(occasion, spec, c, R) {
  const occ = OCCASIONS[occasion];
  const main = spec.main || c.mainOverride || R.pick(occ.main);
  const items = [{ sku: main, qty: 1 }];
  let addons = spec.addons;
  if (!addons) {
    const pool = [...occ.addons];
    addons = [];
    const n = R.pick([0, 1, 1, 2]);
    for (let i = 0; i < n && pool.length; i++) addons.push(pool.splice(R.int(0, pool.length - 1), 1)[0]);
  }
  for (const sku of addons) items.push({ sku, qty: 1 });
  return items.map((it) => ({ ...it, name: PRODUCTS[it.sku].name, price: PRODUCTS[it.sku].price }));
}

function trackingNumber(kind, R) {
  if (kind === 'fleet') return `BPF-${R.digits(8)}`;
  if (kind === 'ent') return `ENT-HOOM-${R.digits(6)}`;
  return `SFX ${R.digits(4)} ${R.digits(4)} ${R.digits(4)}`;
}

function proofOfDelivery(o, R) {
  const parts = o.recipient.name.split(' ');
  const initial = parts[0][0];
  const last = (parts.length > 1 ? parts[parts.length - 1] : parts[0]).toUpperCase();
  if (o.recipient.company) return `Left with front desk — signed: ${R.pick(['B. BUTTERBUR', 'NOB', 'BOB'])}`;
  return R.pick([
    `Handed to recipient — signed: ${initial}. ${last}`,
    'Left at front door (photo on file)',
    `Handed to recipient — signed: ${initial}. ${last}`,
    'Left with household member',
  ]);
}

const relEvents = (list) => list.map(([w, loc, text]) => ({ at: when(w), loc, text, stage: 2, exception: true }));

function buildFulfillment(o, spec, R) {
  const svc = SERVICES[o.serviceKind];
  const [designer, designerUser] = R.pick(DESIGNERS);
  const dest = `${o.recipient.town}, ${o.recipient.region}`;
  const pod = proofOfDelivery(o, R);
  const f = {
    events: [], history: [], estDelivery: null, originalEst: null, deliveredAt: null, returnedAt: null,
    exception: null, delay: null, rts: null, hold: null, requested: null,
  };
  const hist = f.history;

  if (o.status === 'Cancelled') {
    const cx = spec.cancel || {};
    hist.push({ at: addMin(o.placed, 34), text: cx.text || 'Order cancelled before design started (customer request)', user: cx.user || 'ncotton' });
    return f;
  }
  if (o.status === 'On Hold') {
    const h = spec.hold || HOLD_FRAUD;
    hist.push({ at: addMin(o.placed, 2), text: h.text, user: h.user });
    hist.push({ at: addMin(o.placed, 3), text: 'Fulfillment suspended', user: 'system' });
    f.hold = h.notice;
    return f;
  }
  if (o.status === 'Scheduled') {
    f.requested = when(spec.requested);
    f.estDelivery = at(f.requested, 0, o.serviceKind === 'fleet' ? 17 : 20, 0);
    hist.push({ at: addMin(o.placed, 6), text: `Future-dated order: scheduled for delivery ${shortDay(f.requested)}`, user: 'system' });
    return f;
  }

  const ev = [];
  if (o.serviceKind === 'fleet') {
    const start = spec.sameDay || o.placed.getHours() < 13 ? o.placed : at(o.placed, 1, 8, 30);
    const studio = 'Hobbiton, SH';
    const cart = R.int(2, 9);
    const driver = R.pick(DRIVERS);
    f.estDelivery = at(start, 0, 17, 0);
    ev.push({ at: addMin(start, 4), loc: studio, text: 'Order received at Hobbiton Studio', stage: 0 });
    ev.push({ at: addMin(start, 38), loc: studio, text: `Arrangement in progress (designer: ${designer})`, stage: 1 });
    ev.push({ at: addMin(start, 121), loc: studio, text: 'Quality check passed — wrapped and hydrated', stage: 2 });
    ev.push({ at: addMin(start, 150), loc: studio, text: `Loaded on pony cart #${cart}`, stage: 2 });
    const out = addMin(start, 162);
    ev.push({ at: out, loc: dest, text: `Out for delivery (driver: ${driver})`, stage: 3 });
    const dAt = addMin(start, 162 + R.int(45, 140));
    const attempt = addMin(out, 34);

    hist.push({ at: addMin(start, 4), text: 'Assigned to Hobbiton Studio (Bagshot Row)', user: 'system' });
    hist.push({ at: addMin(start, 121), text: `Arrangement completed by ${designer}`, user: designerUser });
    hist.push({ at: addMin(start, 150), text: `Dispatched via ${svc.carrier} — ${o.tracking}`, user: 'system' });

    if (o.status === 'Delivery Exception') {
      const re = nextBusinessDay(attempt);
      ev.push({ at: attempt, loc: dest, text: spec.exception, stage: 3, exception: true });
      ev.push({ at: addMin(attempt, 46), loc: studio, text: 'Returned to Hobbiton Studio — re-hydrated and held in cooler', stage: 3, exception: true });
      ev.push({ at: addMin(attempt, 48), loc: studio, text: `Redelivery scheduled for ${shortDay(re)}`, stage: 3, exception: true });
      f.exception = `${spec.exception} Redelivery scheduled ${shortDay(re)}.`;
      f.estDelivery = at(re, 0, 17, 0);
      hist.push({ at: attempt, text: 'Carrier exception logged: delivery attempt failed', user: 'system' });
    } else if (o.status === 'Returned to Sender') {
      f.returnedAt = addMin(attempt, 52);
      ev.push({ at: attempt, loc: dest, text: spec.rts, stage: 3, exception: true });
      ev.push({ at: f.returnedAt, loc: studio, text: 'Returned to sender — received back at Hobbiton Studio', stage: 3, exception: true });
      f.rts = spec.rts;
      f.estDelivery = null;
      hist.push({ at: attempt, text: 'Delivery refused; returned to sender', user: 'system' });
      hist.push({ at: f.returnedAt, text: 'Return received at Hobbiton Studio. Refund pending customer service review.', user: 'system' });
    } else {
      ev.push({ at: dAt, loc: dest, text: `Delivered — ${pod}`, stage: 4 });
      if (o.status === 'Delivered') {
        f.deliveredAt = dAt;
        hist.push({ at: dAt, text: `Delivered — ${pod}`, user: 'system' });
      }
    }
  } else {
    // Couriers: Shadowfax Express (chilled) or Entwash Freight (very, very slow).
    const ent = o.serviceKind === 'ent';
    const region = o.recipient.region;
    const sameDay = spec.sameDay || o.placed.getHours() < 12;
    const S = sameDay ? o.placed : at(o.placed, 1, 8, 0);
    const d = Math.ceil((TRANSIT_DAYS[region] || 2) * (svc.pace || 1));
    const labelAt = sameDay ? addMin(o.placed, 95) : at(S, 0, 9, 5);
    const origin = 'Hobbiton, SH';
    f.estDelivery = at(S, d, 20, 0);
    ev.push({ at: labelAt, loc: origin, text: 'Shipping label created — awaiting pickup', stage: 0 });
    ev.push({ at: at(S, 0, 16, R.int(10, 50)), loc: origin, text: `Picked up by ${svc.carrier}`, stage: 1 });
    ev.push({ at: at(S, 0, 21, R.int(5, 50)), loc: origin, text: `Departed ${svc.short} facility`, stage: 2 });
    const hubs = d >= 2 ? ['Bree, BR'] : [];
    if (d >= 3) hubs.push(SECOND_HUB[region] || 'Bree, BR');
    hubs.forEach((hub, i) => {
      const day = Math.max(1, Math.floor(((i + 1) * d) / (hubs.length + 1)));
      ev.push({ at: at(S, day, 2, R.int(5, 40)), loc: hub, text: `Arrived at ${svc.short} hub`, stage: 2, hub: i });
      if (ent) ev.push({ at: at(S, day, 9, 0), loc: hub, text: 'Carrier paused to consider the matter. Hoom.', stage: 2, hub: i });
      else ev.push({ at: at(S, day, 2, 50), loc: hub, text: `Cold-chain check passed (${R.int(35, 38)}°F)`, stage: 2, hub: i });
      ev.push({ at: at(S, day, ent ? 15 : 6, R.int(10, 50)), loc: hub, text: `Departed ${svc.short} hub`, stage: 2, hub: i });
    });
    const facility = DEST_FACILITY[region];
    ev.push({ at: at(S, d, 3, R.int(5, 40)), loc: facility, text: 'Arrived at destination facility', stage: 2, dest: true });
    ev.push({ at: at(S, d, 3, 48), loc: facility, text: ent ? 'Inspected by carrier (slowly)' : `Cold-chain check passed (${R.int(35, 38)}°F)`, stage: 2, dest: true });
    ev.push({ at: at(S, d, 7, R.int(15, 55)), loc: dest, text: 'Out for delivery', stage: 3 });
    const dAt = at(S, d, R.int(10, 16), R.int(0, 59));

    hist.push({ at: addMin(o.placed, 3), text: `Assigned to Hobbiton Studio (${svc.short} dock)`, user: 'system' });
    hist.push({ at: addMin(labelAt, -22), text: `Arrangement completed by ${designer}`, user: designerUser });
    hist.push({ at: labelAt, text: `Shipped via ${svc.carrier} — ${o.tracking}`, user: 'system' });

    if (o.status === 'Delayed' || (o.status === 'Delivery Exception' && spec.lost)) {
      // Keep the scans up to the problem, then the carrier's own story.
      const problem = o.status === 'Delayed' ? spec.delay : spec.lost;
      const custom = relEvents(problem.events);
      const first = custom[0].at;
      const keep = ev.filter((e) => e.at < first && e.stage <= 2 && !e.dest && (o.status !== 'Delayed' || !(e.hub > 0)));
      const last = custom[custom.length - 1];
      ev.length = 0;
      ev.push(...keep, ...custom);
      if (o.status === 'Delayed') {
        f.originalEst = f.estDelivery;
        f.estDelivery = at(TODAY, 14, 20, 0);
        f.delay = problem.reason;
        const revised = addMin(last.at, 7);
        ev.push({ at: revised, loc: last.loc, text: `Revised delivery estimate issued: ${shortDay(f.estDelivery)}`, stage: 2, exception: true });
        hist.push({ at: first, text: `Carrier delay logged: ${problem.reason}`, user: 'system' });
        hist.push({ at: revised, text: `Revised estimate from ${svc.carrier}: ${shortDay(f.estDelivery)} (originally ${shortDay(f.originalEst)})`, user: 'system' });
      } else {
        f.estDelivery = null;
        f.exception = problem.summary;
        hist.push({ at: last.at, text: `Carrier claim ${problem.claim} opened: package presumed lost`, user: 'system' });
      }
    } else if (o.status === 'Delivery Exception') {
      const attempt = at(S, d, 9, 42);
      const re = nextBusinessDay(attempt);
      ev.push({ at: attempt, loc: dest, text: spec.exception, stage: 3, exception: true });
      ev.push({ at: at(S, d, 11, 10), loc: facility, text: `Returned to ${svc.short} facility — held in chilled storage`, stage: 3, exception: true });
      ev.push({ at: at(S, d, 11, 12), loc: facility, text: `Redelivery scheduled for ${shortDay(re)}`, stage: 3, exception: true });
      f.exception = `${spec.exception} Redelivery scheduled ${shortDay(re)}.`;
      f.estDelivery = at(re, 0, 20, 0);
      hist.push({ at: attempt, text: 'Carrier exception logged: delivery attempt failed', user: 'system' });
    } else if (o.status === 'Returned to Sender') {
      const attempt = at(S, d, 9, 42);
      f.returnedAt = at(S, 2 * d, 15, 20);
      ev.push({ at: attempt, loc: dest, text: spec.rts, stage: 3, exception: true });
      ev.push({ at: at(S, d, 11, 10), loc: facility, text: 'Return to sender initiated', stage: 3, exception: true });
      ev.push({ at: f.returnedAt, loc: origin, text: 'Returned to sender — received back at Hobbiton Studio', stage: 3, exception: true });
      f.rts = spec.rts;
      f.estDelivery = null;
      hist.push({ at: attempt, text: 'Delivery refused; returned to sender', user: 'system' });
      hist.push({ at: f.returnedAt, text: 'Return received at Hobbiton Studio. Refund pending customer service review.', user: 'system' });
    } else {
      ev.push({ at: dAt, loc: dest, text: `Delivered — ${pod}`, stage: 4 });
      if (o.status === 'Delivered') {
        f.deliveredAt = dAt;
        hist.push({ at: dAt, text: `Delivered — ${pod}`, user: 'system' });
      }
    }
  }

  const maxStage = { Processing: -1, 'In Transit': 2, 'Out for Delivery': 3 }[o.status] ?? 9;
  let events = ev.filter((e) => e.stage <= maxStage);
  if (o.status !== 'Delivered') events = events.filter((e) => e.at <= DATA_NOW);
  f.events = events.sort((a, b) => a.at - b.at);

  if (['Processing', 'In Transit', 'Out for Delivery'].includes(o.status)) f.estDelivery = notPast(f.estDelivery);
  if (o.status === 'Processing') {
    f.history = hist.filter((h) => !/^(Shipped|Dispatched|Arrangement completed)/.test(h.text));
    f.history.push({ at: addMin(o.placed, 6), text: `Scheduled for delivery ${shortDay(f.estDelivery)}`, user: 'system' });
  }
  return f;
}

function buildOrder(c, placed, spec, R) {
  const occasion =
    spec.occasion ||
    c.occasionOverride ||
    R.weighted(OCCASION_WEIGHTS.filter(([o]) => o !== 'Anniversary' || c.partner));
  const occ = OCCASIONS[occasion];

  let toName = spec.to;
  if (!toName) {
    if (c.partner && (occasion === 'Anniversary' || (occasion === 'Just Because' && R.chance(0.6)))) toName = c.partner;
    else toName = R.pick(c.circle);
  }
  const recipient = recipientFor(toName);
  const items = buildItems(occasion, spec, c, R);
  const serviceKind = spec.service || (['SH', 'BK'].includes(recipient.region) ? 'fleet' : 'swift');
  const svc = SERVICES[serviceKind];
  const subtotal = items.reduce((s, it) => s + it.price * it.qty, 0);
  const delivery = svc.fee;
  const taxRate = TAX[recipient.region] || 0;
  const tax = Math.round(subtotal * taxRate);
  const total = subtotal + delivery + tax;

  const cardIdx = spec.card ?? (c.cards.length > 1 && R.chance(0.3) ? 1 : 0);
  const card = c.cards[cardIdx];
  const channel = spec.channel || R.weighted([['Web', 6], ['Mobile App', 2], ['Phone', 2]]);
  const staff = R.pick(PHONE_STAFF);
  const message =
    spec.message ||
    R.pick(occ.messages).replace('{to}', c.calls[recipient.name] || recipient.call).replace('{from}', c.sign);

  const status = spec.status || 'Delivered';
  const hasTracking = !['Processing', 'Scheduled', 'Cancelled', 'On Hold'].includes(status);

  const o = {
    id: null,
    tag: spec.tag || null,
    customerId: c.id,
    customerName: c.name,
    placed,
    channel,
    takenBy: channel === 'Phone' ? staff : null,
    occasion,
    status,
    serviceKind,
    carrier: svc.carrier,
    service: svc.service,
    tracking: hasTracking ? trackingNumber(serviceKind, R) : null,
    recipient,
    instructions: spec.instructions ?? R.pick(INSTRUCTIONS),
    message,
    items,
    totals: { subtotal, delivery, tax, total },
    taxRate,
    card: { ...card, holder: c.name },
    billing: { ...c.address },
    payment: {
      auth: R.alnum(6),
      txn: `TXN-${R.digits(4)}-${R.alnum(6)}`,
      avs: 'Y — Street and postcode match',
      cvv: 'M — Match',
      captured: status !== 'On Hold',
    },
    weight: `${(R.int(22, 61) / 10).toFixed(1)} lb`,
    refunds: [],
    chargeback: null,
  };

  const f = buildFulfillment(o, spec, R);
  o.trackingEvents = f.events;
  o.estDelivery = f.estDelivery;
  o.originalEst = f.originalEst;
  o.requested = f.requested;
  o.deliveredAt = f.deliveredAt;
  o.returnedAt = f.returnedAt;
  o.exception = f.exception;
  o.delay = f.delay;
  o.rts = f.rts;
  o.hold = f.hold;

  const placedText =
    channel === 'Phone' ? `Order placed by phone (taken by ${staff})` : `Order placed via ${channel === 'Web' ? 'website' : 'mobile app'}`;
  o.history = [
    { at: placed, text: placedText, user: channel === 'Phone' ? staff : 'customer' },
    {
      at: addMin(placed, 1),
      text: o.payment.captured
        ? `Payment authorized and captured — ${card.brand} ending ${card.last4} (auth ${o.payment.auth})`
        : `Payment authorized, NOT captured — ${card.brand} ending ${card.last4} (auth ${o.payment.auth})`,
      user: 'system',
    },
    ...f.history,
  ];

  if (status === 'Cancelled') {
    const cx = spec.cancel || {};
    o.refunds.push({
      id: `RF-${R.alnum(6)}`, amount: total, reason: cx.reason || 'R06', case: `CS-${R.digits(6)}`,
      note: cx.note || 'Customer placed the same order twice from the mobile app. Cancelled before design started.',
      notify: true, by: cx.user || 'ncotton', at: addMin(placed, 36),
    });
  }
  if (spec.refund) {
    const base = o.returnedAt || o.deliveredAt || placed;
    o.refunds.push({
      id: `RF-${R.alnum(6)}`, notify: true, case: `CS-${R.digits(6)}`, at: at(base, 1, 10, 12),
      ...spec.refund,
      amount: spec.refund.amount === 'full' ? total : spec.refund.amount,
    });
  }
  if (spec.chargeback) {
    const cbAt = at(o.deliveredAt || placed, 21, 9, 0);
    o.chargeback = { at: cbAt, amount: total, code: '4837', reason: 'No cardholder authorization', case: `CB-${R.digits(7)}` };
    o.history.push({ at: cbAt, text: 'Chargeback received — reason 4837 (No cardholder authorization)', user: 'system' });
  }
  return o;
}

function buildCustomer(spec) {
  const R = makeRng(spec.id);
  const a = ADDR[spec.name];
  const [y, m, dd] = spec.since.split('-').map(Number);
  const c = {
    id: spec.id,
    name: spec.name,
    sign: a.call && a.call !== 'Lady Galadriel' && a.call !== 'Gaffer' ? a.call : spec.name.split(' ')[0],
    email: spec.email,
    phone: a.phone,
    address: { company: spec.business || a.company || '', street: a.street, town: a.town, region: a.region, postcode: a.postcode },
    since: new Date(y, m - 1, dd),
    tier: spec.tier,
    flags: spec.flags || [],
    status: spec.accountStatus || 'Active',
    partner: spec.partner || null,
    circle: spec.circle,
    calls: spec.calls || {},
    cards: spec.cards.map((cd) => ({ brand: cd.brand, last4: cd.last4, exp: expIn(cd.exp) })),
    notes: spec.notes,
    occasionOverride: spec.occasionOverride,
    mainOverride: spec.mainOverride,
    marketingOptIn: R.chance(0.6),
    orders: [],
  };
  // Generated orders count back from the previous one. Orders placed "minutes ago" anchor the
  // chain at today so older history does not drift with the time of day.
  let chain = at(TODAY, -10, 12, 0);
  for (let i = 0; i < spec.count; i++) {
    const os = { ...(spec.orders?.[i] || {}) };
    let placed;
    if (os.placed) {
      placed = when(os.placed);
      if (isMinutes(os.placed)) {
        os.sameDay = true;
        chain = TODAY;
      } else chain = placed;
    } else {
      placed =
        c.occasionOverride === 'Standing Order'
          ? at(chain, -7, 9, R.int(0, 40))
          : at(chain, -R.int(14, 48), R.int(7, 20), R.int(0, 59));
      chain = placed;
    }
    c.orders.push(buildOrder(c, placed, os, R));
  }
  c.orders.sort((x, z) => z.placed - x.placed);
  return c;
}

// ---------------------------------------------------------------------------
// Build everything; assign order numbers in date order.
// ---------------------------------------------------------------------------

export const CUSTOMERS = CUSTOMER_SPECS.map(buildCustomer);

export const ALL_ORDERS = CUSTOMERS.flatMap((c) => c.orders).sort((a, b) => a.placed - b.placed);
{
  const R = makeRng('order-numbers');
  let n = 103412;
  for (const o of ALL_ORDERS) {
    n += R.int(18, 64);
    o.id = `EF-${n}`;
  }
}
ALL_ORDERS.reverse(); // newest first

export const ORDERS = new Map(ALL_ORDERS.map((o) => [o.id, o]));
export const CUSTOMERS_BY_ID = new Map(CUSTOMERS.map((c) => [c.id, c]));

/** Supervisor code required for refunds over $100. Published in the Message of the Day. */
export const SUPERVISOR_CODE = 'MELLON';
export const SUPERVISOR_THRESHOLD = 10000;

// ---------------------------------------------------------------------------
// Training Scenarios: one sample order per situation, for new staff (and testers).
// ---------------------------------------------------------------------------

const SCENARIO_DEFS = [
  ['Open orders', 'processing', 'Processing', 'Being arranged now. No tracking number yet, so Track Shipment is disabled.'],
  ['Open orders', 'scheduled', 'Scheduled (future date)', 'Future-dated anniversary order. Delivers six days from today.'],
  ['Open orders', 'int', 'In transit', 'Shadowfax Express to Gondor; partial travel history.'],
  ['Open orders', 'ofd-local', 'Out for delivery (local)', 'Same-day pony cart in the Shire.'],
  ['Open orders', 'ofd-vip', 'Out for delivery (VIP)', 'VIP customer. Total over $100, so a refund needs the supervisor code.'],
  ['Delayed: revised estimate two weeks from today', 'dly-ent', 'Delayed: Ent-speed freight', 'Entwash Freight. Recipient’s address was last confirmed in the Second Age.'],
  ['Delayed: revised estimate two weeks from today', 'dly-moria', 'Delayed: Moria', 'Dropped down a well in Moria, recovered, re-routed.'],
  ['Delayed: revised estimate two weeks from today', 'dly-caradhras', 'Delayed: Caradhras', 'Mountain pass closed by snow. Rerouted via the Gap of Rohan.'],
  ['Delayed: revised estimate two weeks from today', 'dly-lorien', 'Delayed: Lórien border', 'Held by the Marchwardens; Dwarves need an escort.'],
  ['Delayed: revised estimate two weeks from today', 'dly-dead', 'Delayed: Paths of the Dead', 'Courier refused the route. Waiting for another courier.'],
  ['Exceptions, returns and holds', 'exc-noaddr', 'Exception: recipient not home', 'Delivery attempt failed; redelivery scheduled.'],
  ['Exceptions, returns and holds', 'exc-dogs', 'Exception: unsafe to deliver', 'Driver could not reach the door (dogs). Call-ahead flag on account.'],
  ['Exceptions, returns and holds', 'exc-lost', 'Exception: lost package', 'Last scanned at Cirith Ungol. Carrier claim open; no delivery estimate.'],
  ['Exceptions, returns and holds', 'rts-refund-due', 'Returned to sender: refund due', 'Refused by the recipient. Payment captured and not yet refunded.'],
  ['Exceptions, returns and holds', 'rts-watch', 'Returned to sender: watchlist', 'Refund watchlist account: any refund needs the supervisor code.'],
  ['Exceptions, returns and holds', 'hold-fraud', 'On hold: fraud review', 'Account suspended. Refunds are blocked.'],
  ['Exceptions, returns and holds', 'hold-mordor', 'On hold: outside service area', 'Destination is in Mordor. Payment authorized but not captured, so it cannot be refunded.'],
  ['Completed orders', 'dlv-today', 'Delivered today', 'Same-day delivery completed earlier today.'],
  ['Completed orders', 'dlv-recent', 'Delivered yesterday', 'Recent delivery with proof of delivery.'],
  ['Completed orders', 'dlv-old', 'Delivered weeks ago', 'Older delivered order.'],
  ['Completed orders', 'dlv-ent', 'Delivered (Ent freight)', 'The only Entwash Freight delivery that ever arrived.'],
  ['Payments and refunds', 'partial-refund', 'Partially refunded', 'A $25.00 credit was already issued; the rest is still refundable.'],
  ['Payments and refunds', 'full-refund', 'Fully refunded', 'Nothing left to refund; Issue Refund says so.'],
  ['Payments and refunds', 'cxl-dup', 'Cancelled: duplicate order', 'Cancelled and refunded automatically.'],
  ['Payments and refunds', 'cxl-delegate', 'Cancelled: unauthorized delegate', 'Placed by Gríma Wormtongue without consent; cancelled and refunded.'],
  ['Payments and refunds', 'chargeback', 'Chargeback', 'Open dispute. Refunds are blocked.'],
  ['Payments and refunds', 'expired-card', 'Expired card on file', 'Refund wizard warns that the card has expired.'],
  ['Payments and refunds', 'refund-over-100', 'Refund over $100', 'Delivered order over $100; a full refund needs the supervisor code.'],
];

export const SCENARIOS = SCENARIO_DEFS.map(([group, tag, label, expect]) => {
  const o = ALL_ORDERS.find((x) => x.tag === tag);
  return o ? { group, tag, label, expect, orderId: o.id, customerId: o.customerId } : null;
}).filter(Boolean);
