class Raw {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}
export const raw = (s) => new Raw(s);

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const render = (v) => {
  if (v === null || v === undefined || v === false || v === true) return '';
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(render).join('');
  return String(v).replace(/[&<>"']/g, (c) => ENTITIES[c]);
};

/** Template tag that escapes all values, except the result of another html`` tag. */
export const html = (strings, ...values) =>
  new Raw(strings.reduce((out, s, i) => out + render(values[i - 1]) + s));
