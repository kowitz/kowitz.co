/*
 * Larkspur OrderDesk: sample data.
 * Everything here is fake. Customers and recipients are Lord of the Rings characters;
 * cards, phone numbers, tracking numbers and orders are invented.
 * Orders are generated deterministically (seeded per customer), so order numbers
 * and amounts are identical on every load.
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
// Dates (local time so display is stable in any timezone)
// ---------------------------------------------------------------------------

const parse = (s) => {
  const [d, t = '00:00'] = s.split('T');
  const [y, m, day] = d.split('-').map(Number);
  const [hh, mm] = t.split(':').map(Number);
  return new Date(y, m - 1, day, hh, mm, 0, 0);
};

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
const shortDay = (d) =>
  `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;

/** The moment the sample data is "as of". Tracking scans after this have not happened yet. */
export const DATA_NOW = new Date(2026, 11, 11, 13, 30);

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
  GN: 'Gondor',
  IT: 'Ithilien',
  IS: 'Isengard',
};

const TAX = { SH: 0.05, BK: 0.05, BR: 0.07, OF: 0, RV: 0, LO: 0, MK: 0.04, ER: 0.08, RH: 0.06, GN: 0.0825, IT: 0.0825, IS: 0.1 };
const TRANSIT_DAYS = { BR: 1, OF: 1, RV: 2, IS: 2, RH: 2, LO: 2, MK: 3, ER: 3, GN: 3, IT: 3 };
const DEST_FACILITY = {
  BR: 'Bree, BR', OF: 'Bree, BR', RV: 'Imladris Depot, RV', IS: 'Isengard Gate, IS', RH: 'Edoras, RH',
  LO: 'Caras Galadhon, LO', MK: 'Esgaroth, MK', ER: 'Dale, ER', GN: 'Minas Tirith, GN', IT: 'Osgiliath, IT',
};
const SECOND_HUB = { MK: 'Imladris Depot, RV', ER: 'Imladris Depot, RV', GN: 'Edoras, RH', IT: 'Edoras, RH' };

export const FULFILLMENT_STATUS = {
  Processing: { code: 'PRC', dot: 'yellow' },
  'In Transit': { code: 'INT', dot: 'blue' },
  'Out for Delivery': { code: 'OFD', dot: 'teal' },
  Delivered: { code: 'DLV', dot: 'green' },
  'Delivery Exception': { code: 'EXC', dot: 'red' },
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
    code: 'LKF',
    carrier: 'Larkspur Fleet',
    service: 'Same-Day Local Delivery',
    fee: 1499,
    steps: ['Received', 'In Design', 'Ready', 'Out for Delivery', 'Delivered'],
  },
  swift: {
    code: 'SWL',
    carrier: 'Swiftline Courier',
    service: 'Swiftline Express (Chilled)',
    fee: 1999,
    steps: ['Label Created', 'Picked Up', 'In Transit', 'Out for Delivery', 'Delivered'],
  },
};

export const PRODUCTS = {
  'LF-RSE-12': { name: 'Classic Dozen Red Roses', price: 7900 },
  'LF-RSE-24': { name: 'Two Dozen Long-Stem Roses', price: 13900 },
  'LF-PNY-01': { name: 'Garden Peony Bouquet', price: 9400 },
  'LF-TUL-20': { name: 'Spring Tulip Bundle (20 stems)', price: 5800 },
  'LF-RNC-01': { name: 'Ranunculus & Eucalyptus Bouquet', price: 7200 },
  'LF-ORC-02': { name: 'Phalaenopsis Orchid, Double Stem', price: 8900 },
  'LF-SUN-01': { name: 'Sunflower Field Bouquet', price: 5400 },
  'LF-HYD-01': { name: 'Hydrangea Cloud Arrangement', price: 8600 },
  'LF-WLD-01': { name: 'Wildflower Meadow Mason Jar', price: 4600 },
  'LF-ELN-01': { name: 'Golden Elanor Posy', price: 6200 },
  'LF-ATH-01': { name: 'Kingsfoil Get-Well Bundle', price: 4800 },
  'LF-SIM-01': { name: 'Simbelmynë Memorial Wreath', price: 16500 },
  'LF-WHT-01': { name: 'White Rose & Peace Lily Basket', price: 11200 },
  'LF-WTL-01': { name: 'Water-Lily & Lotus Bowl', price: 7600 },
  'LF-LBY-01': { name: 'Seasonal Lobby Arrangement (Large)', price: 14500 },
  'LF-BBY-01': { name: 'Welcome Baby Pastel Bouquet', price: 6400 },
  'AD-VAS-01': { name: 'Hand-Blown Glass Vase', price: 2400 },
  'AD-CHC-12': { name: 'Artisan Chocolate Truffles (12 pc)', price: 2200 },
  'AD-CRD-01': { name: 'Letterpress Greeting Card', price: 600 },
  'AD-BAL-HB': { name: 'Mylar Balloon, "Happy Birthday"', price: 900 },
  'AD-CDL-01': { name: 'Soy Candle, Fig & Cedar', price: 2800 },
  'AD-PIP-01': { name: 'Pipe-weed Sampler Tin (Old Toby)', price: 1600 },
  'AD-SEED-01': { name: 'Heirloom Seed Packet Set', price: 1200 },
  'AD-RIB-GD': { name: 'Gold Ribbon Upgrade', price: 500 },
};

