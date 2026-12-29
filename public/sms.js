// Shared by the server and the browser. Keep this file free of Node and DOM APIs.

const GSM_BASIC = new Set(
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?' +
  '¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà');
const GSM_EXTENDED = new Set('^{}\\[~]|€\f');

/** Counts the SMS parts that a text uses. The operator charges for each part. */
export function countParts(text) {
  const chars = [...text];
  const special = [...new Set(chars.filter((c) => !GSM_BASIC.has(c) && !GSM_EXTENDED.has(c)))];
  const unicode = special.length > 0;
  const width = (c) => (unicode ? c.length : GSM_EXTENDED.has(c) ? 2 : 1);
  const [single, multi] = unicode ? [70, 67] : [160, 153];
  const length = chars.reduce((n, c) => n + width(c), 0);
  if (length <= single) return { parts: length ? 1 : 0, length, limit: single, unicode, special };
  // A character that uses two units cannot be divided between two parts.
  let parts = 1;
  let used = 0;
  for (const c of chars) {
    if (used + width(c) > multi) { parts++; used = 0; }
    used += width(c);
  }
  return { parts, length, limit: parts * multi, unicode, special };
}

/** Converts a phone number to +<country><number>. Returns null if the number is not usable. */
export function normalizePhone(input) {
  const raw = String(input ?? '').trim();
  if (!/^[+\d(][\d\s().\-/]*$/.test(raw)) return null;
  let digits = raw.replace(/\D/g, '');
  let international = raw.startsWith('+');
  if (!international && digits.startsWith('00')) { digits = digits.slice(2); international = true; }
  if (!international) {
    if (/^08\d{8}$/.test(digits)) digits = '264' + digits.slice(1);
    else if (/^8\d{8}$/.test(digits)) digits = '264' + digits; // a spreadsheet removed the 0
    else if (!digits.startsWith('264')) return null;
  }
  if (digits.startsWith('264')) {
    digits = digits.replace(/^2640/, '264');
    return /^2648\d{8}$/.test(digits) ? '+' + digits : null; // Namibian mobile numbers only
  }
  return /^[1-9]\d{7,14}$/.test(digits) ? '+' + digits : null;
}

/** MTC gives numbers that start with 081. */
export function networkOf(phone) {
  if (phone.startsWith('+26481')) return 'mtc';
  return phone.startsWith('+264') ? 'other' : 'international';
}

function splitLine(line, separator) {
  const cells = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && !cell.trim()) { quoted = true; cell = ''; }
    else if (separator.test(c)) { cells.push(cell.trim()); cell = ''; }
    else cell += c;
  }
  cells.push(cell.trim());
  return cells;
}

/**
 * Reads recipients from pasted text or from a CSV file. A line can be a number,
 * "number, name", "name, number", or a list of numbers. A header line is optional.
 */
export function parseRecipients(text) {
  const recipients = new Map();
  const invalid = [];
  let duplicates = 0;
  let phoneColumn = -1;
  let nameColumn = -1;
  let first = true;
  for (const line of String(text ?? '').replace(/^\uFEFF/, '').split(/\r\n|\n|\r/)) {
    if (!line.trim()) continue;
    const cells = splitLine(line, /[,;\t]/);
    if (first) {
      first = false;
      const column = (re) => cells.findIndex((c) => re.test(c));
      const phone = column(/phone|mobile|cell|number|msisdn|\btel/i);
      if (phone >= 0 && !cells.some((c) => /\d{5}/.test(c))) {
        phoneColumn = phone;
        nameColumn = column(/name/i);
        continue;
      }
    }
    const candidates = phoneColumn >= 0 ? [cells[phoneColumn] ?? ''] : cells;
    const phones = [];
    const bad = [];
    for (const cell of candidates) {
      const phone = normalizePhone(cell);
      if (phone) phones.push(phone);
      else if (/^[+\d][\d\s().\-/]{5,}$/.test(cell)) bad.push(cell);
    }
    if (!phones.length && !bad.length) bad.push(line.trim());
    invalid.push(...bad);
    const name = nameColumn >= 0
      ? cells[nameColumn] ?? ''
      : phoneColumn >= 0 ? '' : cells.find((c) => /\p{L}/u.test(c)) ?? '';
    for (const phone of phones) {
      if (recipients.has(phone)) {
        duplicates++;
        if (!recipients.get(phone).name) recipients.get(phone).name = name;
      } else recipients.set(phone, { phone, name });
    }
  }
  return { recipients: [...recipients.values()], invalid, duplicates };
}

const NAME_FIELD = /\{name(?:\|([^{}]*))?\}/gi;

/** Puts the recipient name in the text. "{name|customer}" gives a word to use if there is no name. */
export function personalize(template, name) {
  return template.replace(NAME_FIELD, (_, fallback) => name || fallback || '');
}

/** True if the text needs a name and gives no other word to use. */
export function needsName(template) {
  return [...template.matchAll(NAME_FIELD)].some((m) => !m[1]);
}
