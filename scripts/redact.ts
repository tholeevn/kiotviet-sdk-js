// Fixture redactor. Replaces personal data with fakes, deterministically within one run:
// the same phone always maps to the same fake (09000000NN), the same email to user<n>@example.com.

const REDACTED = '<redacted>';

const PERSONAL_KEYS = new Set(
  [
    'customerName', 'soldByName', 'receiver', 'userName', 'givenName', 'contactNumber',
    'contactNumberEInvoice', 'mobilePhone', 'phone', 'email', 'emailEInvoice', 'address',
    'addressEInvoice', 'taxCode', 'organization', 'nameEInvoice', 'buyerNameEInvoice',
    'birthDate', 'comments', 'comment', 'passportNumber', 'IdentificationNumber',
    'bankNumberEinv', 'accountNumber', 'psidFacebook',
    'note', 'locationName', 'wardName', 'bankAccount',
  ].map((k) => k.toLowerCase()),
);
const SECRET_KEY = /token|secret|authorization/i;
const HL_TEST_DESCRIPTION = '[HL:HLTEST-';
// VN mobile: 0 / 84 / +84, then 3|5|7|8|9, then 8 digits (optional separators), digit-bounded.
const EMBEDDED_PHONE = /(?<!\d)(?:\+?84|0)[\s.-]?[35789](?:[\s.-]?\d){8}(?!\d)/g;
const EMAIL = /[^\s@"',;:<>]+@[^\s@"',;:<>]+\.[^\s@"',;:<>]+/g;

const phones = new Map<string, string>();
const emails = new Map<string, string>();

export function resetRedaction(): void {
  phones.clear();
  emails.clear();
}

function fakePhone(s: string): string {
  const digits = s.replace(/\D/g, '').replace(/^84/, '0');
  let v = phones.get(digits);
  if (!v) {
    v = `09000000${String(phones.size + 1).padStart(2, '0')}`;
    phones.set(digits, v);
  }
  return v;
}

function fakeEmail(s: string): string {
  const k = s.toLowerCase();
  let v = emails.get(k);
  if (!v) {
    v = `user${emails.size + 1}@example.com`;
    emails.set(k, v);
  }
  return v;
}

function isFake(s: string): boolean {
  return /^09000000\d\d$/.test(s) || /^user\d+@example\.com$/.test(s);
}

function looksLikePhone(s: string): boolean {
  if (!/^\+?[\d\s.()-]+$/.test(s)) return false;
  const d = s.replace(/\D/g, '');
  return d.length >= 9 && d.length <= 12;
}

/** Applied to every string: replaces phones and emails embedded in free text. */
function sweep(s: string): string {
  return s
    .replace(EMAIL, (m) => (isFake(m) ? m : fakeEmail(m)))
    .replace(EMBEDDED_PHONE, (m) => (isFake(m) ? m : fakePhone(m)));
}

function fakeValue(s: string): string {
  if (isFake(s)) return s;
  if (s.includes('@')) return fakeEmail(s);
  if (looksLikePhone(s)) return fakePhone(s);
  return REDACTED;
}

/** Everything under a personal key is replaced, recursively. null and '' stay as they are. */
function scrubPersonal(v: unknown): unknown {
  if (v === null || v === undefined || v === '') return v;
  if (typeof v === 'string') return fakeValue(v);
  if (typeof v === 'number' || typeof v === 'boolean') return REDACTED;
  if (Array.isArray(v)) return v.map(scrubPersonal);
  if (typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v)) out[k] = SECRET_KEY.test(k) ? REDACTED : scrubPersonal(val);
    return out;
  }
  return v;
}

// Any of these keys marks a customer object (KiotViet may omit null fields, so do not rely on phone/tax code alone).
const CUSTOMER_MARKERS = new Set(
  [
    'contactNumber', 'taxCode', 'email', 'address', 'gender', 'birthDate', 'debt', 'totalRevenue',
    'totalInvoiced', 'rewardPoint', 'organization', 'groups', 'customerGroupDetails',
  ].map((k) => k.toLowerCase()),
);

function isCustomerLike(o: Record<string, unknown>): boolean {
  const keys = Object.keys(o).map((k) => k.toLowerCase());
  return keys.some((k) => CUSTOMER_MARKERS.has(k));
}

export function redact(v: unknown): unknown {
  if (typeof v === 'string') return sweep(v);
  if (Array.isArray(v)) return v.map(redact);
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const customer = isCustomerLike(o);
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(o)) {
      const lk = k.toLowerCase();
      if (SECRET_KEY.test(k)) out[k] = REDACTED;
      else if (PERSONAL_KEYS.has(lk) || (lk === 'name' && customer)) out[k] = scrubPersonal(val);
      else if (lk === 'description' && typeof val === 'string' && val !== '') {
        out[k] = val.startsWith(HL_TEST_DESCRIPTION) ? val : REDACTED;
      } else out[k] = redact(val);
    }
    return out;
  }
  return v;
}