const OCCASIONS = {
  Birthday: {
    main: ['LF-SUN-01', 'LF-TUL-20', 'LF-RNC-01', 'LF-WLD-01', 'LF-HYD-01', 'LF-ELN-01'],
    addons: ['AD-BAL-HB', 'AD-CHC-12', 'AD-CRD-01', 'AD-VAS-01', 'AD-PIP-01'],
    messages: [
      'Happy birthday, {to}! Wishing you a year as bright as these. Love, {from}',
      'Happy birthday! Save me a seat at the party. — {from}',
      'Another year older and not a day wiser. Happy birthday, {to}! — {from}',
    ],
  },
  Anniversary: {
    main: ['LF-RSE-12', 'LF-RSE-24', 'LF-PNY-01'],
    addons: ['AD-CHC-12', 'AD-VAS-01', 'AD-CDL-01', 'AD-CRD-01'],
    messages: [
      'Happy anniversary, {to}. Every year better than the last. All my love, {from}',
      'To many more years together. — {from}',
    ],
  },
  Sympathy: {
    main: ['LF-SIM-01', 'LF-WHT-01', 'LF-HYD-01'],
    addons: ['AD-CRD-01', 'AD-CDL-01'],
    messages: [
      'With deepest sympathy. Thinking of you and your family. — {from}',
      'Holding you close in our thoughts. With love, {from}',
    ],
  },
  'Thank You': {
    main: ['LF-RNC-01', 'LF-ORC-02', 'LF-WLD-01', 'LF-ELN-01'],
    addons: ['AD-CRD-01', 'AD-CHC-12', 'AD-PIP-01'],
    messages: [
      'Thank you for everything, {to}. You made it look easy. — {from}',
      'A small thank-you for a very large favor. — {from}',
    ],
  },
  'Get Well': {
    main: ['LF-ATH-01', 'LF-SUN-01', 'LF-TUL-20', 'LF-ORC-02'],
    addons: ['AD-CRD-01', 'AD-CHC-12'],
    messages: [
      'Feel better soon, {to}! Sending sunshine your way. — {from}',
      'Rest up and get well. Second breakfast is not the same without you. — {from}',
    ],
  },
  'New Baby': {
    main: ['LF-BBY-01', 'LF-HYD-01'],
    addons: ['AD-CRD-01', 'AD-SEED-01'],
    messages: ['Welcome to the world, little one! Congratulations, {to}. — {from}'],
  },
  'Just Because': {
    main: ['LF-PNY-01', 'LF-RNC-01', 'LF-TUL-20', 'LF-WLD-01', 'LF-ELN-01'],
    addons: ['AD-VAS-01', 'AD-CHC-12', 'AD-CDL-01', 'AD-SEED-01'],
    messages: ['No reason. Just thinking of you. — {from}', 'Saw these and thought of you. — {from}'],
  },
  Congratulations: {
    main: ['LF-ORC-02', 'LF-SUN-01', 'LF-RSE-12'],
    addons: ['AD-CHC-12', 'AD-CRD-01'],
    messages: ['Congratulations, {to}! Well deserved. — {from}', 'You did it! So proud of you. — {from}'],
  },
  'Standing Order': {
    main: ['LF-LBY-01'],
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
  Beregond: { call: 'Beregond', street: 'Guard of the Citadel, Barracks 3', town: 'Minas Tirith', region: 'GN', postcode: 'MT6 3GC', phone: '(706) 555-0144' },
  'Imrahil of Dol Amroth': { call: 'Imrahil', street: 'Castle of Dol Amroth', town: 'Dol Amroth', region: 'GN', postcode: 'DA1 1SW', phone: '(706) 555-0170' },
  Faramir: { call: 'Faramir', street: 'The White House, Emyn Arnen', town: 'Emyn Arnen', region: 'IT', postcode: 'EA2 1WH', phone: '(707) 555-0120' },
  'Éowyn': { call: 'Éowyn', street: 'The White House, Emyn Arnen', town: 'Emyn Arnen', region: 'IT', postcode: 'EA2 1WH', phone: '(707) 555-0121' },
  'Éomer': { call: 'Éomer', street: 'Meduseld', town: 'Edoras', region: 'RH', postcode: 'ED1 1MD', phone: '(705) 555-0110' },
  'Gimli son of Glóin': { call: 'Gimli', street: 'The Glittering Caves', town: 'Aglarond', region: 'RH', postcode: 'AG3 9GC', phone: '(705) 555-0188' },
  'Glóin': { call: 'Glóin', street: 'Halls of Erebor', town: 'Erebor', region: 'ER', postcode: 'ER1 1LM', phone: '(704) 555-0130' },
  'Legolas Greenleaf': { call: 'Legolas', street: 'Thranduil’s Halls', town: 'Woodland Realm', region: 'MK', postcode: 'WR1 1TH', phone: '(703) 555-0105' },
  Thranduil: { call: 'Thranduil', street: 'Thranduil’s Halls', town: 'Woodland Realm', region: 'MK', postcode: 'WR1 1TH', phone: '(703) 555-0100' },
  Galadriel: { call: 'Lady Galadriel', street: 'Caras Galadhon', town: 'Lothlórien', region: 'LO', postcode: 'LO1 1CG', phone: '(702) 555-0100' },
  Celeborn: { call: 'Celeborn', street: 'Caras Galadhon', town: 'Lothlórien', region: 'LO', postcode: 'LO1 1CG', phone: '(702) 555-0101' },
  'Barliman Butterbur': { call: 'Barliman', company: 'The Prancing Pony', street: 'Great East Road', town: 'Bree', region: 'BR', postcode: 'BR1 1PP', phone: '(746) 555-0119' },
  'Gandalf the Grey': { call: 'Gandalf', company: 'c/o The Prancing Pony', street: 'Great East Road', town: 'Bree', region: 'BR', postcode: 'BR1 1PP', phone: '(746) 555-0199' },
  'Tom Bombadil': { call: 'Tom', street: 'House of Tom Bombadil, Withywindle', town: 'Old Forest', region: 'OF', postcode: 'OF1 1WW', phone: '(747) 555-0111' },
  Goldberry: { call: 'Goldberry', street: 'House of Tom Bombadil, Withywindle', town: 'Old Forest', region: 'OF', postcode: 'OF1 1WW', phone: '(747) 555-0112' },
  Saruman: { call: 'Saruman', street: 'Orthanc, Ring of Isengard', town: 'Isengard', region: 'IS', postcode: 'IS1 1OR', phone: '(708) 555-0166' },
  'Gríma Wormtongue': { call: 'Gríma', street: 'Orthanc, Ring of Isengard', town: 'Isengard', region: 'IS', postcode: 'IS1 1OR', phone: '(708) 555-0167' },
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
  ['Rosa M.', 'rmendez'], ['Theo K.', 'tkaplan'], ['Priyanka S.', 'psharma'], ['Jules W.', 'jwebb'], ['Marco D.', 'mdiaz'],
];
const DRIVERS = ['Bob', 'Nob', 'Hob', 'Willie', 'Tolman'];
const PHONE_STAFF = ['jlopez', 'mkhan', 'asmith', 'tnguyen'];

// ---------------------------------------------------------------------------
// Customers. `orders` maps an index (0 = most recent) to overrides.
// ---------------------------------------------------------------------------

const CUSTOMER_SPECS = [
  {
    id: 'C-10231', name: 'Frodo Baggins', email: 'frodo.baggins@bagend.example', since: '2019-03-14',
    tier: 'GLD', count: 7, circle: ['Samwise Gamgee', 'Bilbo Baggins', 'Meriadoc Brandybuck', 'Peregrin Took', 'Rosie Cotton', 'Hamfast Gamgee'],
    cards: [
      { brand: 'Visa', last4: '4242', exp: '08/28' },
      { brand: 'American Express', last4: '0005', exp: '03/27' },
    ],
    notes: 'Frequently away on long trips. If no answer at Bag End, deliveries may be left with Samwise Gamgee at 3 Bagshot Row.',
    orders: {
      0: {
        placed: '2026-12-11T09:14', status: 'Out for Delivery', occasion: 'Thank You', main: 'LF-ELN-01',
        addons: ['AD-PIP-01', 'AD-CRD-01'], card: 0, channel: 'Web', to: 'Samwise Gamgee',
        message: 'Sam — for everything, and for carrying more than your share. I could not have done it without you. Your friend, Frodo',
        instructions: 'If no answer, leave with Mr. Hamfast Gamgee (same address)',
      },
    },
  },
  {
    calls: { 'Hamfast Gamgee': 'Dad' }, id: 'C-10244', name: 'Samwise Gamgee', email: 'sam.gamgee@shiremail.example', since: '2020-04-06',
    tier: 'SLV', count: 7, partner: 'Rosie Cotton', circle: ['Rosie Cotton', 'Hamfast Gamgee', 'Frodo Baggins', 'Mrs. Maggot'],
    cards: [{ brand: 'Mastercard', last4: '4444', exp: '11/27' }],
    notes: 'Professional gardener; will notice heat-stressed stems. Very loyal. Prefers to be called "Sam".',
    orders: {
      0: { placed: '2026-12-10T10:41', status: 'Delivered', occasion: 'Just Because', to: 'Rosie Cotton' },
      2: {
        refund: {
          amount: 2500, reason: 'R04', by: 'tnguyen',
          note: 'Customer identified heat-stressed stems on arrival (he would know). Partial credit approved.',
        },
      },
    },
  },
  {
    calls: { 'Esmeralda Brandybuck': 'Mum' }, id: 'C-10257', name: 'Meriadoc Brandybuck', email: 'merry@brandyhall.example', since: '2021-01-19',
    tier: 'SLV', count: 5, circle: ['Esmeralda Brandybuck', 'Peregrin Took', 'Frodo Baggins', 'Fredegar Bolger', 'Éowyn', 'Éomer'],
    cards: [{ brand: 'Visa', last4: '1881', exp: '02/29' }],
    notes: 'Goes by "Merry". Scheduled orders often placed a day ahead.',
    orders: { 0: { placed: '2026-12-11T08:40', status: 'Processing', occasion: 'Birthday', to: 'Esmeralda Brandybuck', requested: '2026-12-12' } },
  },
  {
    calls: { 'Paladin Took': 'Dad' }, id: 'C-10262', name: 'Peregrin Took', email: 'pippin.took@greatsmials.example', since: '2021-02-02',
    tier: 'STD', count: 5, circle: ['Paladin Took', 'Meriadoc Brandybuck', 'Beregond', 'Frodo Baggins'],
    cards: [{ brand: 'Discover', last4: '1117', exp: '06/27' }],
    notes: 'Has placed duplicate orders by accident (see 11/19). Please read back phone orders before submitting.',
    orders: {
      0: { placed: '2026-12-07T15:02', status: 'Delivered' },
      1: { placed: '2026-11-19T20:14', status: 'Cancelled', occasion: 'Birthday', to: 'Meriadoc Brandybuck', main: 'LF-SUN-01', addons: ['AD-BAL-HB', 'AD-PIP-01'], channel: 'Mobile App' },
      2: { placed: '2026-11-19T20:11', status: 'Delivered', occasion: 'Birthday', to: 'Meriadoc Brandybuck', main: 'LF-SUN-01', addons: ['AD-BAL-HB', 'AD-PIP-01'], channel: 'Mobile App', instructions: 'Surprise — please do not call ahead' },
    },
  },
  {
    id: 'C-10279', name: 'Bilbo Baggins', email: 'bilbo@rivendell.example', since: '2003-09-22',
    tier: 'GLD', count: 6, circle: ['Frodo Baggins', 'Elrond Half-elven', 'Arwen Undómiel', 'Glóin', 'Samwise Gamgee'],
    cards: [{ brand: 'Visa', last4: '3220', exp: '10/28' }],
    notes: 'Account moved from Bag End (Hobbiton) to Rivendell. Elderly customer; speak clearly on the phone. Enjoys long conversations.',
    orders: { 0: { placed: '2026-12-10T10:05', status: 'In Transit', occasion: 'Just Because', to: 'Arwen Undómiel' } },
  },
  {
    id: 'C-10283', name: 'Gandalf the Grey', email: 'mithrandir@istari.example', since: '2001-06-01',
    tier: 'STD', count: 4, circle: ['Frodo Baggins', 'Bilbo Baggins', 'Barliman Butterbur', 'Galadriel', 'Aragorn Elessar'],
    cards: [{ brand: 'American Express', last4: '8431', exp: '01/28' }],
    flags: ['NOADDR'],
    notes: 'No fixed address. Billing address is c/o The Prancing Pony, Bree. Arrives precisely when he means to; do not ask about his age.',
    orders: {
      0: {
        placed: '2026-12-10T08:47', status: 'Delivery Exception', occasion: 'Congratulations', to: 'Gandalf the Grey', main: 'LF-ORC-02',
        message: 'For the common room, with thanks for the usual discretion. — G.',
        exception: 'Delivery attempted — recipient not at address. Innkeeper states he "comes and goes."',
      },
    },
  },
  {
    id: 'C-10298', name: 'Aragorn Elessar', email: 'elessar@citadel.example', since: '2018-03-25',
    tier: 'GLD', count: 6, partner: 'Arwen Undómiel', circle: ['Arwen Undómiel', 'Elrond Half-elven', 'Faramir', 'Imrahil of Dol Amroth', 'Frodo Baggins'],
    cards: [
      { brand: 'Visa', last4: '1959', exp: '05/29' },
      { brand: 'Mastercard', last4: '5100', exp: '01/27' },
    ],
    flags: ['VIP'],
    notes: 'Previously listed under alias "Strider" (Bree account C-09912, merged 03/2018). VIP: route escalations to a supervisor.',
    orders: { 0: { placed: '2026-12-08T09:30', status: 'Out for Delivery', occasion: 'Anniversary', to: 'Arwen Undómiel', main: 'LF-RSE-24' } },
  },
  {
    id: 'C-10305', name: 'Arwen Undómiel', email: 'evenstar@citadel.example', since: '2018-05-01',
    tier: 'GLD', count: 4, partner: 'Aragorn Elessar', circle: ['Aragorn Elessar', 'Elrond Half-elven', 'Galadriel', 'Éowyn'],
    cards: [{ brand: 'Visa', last4: '0366', exp: '05/27' }],
    flags: ['VIP'],
    notes: '',
    orders: { 0: { placed: '2026-11-28T11:02', status: 'Delivered' } },
  },
  {
    calls: { Thranduil: 'Father' }, id: 'C-10311', name: 'Legolas Greenleaf', email: 'legolas@woodlandrealm.example', since: '2019-11-11',
    tier: 'SLV', count: 4, circle: ['Gimli son of Glóin', 'Thranduil', 'Aragorn Elessar', 'Galadriel'],
    cards: [{ brand: 'Mastercard', last4: '9424', exp: '07/28' }],
    notes: 'Orders frequently for Gimli son of Glóin (Aglarond). Customer asks that we "spare no flowers from Mirkwood."',
    orders: { 0: { placed: '2026-12-10T10:40', status: 'In Transit', occasion: 'Birthday', to: 'Thranduil' } },
  },
  {
    calls: { 'Glóin': 'Father' }, id: 'C-10326', name: 'Gimli son of Glóin', email: 'gimli@aglarond.example', since: '2019-12-02',
    tier: 'SLV', count: 5, circle: ['Galadriel', 'Galadriel', 'Galadriel', 'Legolas Greenleaf', 'Glóin'],
    cards: [{ brand: 'Discover', last4: '6011', exp: '12/27' }],
    notes: 'Standing preference: every arrangement for Lady Galadriel gets the Gold Ribbon Upgrade. Do not substitute silver.',
    orders: { 0: { placed: '2026-12-02T13:15', status: 'Delivered', occasion: 'Just Because', to: 'Galadriel', main: 'LF-ELN-01', addons: ['AD-RIB-GD'] } },
  },
  {
    id: 'C-10334', name: 'Faramir', email: 'faramir@ithilien.example', since: '2020-03-15',
    tier: 'SLV', count: 4, partner: 'Éowyn', circle: ['Éowyn', 'Beregond', 'Imrahil of Dol Amroth', 'Aragorn Elessar'],
    cards: [{ brand: 'Visa', last4: '6638', exp: '04/28' }],
    notes: 'Steward of Gondor, Prince of Ithilien. Billing and delivery share the Emyn Arnen address.',
    orders: { 0: { placed: '2026-11-14T19:48', status: 'Delivered' } },
  },
  {
    id: 'C-10347', name: 'Éowyn', email: 'eowyn@ithilien.example', since: '2020-03-15',
    tier: 'STD', count: 3, partner: 'Faramir', circle: ['Faramir', 'Éomer', 'Meriadoc Brandybuck'],
    cards: [{ brand: 'American Express', last4: '8042', exp: '03/28' }],
    notes: 'Same household as C-10334 (Faramir). Separate account and card.',
    orders: { 0: { placed: '2026-12-05T16:20', status: 'Delivered', occasion: 'Thank You', to: 'Meriadoc Brandybuck' } },
  },
  {
    id: 'C-10352', name: 'Éomer', email: 'eomer@meduseld.example', since: '2020-08-08',
    tier: 'STD', count: 3, circle: ['Éowyn', 'Aragorn Elessar', 'Imrahil of Dol Amroth', 'Meriadoc Brandybuck'],
    cards: [{ brand: 'Mastercard', last4: '2223', exp: '09/28' }],
    notes: '',
    orders: { 0: { placed: '2026-12-10T11:20', status: 'In Transit', occasion: 'Birthday', to: 'Éowyn' } },
  },
  {
    id: 'C-10368', name: 'Galadriel', email: 'galadriel@lorien.example', since: '2002-01-01',
    tier: 'GLD', count: 2, circle: ['Celeborn', 'Arwen Undómiel'],
    cards: [{ brand: 'American Express', last4: '1000', exp: '12/30' }],
    flags: ['VIP'],
    notes: 'VIP. Do not upsell. She already knows what she wants.',
    orders: { 0: { placed: '2026-10-30T07:05', status: 'Delivered', occasion: 'Just Because', to: 'Arwen Undómiel' } },
  },
  {
    id: 'C-10371', name: 'Elrond Half-elven', email: 'elrond@rivendell.example', since: '2002-02-14',
    tier: 'GLD', count: 3, circle: ['Arwen Undómiel', 'Bilbo Baggins', 'Galadriel', 'Celeborn'],
    cards: [{ brand: 'Visa', last4: '7710', exp: '06/29' }],
    flags: ['VIP'],
    notes: '',
    orders: { 0: { placed: '2026-11-21T12:10', status: 'Delivered' } },
  },
  {
    id: 'C-10385', name: 'Barliman Butterbur', email: 'barliman@prancingpony.example', since: '2016-07-04',
    tier: 'SLV', count: 7, circle: ['Barliman Butterbur'], business: 'The Prancing Pony',
    cards: [{ brand: 'Mastercard', last4: '8210', exp: '09/26' }],
    notes: 'Business account (The Prancing Pony). Weekly standing order for the common room. Card on file is EXPIRED — ask for updated card on next contact. Customer frequently forgets things.',
    occasionOverride: 'Standing Order',
    orders: { 0: { placed: '2026-12-10T09:30', status: 'Out for Delivery' } },
  },
  {
    id: 'C-10392', name: 'Rosie Cotton', email: 'rosie.cotton@shiremail.example', since: '2021-05-30',
    tier: 'STD', count: 3, circle: ['Samwise Gamgee', 'Frodo Baggins', 'Mrs. Maggot'],
    cards: [{ brand: 'Visa', last4: '3005', exp: '07/27' }],
    notes: '',
    orders: { 0: { placed: '2026-12-03T10:15', status: 'Delivered', to: 'Samwise Gamgee' } },
  },
  {
    id: 'C-10406', name: 'Lobelia Sackville-Baggins', email: 'lobelia.sb@hardbottle.example', since: '2017-10-12',
    tier: 'STD', count: 5, circle: ['Lobelia Sackville-Baggins'],
    cards: [{ brand: 'Discover', last4: '0009', exp: '02/28' }],
    flags: ['WATCH'],
    notes: 'REFUND WATCHLIST. Multiple refunds in the last 90 days. Supervisor approval recommended before issuing further refunds. Has asked twice whether we deliver to Bag End "for when it is vacant."',
    orders: {
      0: { placed: '2026-12-06T09:55', status: 'Delivered', occasion: 'Just Because' },
      1: {
        occasion: 'Just Because',
        refund: { amount: 'full', reason: 'R04', by: 'asmith', note: 'Customer states the roses "looked at her funny." Full refund approved by supervisor to avoid escalation.' },
      },
      3: { occasion: 'Just Because', refund: { amount: 1499, reason: 'R02', by: 'jlopez', note: 'Delivered 40 minutes after requested window. Delivery fee refunded.' } },
    },
  },
  {
    id: 'C-10413', name: 'Tom Bombadil', email: 'tom@oldforest.example', since: '2001-01-01',
    tier: 'STD', count: 4, partner: 'Goldberry', circle: ['Goldberry'],
    cards: [{ brand: 'Visa', last4: '5556', exp: '11/29' }],
    notes: 'Always orders for Goldberry. Pays promptly. Phone calls tend to turn into songs; allow extra handle time.',
    mainOverride: 'LF-WTL-01',
    orders: { 0: { placed: '2026-11-30T08:20', status: 'Delivered', occasion: 'Just Because' } },
  },
  {
    calls: { 'Mrs. Maggot': 'dear' }, id: 'C-10427', name: 'Farmer Maggot', email: 'f.maggot@bamfurlong.example', since: '2022-08-19',
    tier: 'STD', count: 3, partner: 'Mrs. Maggot', circle: ['Mrs. Maggot', 'Samwise Gamgee', 'Frodo Baggins'],
    cards: [{ brand: 'Mastercard', last4: '0505', exp: '10/27' }],
    flags: ['CALLAHEAD'],
    notes: 'Dogs on premises (Grip, Fang and Wolf). Drivers must call ahead before entering the farm.',
    orders: {
      0: {
        placed: '2026-12-11T08:05', status: 'Delivery Exception', occasion: 'Anniversary', to: 'Mrs. Maggot', channel: 'Phone',
        instructions: 'CALL AHEAD — dogs on property',
        exception: 'Delivery attempted — driver unable to reach door (dogs loose on property, no answer on call-ahead).',
      },
    },
  },
  {
    id: 'C-10434', name: 'Fredegar Bolger', email: 'fatty.bolger@crickhollow.example', since: '2023-03-03',
    tier: 'STD', count: 3, circle: ['Meriadoc Brandybuck', 'Frodo Baggins', 'Peregrin Took'],
    cards: [{ brand: 'Visa', last4: '9995', exp: '08/27' }],
    notes: '',
    orders: { 0: { placed: '2026-11-25T14:45', status: 'Delivered' } },
  },
  {
    id: 'C-10449', name: 'Saruman', email: 'saruman.white@orthanc.example', since: '2015-02-28',
    tier: 'STD', count: 3, circle: ['Gríma Wormtongue', 'Saruman'],
    cards: [{ brand: 'American Express', last4: '9999', exp: '04/27' }],
    flags: ['FRAUD'], accountStatus: 'Suspended',
    notes: 'ACCOUNT SUSPENDED pending fraud review (RiskOps case RK-20194). Chargeback filed on a prior order. Do not issue refunds or credits. Customer insists his name is "Saruman of Many Colours" and asked us to update it. Do not update.',
    orders: {
      0: { placed: '2026-12-09T23:40', status: 'On Hold', occasion: 'Congratulations', to: 'Saruman', main: 'LF-RSE-24', addons: ['AD-CHC-12'], message: 'To myself. Well deserved. — S.' },
      1: { chargeback: true, occasion: 'Thank You', to: 'Gríma Wormtongue' },
    },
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
  return kind === 'fleet' ? `LKF-${R.digits(8)}` : `SWL ${R.digits(4)} ${R.digits(4)} ${R.digits(4)}`;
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

function buildFulfillment(o, spec, R) {
  const svc = SERVICES[o.serviceKind];
  const [designer, designerUser] = R.pick(DESIGNERS);
  const dest = `${o.recipient.town}, ${o.recipient.region}`;
  const ev = [];
  const hist = [];
  let estDelivery = null;
  let deliveredAt = null;
  let exception = null;
  const pod = proofOfDelivery(o, R);

  if (o.status === 'Cancelled') {
    hist.push({ at: addMin(o.placed, 34), text: 'Order cancelled before design started (customer request)', user: 'mkhan' });
    return { events: [], history: hist, estDelivery, deliveredAt, exception };
  }
  if (o.status === 'On Hold') {
    hist.push({ at: addMin(o.placed, 2), text: 'Order placed on hold — account flagged by RiskOps (case RK-20194)', user: 'riskops' });
    hist.push({ at: addMin(o.placed, 3), text: 'Fulfillment suspended pending fraud review', user: 'system' });
    return { events: [], history: hist, estDelivery: null, deliveredAt, exception };
  }

  if (o.serviceKind === 'fleet') {
    const start = spec.requested ? at(parse(spec.requested), 0, 8, 30) : o.placed.getHours() < 13 ? o.placed : at(o.placed, 1, 8, 30);
    const studio = 'Hobbiton, SH';
    const van = R.int(2, 9);
    const driver = R.pick(DRIVERS);
    estDelivery = at(start, 0, 17, 0);
    ev.push({ at: addMin(start, 4), loc: studio, text: 'Order received at Larkspur Studio', stage: 0 });
    ev.push({ at: addMin(start, 38), loc: studio, text: `Arrangement in progress (designer: ${designer})`, stage: 1 });
    ev.push({ at: addMin(start, 121), loc: studio, text: 'Quality check passed — wrapped and hydrated', stage: 2 });
    ev.push({ at: addMin(start, 150), loc: studio, text: `Loaded on delivery cart #${van}`, stage: 2 });
    const out = addMin(start, 162);
    ev.push({ at: out, loc: dest, text: `Out for delivery (driver: ${driver})`, stage: 3 });
    const dAt = addMin(start, 162 + R.int(45, 140));

    hist.push({ at: addMin(start, 4), text: 'Assigned to Larkspur Studio, Hobbiton', user: 'system' });
    hist.push({ at: addMin(start, 121), text: `Arrangement completed by ${designer}`, user: designerUser });
    hist.push({ at: addMin(start, 150), text: `Dispatched via ${svc.carrier} — ${o.tracking}`, user: 'system' });

    if (o.status === 'Delivery Exception') {
      const attempt = addMin(out, 34);
      const re = nextBusinessDay(attempt);
      ev.push({ at: attempt, loc: dest, text: spec.exception, stage: 3, exception: true });
      ev.push({ at: addMin(attempt, 46), loc: studio, text: 'Returned to Larkspur Studio — re-hydrated and held in cooler', stage: 3, exception: true });
      ev.push({ at: addMin(attempt, 48), loc: studio, text: `Redelivery scheduled for ${shortDay(re)}`, stage: 3, exception: true });
      exception = `${spec.exception} Redelivery scheduled ${shortDay(re)}.`;
      estDelivery = at(re, 0, 17, 0);
      hist.push({ at: attempt, text: 'Carrier exception logged: delivery attempt failed', user: 'system' });
    } else {
      ev.push({ at: dAt, loc: dest, text: `Delivered — ${pod}`, stage: 4 });
      if (o.status === 'Delivered') {
        deliveredAt = dAt;
        hist.push({ at: dAt, text: `Delivered — ${pod}`, user: 'system' });
      }
    }
  } else {
    const region = o.recipient.region;
    const sameDay = o.placed.getHours() < 12;
    const S = sameDay ? o.placed : at(o.placed, 1, 8, 0);
    const d = TRANSIT_DAYS[region] || 2;
    const labelAt = sameDay ? addMin(o.placed, 95) : at(S, 0, 9, 5);
    const origin = 'Hobbiton, SH';
    estDelivery = at(S, d, 20, 0);
    ev.push({ at: labelAt, loc: origin, text: 'Shipping label created — awaiting pickup', stage: 0 });
    ev.push({ at: at(S, 0, 16, R.int(10, 50)), loc: origin, text: 'Picked up by Swiftline Courier', stage: 1 });
    ev.push({ at: at(S, 0, 21, R.int(5, 50)), loc: origin, text: 'Departed Swiftline facility', stage: 2 });
    const hubs = d >= 2 ? ['Bree, BR'] : [];
    if (d >= 3) hubs.push(SECOND_HUB[region] || 'Bree, BR');
    hubs.forEach((hub, i) => {
      ev.push({ at: at(S, i + 1, 2, R.int(5, 40)), loc: hub, text: 'Arrived at Swiftline hub', stage: 2 });
      ev.push({ at: at(S, i + 1, 2, 50), loc: hub, text: `Cold-chain check passed (${R.int(35, 38)}°F)`, stage: 2 });
      ev.push({ at: at(S, i + 1, 6, R.int(10, 50)), loc: hub, text: 'Departed Swiftline hub', stage: 2 });
    });
    const facility = DEST_FACILITY[region];
    ev.push({ at: at(S, d, 3, R.int(5, 40)), loc: facility, text: 'Arrived at destination facility', stage: 2 });
    ev.push({ at: at(S, d, 3, 48), loc: facility, text: `Cold-chain check passed (${R.int(35, 38)}°F)`, stage: 2 });
    ev.push({ at: at(S, d, 7, R.int(15, 55)), loc: dest, text: 'Out for delivery', stage: 3 });
    const dAt = at(S, d, R.int(10, 16), R.int(0, 59));

    hist.push({ at: addMin(o.placed, 3), text: 'Assigned to Larkspur Studio, Hobbiton (Swiftline dock)', user: 'system' });
    hist.push({ at: addMin(labelAt, -22), text: `Arrangement completed by ${designer}`, user: designerUser });
    hist.push({ at: labelAt, text: `Shipped via ${svc.carrier} — ${o.tracking}`, user: 'system' });

    if (o.status === 'Delivery Exception') {
      const attempt = at(S, d, 9, 42);
      const re = nextBusinessDay(attempt);
      ev.push({ at: attempt, loc: dest, text: spec.exception, stage: 3, exception: true });
      ev.push({ at: at(S, d, 11, 10), loc: facility, text: 'Returned to Swiftline facility — held in chilled storage', stage: 3, exception: true });
      ev.push({ at: at(S, d, 11, 12), loc: facility, text: `Redelivery scheduled for ${shortDay(re)}`, stage: 3, exception: true });
      exception = `${spec.exception} Redelivery scheduled ${shortDay(re)}.`;
      estDelivery = at(re, 0, 20, 0);
      hist.push({ at: attempt, text: 'Carrier exception logged: delivery attempt failed', user: 'system' });
    } else {
      ev.push({ at: dAt, loc: dest, text: `Delivered — ${pod}`, stage: 4 });
      if (o.status === 'Delivered') {
        deliveredAt = dAt;
        hist.push({ at: dAt, text: `Delivered — ${pod}`, user: 'system' });
      }
    }
  }

  const maxStage = { Processing: -1, 'In Transit': 2, 'Out for Delivery': 3, 'Delivery Exception': 3, Delivered: 4 }[o.status];
  let events = ev.filter((e) => e.stage <= maxStage);
  if (o.status !== 'Delivered') events = events.filter((e) => e.at <= DATA_NOW);
  if (o.status === 'In Transit') events = events.filter((e) => e.text !== 'Arrived at destination facility' || e.at <= DATA_NOW);

  let history = hist;
  if (o.status === 'Processing') {
    history = hist.filter((h) => !/^(Shipped|Dispatched|Arrangement completed)/.test(h.text));
    history.push({ at: addMin(o.placed, 6), text: `Scheduled for delivery ${shortDay(estDelivery)}`, user: 'system' });
  }
  return { events, history, estDelivery, deliveredAt, exception };
}

function buildOrder(c, idx, placed, spec, R) {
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
  const serviceKind = ['SH', 'BK'].includes(recipient.region) ? 'fleet' : 'swift';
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
  const hasTracking = !['Processing', 'Cancelled', 'On Hold'].includes(status);

  const o = {
    id: null,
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
  o.deliveredAt = f.deliveredAt;
  o.exception = f.exception;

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
    o.refunds.push({
      id: `RF-${R.alnum(6)}`, amount: total, reason: 'R06', case: `CS-${R.digits(6)}`,
      note: 'Customer placed the same order twice from the mobile app. Cancelled before design started.',
      notify: true, by: 'mkhan', at: addMin(placed, 36),
    });
  }
  if (spec.refund) {
    const base = o.deliveredAt || placed;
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
  const c = {
    id: spec.id,
    name: spec.name,
    sign: a.call && a.call !== 'Lady Galadriel' && a.call !== 'Gaffer' ? a.call : spec.name.split(' ')[0],
    email: spec.email,
    phone: a.phone,
    address: { company: spec.business || a.company || '', street: a.street, town: a.town, region: a.region, postcode: a.postcode },
    since: parse(spec.since),
    tier: spec.tier,
    flags: spec.flags || [],
    status: spec.accountStatus || 'Active',
    partner: spec.partner || null,
    circle: spec.circle,
    calls: spec.calls || {},
    cards: spec.cards,
    notes: spec.notes,
    occasionOverride: spec.occasionOverride,
    mainOverride: spec.mainOverride,
    marketingOptIn: R.chance(0.6),
    orders: [],
  };
  let placed = null;
  for (let i = 0; i < spec.count; i++) {
    const os = spec.orders?.[i] || {};
    if (os.placed) placed = parse(os.placed);
    else if (placed === null) placed = at(new Date(2026, 11, 1), 0, 12, 0);
    else if (c.occasionOverride === 'Standing Order') placed = at(placed, -7, 9, R.int(0, 40));
    else placed = at(placed, -R.int(14, 48), R.int(7, 20), R.int(0, 59));
    c.orders.push(buildOrder(c, i, placed, os, R));
  }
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
    o.id = `LF-${n}`;
  }
}
ALL_ORDERS.reverse(); // newest first

export const ORDERS = new Map(ALL_ORDERS.map((o) => [o.id, o]));
export const CUSTOMERS_BY_ID = new Map(CUSTOMERS.map((c) => [c.id, c]));

/** Supervisor code required for refunds over $100. Published in the Message of the Day and Help. */
export const SUPERVISOR_CODE = 'MELLON';
export const SUPERVISOR_THRESHOLD = 10000;
