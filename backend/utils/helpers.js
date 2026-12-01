const domainMap = require('../domainMap.json');
const { resolveProduct } = require('../productCampaigns');
const { BACKEND_BASE_URL } = require('./config');

function findProductColumn(keys) {
  return keys.find(k => {
    const normalized = String(k || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');

    return ['product', 'product_type', 'product_name'].includes(normalized);
  });
}

function normalizeLeadProduct(product) {
  return product ? resolveProduct(product) : resolveProduct();
}

function isWhatsAppEnabled() {
  return process.env.ENABLE_WHATSAPP === "true";
}

function logWhatsAppDisabled() {
  console.log("WhatsApp module disabled via ENABLE_WHATSAPP flag");
}

function isTemporaryTunnelUrl(url) {
  return /ngrok(?:-free)?\.|trycloudflare\.com/i.test(String(url || ""));
}

function hasPublicBackendUrl() {
  // DEV TESTING ONLY: Bypassing temporary URL restriction
  // to allow tracking testing on localhost/ngrok
  return (
    process.env.ENABLE_CLICK_TRACKING_LINKS === "true" &&
    Boolean(BACKEND_BASE_URL)
  );
}

function getCookieValue(req, name) {
  const cookies = String(req.headers.cookie || "")
    .split(";")
    .map(cookie => cookie.trim());

  const match =
    cookies.find(cookie => cookie.startsWith(`${name}=`));

  return match
    ? decodeURIComponent(match.slice(name.length + 1))
    : null;
}

function getFirstName(name) {
  if (!name) return "there";

  const cleanedName = String(name)
    .replace(/[,|()/\\-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleanedName) return "there";

  return cleanedName.split(" ")[0];
}

function detectIndustry(email) {
  const domain = email.split("@")[1]?.toLowerCase();
  if (!domain) return "generic";

  if (domainMap[domain]) return domainMap[domain];

  const itKeywords = [
    "tech", "software", "systems", "cloud", "data", "consulting",
    "infosys", "accenture", "cognizant", "capgemini", "zoho", "oracle",
    "ibm", "deloitte", "wipro", "hcl", "tcs", "digital", "solutions",
    "cyber", "enterprise", "network", "analytics", "innovations", "labs"
  ];

  const recruitmentKeywords = [
    "staff", "recruit", "talent", "hr", "hire", "workforce", "placement", "randstad"
  ];

  const bpoKeywords = [
    "bpo", "support", "customer", "service", "outsourcing", "concentrix"
  ];

  if (itKeywords.some(kw => domain.includes(kw))) return "it_services";
  if (recruitmentKeywords.some(kw => domain.includes(kw))) return "recruitment";
  if (bpoKeywords.some(kw => domain.includes(kw))) return "bpo";

  return "generic";
}

const delay = ms =>
  new Promise(resolve => setTimeout(resolve, ms));

function randomDelayMs(minMinutes, maxMinutes) {
  const minMs = minMinutes * 60 * 1000;
  const maxMs = maxMinutes * 60 * 1000;

  return Math.floor(
    Math.random() *
    (maxMs - minMs + 1) +
    minMs
  );
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ---- Countries we work in (one list used for leads, import, WhatsApp) ----
const COUNTRIES = [
  ['India', '91'], ['Malaysia', '60'], ['Singapore', '65'], ['France', '33'], ['United Kingdom', '44'],
  ['Canada', '1'], ['Australia', '61'], ['Philippines', '63'], ['South Africa', '27'],
  ['United Arab Emirates', '971'], ['Netherlands', '31'], ['Ireland', '353'], ['Germany', '49'], ['Italy', '39'],
];
const COUNTRY_ALIASES = {
  uk: 'United Kingdom', gb: 'United Kingdom', 'great britain': 'United Kingdom', england: 'United Kingdom',
  uae: 'United Arab Emirates', dubai: 'United Arab Emirates',
  ph: 'Philippines', sg: 'Singapore', my: 'Malaysia', au: 'Australia', ca: 'Canada', za: 'South Africa',
  'the netherlands': 'Netherlands', holland: 'Netherlands', nl: 'Netherlands', fr: 'France', de: 'Germany', ie: 'Ireland',
};

// "uk" / "UAE" / "india " -> the standard name. Unknown text is kept as typed. Empty -> ''.
function normalizeCountry(value) {
  const v = String(value || '').trim();
  if (!v) return '';
  const key = v.toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ');
  const hit = COUNTRIES.find(([name]) => name.toLowerCase() === key);
  return hit ? hit[0] : (COUNTRY_ALIASES[key] || v);
}

// Country code to put in front of a 10-digit national number. India when the country is empty or unknown.
function dialCodeFor(country) {
  const hit = COUNTRIES.find(([name]) => name === normalizeCountry(country));
  return hit ? hit[1] : '91';
}

// ISO code -> our standard country name (only the countries we work in)
const ISO_TO_COUNTRY = {
  IN: 'India', MY: 'Malaysia', SG: 'Singapore', FR: 'France', GB: 'United Kingdom', GG: 'United Kingdom', JE: 'United Kingdom', IM: 'United Kingdom',
  CA: 'Canada', AU: 'Australia', PH: 'Philippines', ZA: 'South Africa', AE: 'United Arab Emirates', NL: 'Netherlands',
  IE: 'Ireland', DE: 'Germany', IT: 'Italy',
};

let _lib = null;
function phoneLib() {
  if (_lib === null) {
    try { _lib = require('libphonenumber-js/min'); } catch (e) { _lib = false; }
  }
  return _lib || null;
}

// Country from a phone number written with its country code (+65..., 0065...). Blank if unknown or not one of our countries.
function countryFromPhone(phone) {
  let raw = String(phone || '').trim();
  if (!raw) return '';
  const hasCode = /^(\+|00)/.test(raw);
  const digits = raw.replace(/\D/g, '').replace(/^00/, '');
  if (!digits) return '';
  if (!hasCode && digits.length === 10) return 'India';   // same assumption the WhatsApp sender already makes
  const lib = phoneLib();
  if (lib) {
    try {
      const parsed = lib.parsePhoneNumberFromString('+' + digits);
      if (parsed && parsed.country && ISO_TO_COUNTRY[parsed.country]) return ISO_TO_COUNTRY[parsed.country];
      if (parsed && parsed.country) return '';   // a real country, but not one we work in (e.g. USA)
    } catch (e) { /* fall through to the table below */ }
  }
  // fallback table (used only if the library is missing); +1 stays blank because US and Canada share it
  const byLength = [...COUNTRIES].filter(([, dial]) => dial !== '1').sort((a, b) => b[1].length - a[1].length);
  const hit = byLength.find(([, dial]) => digits.startsWith(dial) && digits.length >= dial.length + 7);
  return hit ? hit[0] : '';
}

// Country named inside free text such as an address or "Toronto, Canada". Blank if none of our countries is found.
const CITY_HINTS = [
  ['Canada', ['toronto', 'vancouver', 'montreal', 'ottawa', 'calgary', 'edmonton', 'mississauga']],
  ['Singapore', ['singapore']],
  ['Malaysia', ['kuala lumpur', 'penang', 'johor', 'selangor', 'petaling jaya']],
  ['United Kingdom', ['london', 'manchester', 'birmingham', 'leeds', 'glasgow', 'edinburgh', 'bristol', 'liverpool']],
  ['Australia', ['sydney', 'melbourne', 'brisbane', 'perth', 'adelaide', 'canberra']],
  ['Philippines', ['manila', 'cebu', 'davao', 'makati', 'quezon', 'taguig']],
  ['South Africa', ['johannesburg', 'cape town', 'durban', 'pretoria']],
  ['United Arab Emirates', ['dubai', 'abu dhabi', 'sharjah']],
  ['Netherlands', ['amsterdam', 'rotterdam', 'the hague', 'utrecht', 'eindhoven']],
  ['Ireland', ['dublin', 'cork', 'galway', 'limerick']],
  ['Germany', ['berlin', 'munich', 'frankfurt', 'hamburg', 'cologne']],
  ['Italy', ['milan', 'rome', 'turin', 'naples']],
  ['France', ['paris', 'lyon', 'marseille', 'toulouse']],
  ['India', ['bengaluru', 'bangalore', 'mumbai', 'delhi', 'hyderabad', 'chennai', 'pune', 'kolkata', 'gurgaon', 'gurugram', 'noida', 'ahmedabad', 'coimbatore']],
];
function countryFromText(text) {
  const t = ' ' + String(text || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ') + ' ';
  if (t.trim() === '') return '';
  // 1) a country name or alias written out
  const names = [...COUNTRIES.map(([n]) => n.toLowerCase()), ...Object.keys(COUNTRY_ALIASES).filter(k => k.length > 2)];
  const sorted = names.sort((a, b) => b.length - a.length);
  for (const n of sorted) {
    if (t.includes(' ' + n + ' ')) return normalizeCountry(n);
  }
  // 2) a well-known city
  for (const [country, cities] of CITY_HINTS) {
    if (cities.some(c => t.includes(' ' + c + ' '))) return country;
  }
  return '';
}

// One place that decides a lead's country. Order: typed/imported country, then address/location text, then phone number.
function detectCountry({ country, address, location, phone, whatsapp } = {}) {
  return normalizeCountry(country)
    || countryFromText(location)
    || countryFromText(address)
    || countryFromPhone(phone)
    || countryFromPhone(whatsapp)
    || '';
}

module.exports = {
  COUNTRIES,
  normalizeCountry,
  dialCodeFor,
  countryFromPhone,
  countryFromText,
  detectCountry,
  findProductColumn,
  normalizeLeadProduct,
  isWhatsAppEnabled,
  logWhatsAppDisabled,
  isTemporaryTunnelUrl,
  hasPublicBackendUrl,
  getCookieValue,
  getFirstName,
  detectIndustry,
  delay,
  randomDelayMs,
  escapeHtml
};
