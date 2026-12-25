import { createHash, randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { promisify } from 'node:util';
import { countParts, needsName, networkOf, normalizePhone, parseRecipients, personalize } from '../public/sms.js';
import * as defaultGateway from './gateway.js';
import { fromLocalInput } from './time.js';
import * as views from './views.js';
import { Worker } from './worker.js';

const scrypt = promisify(scryptCb);
const SESSION_DAYS = 30;
const MAX_BODY = 5_000_000;
const MAX_RECIPIENTS = 20_000;
const MAX_PARTS = 10;
const PAGE = 100;
const ASSETS = { 'style.css': 'text/css', 'app.js': 'text/javascript', 'sms.js': 'text/javascript', 'icon.svg': 'image/svg+xml' };
const HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'cache-control': 'no-store',
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const sha = (s) => createHash('sha256').update(s).digest('hex');
async function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  return `${salt}:${(await scrypt(password, salt, 32)).toString('hex')}`;
}
async function checkPassword(password, stored) {
  const actual = await hashPassword(password, stored.split(':')[0]);
  return timingSafeEqual(Buffer.from(actual), Buffer.from(stored));
}

async function readForm(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'The list is too large. Divide it into smaller lists.');
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

function csvCell(value) {
  let s = String(value ?? '');
  // A spreadsheet can run text that starts with these characters as a formula. Phone numbers are safe.
  if (/^[=+\-@\t\r]/.test(s) && !/^\+\d+$/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export function createApp({ db, worker, gateway = defaultGateway, setupCode, secureCookies = false, now = Date.now }) {
  const flashes = new Map();
  let failures = 0;
  let lockedUntil = 0;

  // ---- Data ----
  const groups = () => db.all(
    `SELECT g.id, g.name, COUNT(m.contact_id) AS size FROM groups g
     LEFT JOIN group_members m ON m.group_id = g.id GROUP BY g.id ORDER BY g.name`);

  const readCompose = (params) => ({
    recipients: params.get('recipients') ?? '',
    message_body: (params.get('message_body') ?? '').replace(/\r\n?/g, '\n').trim(),
    send_at: params.get('send_at') ?? '',
    group: params.getAll('group').filter((g) => /^\d{1,9}$/.test(g)),
  });

  /** Makes the list of messages from the form. Throws HttpError if the form is not correct. */
  function makePlan(form) {
    const s = db.settings();
    if (!form.message_body) throw new HttpError(400, 'Write a message.');
    const parsed = parseRecipients(form.recipients);
    const people = new Map(parsed.recipients.map((r) => [r.phone, r]));
    let { duplicates } = parsed;
    for (const id of form.group) {
      for (const c of db.all('SELECT phone, name FROM contacts JOIN group_members ON contact_id = id WHERE group_id = ?', +id)) {
        if (people.has(c.phone)) duplicates++;
        else people.set(c.phone, c);
      }
    }
    const usesName = /\{name/i.test(form.message_body);
    const optedOut = [];
    const messages = [];
    const plan = { mode: s.mode, parts: 0, maxParts: 0, noName: 0, otherNetwork: 0, international: 0, special: new Set() };
    for (const { phone, name: given } of people.values()) {
      if (db.get('SELECT 1 FROM optouts WHERE phone = ?', phone)) { optedOut.push(phone); continue; }
      const name = given || (usesName ? db.get('SELECT name FROM contacts WHERE phone = ?', phone)?.name : '') || '';
      const body = personalize(form.message_body, name);
      const { parts, special } = countParts(body);
      if (!body.trim()) throw new HttpError(400, 'The message is empty for a recipient that has no name.');
      if (parts > MAX_PARTS) throw new HttpError(400, `The message is too long. The maximum is ${MAX_PARTS} SMS for each person.`);
      special.forEach((c) => plan.special.add(c));
      plan.parts += parts;
      plan.maxParts = Math.max(plan.maxParts, parts);
      if (!name && needsName(form.message_body)) plan.noName++;
      const network = networkOf(phone);
      if (network === 'other') plan.otherNetwork++;
      if (network === 'international') plan.international++;
      messages.push({ phone, name, body, parts });
    }
    if (messages.length > MAX_RECIPIENTS) throw new HttpError(400, `The maximum is ${MAX_RECIPIENTS} recipients for each message.`);
    if (!messages.length) {
      throw new HttpError(400, optedOut.length
        ? 'All these people opted out.'
        : parsed.invalid.length
          ? `No number is correct. Use a format such as 0811234567 or +264811234567. Incorrect: ${parsed.invalid.slice(0, 5).join(', ')}`
          : 'Add one phone number or more, or select a group that has contacts.');
    }
    let sendAt = 0;
    if (form.send_at) {
      sendAt = fromLocalInput(form.send_at);
      if (!Number.isFinite(sendAt)) throw new HttpError(400, 'The date is not correct.');
      if (sendAt < now() - 60_000) throw new HttpError(400, 'The date is in the past.');
    }
    let finish = '';
    if (s.mode !== 'test') {
      const ahead = db.get(
        `SELECT COALESCE(SUM(m.parts), 0) AS n FROM messages m JOIN campaigns c ON c.id = m.campaign_id
         WHERE m.status = 'queued' AND c.status = 'active' AND c.test = 0 AND c.send_at <= ?`, sendAt || now()).n;
      finish = Worker.estimate(ahead + plan.parts, s, sendAt || now());
    }
    return { ...plan, special: [...plan.special].slice(0, 20), messages, optedOut, invalid: parsed.invalid, duplicates, sendAt, finish };
  }

  function createCampaign(form, plan, token) {
    const existing = db.get('SELECT id FROM campaigns WHERE token = ?', token);
    if (existing) return existing.id;
    const at = now();
    return db.transaction(() => {
      const { lastInsertRowid: id } = db.run(
        'INSERT INTO campaigns (token, body, test, created_at, send_at) VALUES (?, ?, ?, ?, ?)',
        token, form.message_body, plan.mode === 'test' ? 1 : 0, at, plan.sendAt || at);
      for (const m of plan.messages) {
        db.run('INSERT INTO messages (campaign_id, gateway_id, phone, name, body, parts, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          id, randomUUID(), m.phone, m.name, m.body, m.parts, at);
      }
      return Number(id);
    });
  }

  const CAMPAIGN = `SELECT c.*, COUNT(m.id) AS total,
      COALESCE(SUM(m.status IN ('sent', 'delivered')), 0) AS done, COALESCE(SUM(m.status = 'failed'), 0) AS failed,
      COALESCE(SUM(m.status IN ('queued', 'sending', 'accepted')), 0) AS open
    FROM campaigns c LEFT JOIN messages m ON m.campaign_id = c.id`;
  function getCampaign(id) {
    const c = db.get(`${CAMPAIGN} WHERE c.id = ? GROUP BY c.id`, +id);
    if (!c) throw new HttpError(404, 'This message does not exist.');
    return c;
  }
  const holdFor = (list) => (list.some((c) => !c.test && c.open && c.status === 'active' && c.send_at <= now()) ? worker.hold() : '');

  // ---- Pages ----
  const routes = {
    'GET /messages/send': ({ url, show }) => {
      const q = url.searchParams;
      // The link format is the same as Tuma SMS: ?phone=...&message_body=...
      const form = { ...readCompose(q), recipients: q.getAll('phone').map((p) => p.trim()).join('\n') };
      show('Send messages', views.compose({ form, groups: groups() }));
    },
    'POST /messages/send': ({ form: params, show, redirect, flash }) => {
      const form = readCompose(params);
      const step = params.get('step');
      const edit = (error) => show('Send messages', views.compose({ form, groups: groups(), error }), error ? 400 : 200);
      if (step === 'edit') return edit();
      const token = params.get('token') || randomUUID();
      if (step === 'confirm') {
        const existing = db.get('SELECT id FROM campaigns WHERE token = ?', token);
        if (existing) return redirect(`/messages/${existing.id}`);
      }
      let plan;
      try {
        plan = makePlan(form);
      } catch (e) {
        if (e instanceof HttpError) return edit(e.message);
        throw e;
      }
      // Show the summary again if it changed after the user looked at it.
      const changed = String(plan.messages.length) !== params.get('count') || plan.mode !== params.get('mode');
      if (step !== 'confirm' || changed) return show('Check before you send', views.preview({ form, token, plan }));
      const id = createCampaign(form, plan, token);
      flash('good', plan.sendAt ? 'The messages are scheduled.' : 'The messages are in the queue.');
      redirect(`/messages/${id}`);
    },
    'GET /messages': ({ show, pageNo }) => {
      const rows = db.all(`${CAMPAIGN} GROUP BY c.id ORDER BY c.id DESC LIMIT ? OFFSET ?`, 31, (pageNo - 1) * 30);
      const more = rows.length > 30;
      show('Messages', views.campaigns({ rows: rows.slice(0, 30), hold: holdFor(rows), now: now(), pageNo, more }));
    },
    'GET /messages/:id': ({ id, url, show, pageNo }) => {
      const c = getCampaign(id);
      const counts = Object.fromEntries(
        db.all('SELECT status, COUNT(*) AS n FROM messages WHERE campaign_id = ? GROUP BY status', c.id).map((r) => [r.status, r.n]));
      const wanted = url.searchParams.get('status') ?? '';
      const filter = /^[a-z_]+$/.test(wanted) ? wanted : '';
      const rows = db.all(
        `SELECT * FROM messages WHERE campaign_id = ? AND (? = '' OR status = ?) ORDER BY id LIMIT ? OFFSET ?`,
        c.id, filter, filter, PAGE + 1, (pageNo - 1) * PAGE);
      show(`Message ${c.id}`, views.campaign({ c, counts, rows: rows.slice(0, PAGE), filter, hold: holdFor([c]), now: now(), pageNo, more: rows.length > PAGE }));
    },
    'GET /messages/:id/export.csv': ({ id, res }) => {
      const c = getCampaign(id);
      const rows = db.all('SELECT phone, name, status, error, parts, body FROM messages WHERE campaign_id = ? ORDER BY id', c.id);
      const lines = [['phone', 'name', 'status', 'error', 'sms_parts', 'message'], ...rows.map((r) => Object.values(r))];
      res.writeHead(200, { ...HEADERS, 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="message-${c.id}.csv"` });
      res.end('\uFEFF' + lines.map((l) => l.map(csvCell).join(',')).join('\r\n') + '\r\n');
    },
    'POST /messages/:id/pause': ({ id, redirect }) => {
      db.run(`UPDATE campaigns SET status = 'paused' WHERE id = ? AND status = 'active'`, +id);
      redirect(`/messages/${id}`);
    },
    'POST /messages/:id/resume': ({ id, redirect }) => {
      db.run(`UPDATE campaigns SET status = 'active' WHERE id = ? AND status = 'paused'`, +id);
      redirect(`/messages/${id}`);
    },
    'POST /messages/:id/cancel': ({ id, redirect }) => {
      db.transaction(() => {
        db.run(`UPDATE campaigns SET status = 'cancelled' WHERE id = ?`, +id);
        db.run(`UPDATE messages SET status = 'cancelled', updated_at = ? WHERE campaign_id = ? AND status = 'queued'`, now(), +id);
      });
      redirect(`/messages/${id}`);
    },
    'POST /messages/:id/retry': ({ id, redirect, flash }) => {
      const c = getCampaign(id);
      if (c.status !== 'cancelled') {
        const failed = db.all(`SELECT id FROM messages WHERE campaign_id = ? AND status = 'failed'`, c.id);
        db.transaction(() => failed.forEach((m) => db.run(
          `UPDATE messages SET status = 'queued', gateway_id = ?, error = '', waiting = 0, next_check = NULL, updated_at = ? WHERE id = ?`,
          randomUUID(), now(), m.id)));
        flash('good', `${views.plural(failed.length, 'message')} went back to the queue.`);
      }
      redirect(`/messages/${id}`);
    },

    'GET /contacts': ({ url, show, pageNo }) => {
      const q = (url.searchParams.get('q') ?? '').trim();
      const all = groups();
      const group = all.some((g) => String(g.id) === url.searchParams.get('group')) ? url.searchParams.get('group') : '';
      // "081 123" must find "+26481123..."
      const digits = /^[+\d\s]+$/.test(q) ? q.replace(/\D/g, '').replace(/^0/, '') : '';
      const where = `WHERE (? = '' OR instr(lower(c.name), lower(?)) OR (? <> '' AND instr(c.phone, ?)))
        AND (? = '' OR c.id IN (SELECT contact_id FROM group_members WHERE group_id = ?))`;
      const args = [q, q, digits, digits, group, Number(group || 0)];
      const { n: total } = db.get(`SELECT COUNT(*) AS n FROM contacts c ${where}`, ...args);
      const rows = db.all(
        `SELECT c.*, EXISTS (SELECT 1 FROM optouts o WHERE o.phone = c.phone) AS opted_out,
           (SELECT group_concat(g.name, ', ') FROM groups g JOIN group_members m ON m.group_id = g.id WHERE m.contact_id = c.id) AS groups
         FROM contacts c ${where} ORDER BY c.name = '', c.name COLLATE NOCASE, c.phone LIMIT ? OFFSET ?`,
        ...args, PAGE, (pageNo - 1) * PAGE);
      show('Contacts', views.contacts({
        rows, groups: all, group, q, total, pageNo, more: total > pageNo * PAGE,
        optouts: db.all('SELECT phone FROM optouts ORDER BY created_at DESC'),
      }));
    },
    'POST /contacts': ({ form, redirect, flash }) => {
      const { recipients, invalid } = parseRecipients(form.get('recipients'));
      const group = (form.get('group') ?? '').trim().slice(0, 60);
      if (recipients.length) {
        db.transaction(() => {
          let groupId;
          if (group) {
            db.run('INSERT INTO groups (name) VALUES (?) ON CONFLICT DO NOTHING', group);
            groupId = db.get('SELECT id FROM groups WHERE name = ?', group).id;
          }
          for (const r of recipients) {
            db.run(`INSERT INTO contacts (phone, name) VALUES (?, ?)
              ON CONFLICT(phone) DO UPDATE SET name = excluded.name WHERE excluded.name <> ''`, r.phone, r.name.slice(0, 100));
            if (groupId) {
              db.run('INSERT INTO group_members SELECT ?, id FROM contacts WHERE phone = ? ON CONFLICT DO NOTHING', groupId, r.phone);
            }
          }
        });
      }
      const problem = invalid.length
        ? ` ${views.plural(invalid.length, 'entry was', 'entries were')} not correct: ${invalid.slice(0, 5).join(', ')}${invalid.length > 5 ? ' …' : ''}` : '';
      flash(invalid.length ? 'warn' : 'good', `${views.plural(recipients.length, 'contact')} saved.${problem}`);
      redirect('/contacts');
    },
    'POST /contacts/:id/delete': ({ id, redirect }) => {
      db.run('DELETE FROM contacts WHERE id = ?', +id);
      redirect('/contacts');
    },
    'POST /groups/:id/delete': ({ id, redirect }) => {
      db.run('DELETE FROM groups WHERE id = ?', +id);
      redirect('/contacts');
    },
    'POST /optouts': ({ form, redirect, flash }) => {
      const phone = normalizePhone(form.get('phone'));
      if (phone) {
        db.run('INSERT INTO optouts VALUES (?, ?) ON CONFLICT DO NOTHING', phone, now());
        flash('good', `${phone} will not get messages.`);
      } else flash('bad', 'The phone number is not correct.');
      redirect('/contacts');
    },
    'POST /optouts/remove': ({ form, redirect }) => {
      db.run('DELETE FROM optouts WHERE phone = ?', form.get('remove') ?? '');
      redirect('/contacts');
    },

    'GET /settings': ({ show }) => show('Settings', views.settings({ s: db.settings() })),
    'POST /settings': async ({ form, show, redirect, flash }) => {
      const old = db.settings();
      const s = { ...old };
      for (const key of ['business_name', 'mode', 'gateway_url', 'gateway_user', 'sim', 'per_hour', 'per_day', 'start_hour', 'end_hour']) {
        s[key] = (form.get(key) ?? old[key]).trim();
      }
      if (form.get('gateway_password')) s.gateway_password = form.get('gateway_password');
      if (s.gateway_url && !/^https?:\/\//i.test(s.gateway_url)) s.gateway_url = 'http://' + s.gateway_url;

      const whole = (key, min, max) => /^\d+$/.test(s[key]) && +s[key] >= min && +s[key] <= max;
      let error = '';
      if (!['test', 'local', 'cloud'].includes(s.mode) || !['', '1', '2'].includes(s.sim) || !s.business_name) error = 'A value is not correct.';
      else if (!whole('per_hour', 1, 3600) || !whole('per_day', 1, 100_000)) error = 'The speed is not correct.';
      else if (!whole('start_hour', 0, 23) || !whole('end_hour', 1, 24) || +s.start_hour >= +s.end_hour) error = 'The start hour must be before the end hour.';
      else if (s.gateway_url && !URL.canParse(s.gateway_url)) error = 'The phone address is not correct. Example: http://192.168.1.50:8080';
      else if (s.mode !== 'test' && !gateway.isConfigured(s)) error = 'Write the address, the username and the password that the app shows.';
      if (error) {
        flash('bad', error);
        return show('Settings', views.settings({ s: { ...s, gateway_password: old.gateway_password } }), 400);
      }
      db.transaction(() => Object.keys(s).forEach((key) => { if (s[key] !== old[key]) db.set(key, s[key]); }));
      worker.reset();
      if (s.mode === 'test') flash('good', 'Settings saved.');
      else {
        try {
          await gateway.getState(s, randomUUID()); // an unknown id: tests only the address and the password
          flash('good', 'Settings saved. The phone gateway answered. Now send one test SMS.');
        } catch (e) {
          flash('bad', `Settings saved, but there is a problem. ${e.message}`);
        }
      }
      redirect('/settings');
    },
    'POST /settings/test': async ({ form, redirect, flash }) => {
      const s = db.settings();
      const phone = normalizePhone(form.get('phone'));
      if (!phone) flash('bad', 'The phone number is not correct.');
      else if (!gateway.isConfigured(s)) flash('bad', 'Connect the phone first.');
      else {
        try {
          const id = randomUUID();
          const body = `This is a test message from ${s.business_name}.`;
          await gateway.send(s, { id, phone, body });
          db.run('INSERT INTO send_log VALUES (?, ?)', now(), countParts(body).parts);
          let result = null;
          for (let i = 0; i < 8 && !['Sent', 'Delivered', 'Failed'].includes(result?.state); i++) {
            await new Promise((r) => setTimeout(r, 1000));
            result = await gateway.getState(s, id);
          }
          if (result?.state === 'Failed') flash('bad', `The phone did not send the SMS. ${result.error}`);
          else if (['Sent', 'Delivered'].includes(result?.state)) flash('good', `The phone sent the SMS to ${phone}.`);
          else flash('warn', `The gateway accepted the SMS to ${phone}, but the phone did not send it yet. Look at the phone.`);
        } catch (e) {
          flash('bad', e.message);
        }
      }
      redirect('/settings');
    },
    'POST /settings/password': async ({ form, redirect, flash, session }) => {
      const next = form.get('password') ?? '';
      if (next.length < 10) flash('bad', 'The new password must have 10 characters or more.');
      else if (!(await checkPassword(form.get('current') ?? '', db.settings().password_hash))) flash('bad', 'The current password is not correct.');
      else {
        db.set('password_hash', await hashPassword(next));
        db.run('DELETE FROM sessions WHERE token_hash <> ?', session);
        flash('good', 'The password changed. All other devices are logged out.');
      }
      redirect('/settings');
    },
    'POST /logout': ({ session, redirect }) => {
      db.run('DELETE FROM sessions WHERE token_hash = ?', session);
      redirect('/login');
    },
  };

  // ---- Requests ----
  function match(method, path) {
    if (Object.hasOwn(routes, `${method} ${path}`)) return [routes[`${method} ${path}`]];
    const m = /^(\/[a-z]+\/)(\d{1,12})(\/[a-z.]+)?$/.exec(path);
    const key = m && `${method} ${m[1]}:id${m[3] ?? ''}`;
    return key && Object.hasOwn(routes, key) ? [routes[key], m[2]] : [];
  }

  function startSession(res) {
    const token = randomBytes(32).toString('base64url');
    db.run('DELETE FROM sessions WHERE expires_at < ?', now());
    db.run('INSERT INTO sessions VALUES (?, ?)', sha(token), now() + SESSION_DAYS * 86_400_000);
    res.setHeader('set-cookie',
      `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86_400}${secureCookies ? '; Secure' : ''}`);
  }

  function checkOrigin(req) {
    const site = req.headers['sec-fetch-site'];
    const { origin } = req.headers;
    const ok = site ? site === 'same-origin' || site === 'none'
      : !origin || (URL.canParse(origin) && new URL(origin).host === req.headers.host);
    if (!ok) throw new HttpError(403, 'This request came from a different website.');
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    const method = req.method === 'HEAD' ? 'GET' : req.method;
    const settings = db.settings();
    const redirect = (to) => { res.writeHead(303, { ...HEADERS, location: to }); res.end(); };
    const send = (status, text) => { res.writeHead(status, { ...HEADERS, 'content-type': 'text/html; charset=utf-8' }); res.end(text); };
    const plain = (title, body, status = 200) => send(status, views.page({ title, path, settings, body, plain: true }));

    if (path.startsWith('/public/') && method === 'GET') {
      const name = path.slice(8);
      if (!Object.hasOwn(ASSETS, name)) throw new HttpError(404, 'Not found.');
      res.writeHead(200, { ...HEADERS, 'cache-control': 'no-cache', 'content-type': `${ASSETS[name]}; charset=utf-8` });
      return res.end(await readFile(new URL(`../public/${name}`, import.meta.url)));
    }
    if (method !== 'GET' && method !== 'POST') throw new HttpError(405, 'Method not permitted.');
    if (method === 'POST') checkOrigin(req);

    if (!settings.password_hash) {
      if (path !== '/setup') return plain('Setup', 'Open the setup link that the server shows in the terminal window.', 403);
      const form = method === 'POST' ? await readForm(req) : url.searchParams;
      const code = form.get('code') ?? '';
      if (sha(code) !== sha(setupCode)) throw new HttpError(403, 'The setup link is not correct. Use the link in the terminal window.');
      const business = (form.get('business_name') ?? '').trim().slice(0, 60);
      if (method === 'GET') return plain('Setup', views.setup({ code, business }));
      const password = form.get('password') ?? '';
      const error = password.length < 10 ? 'The password must have 10 characters or more.'
        : password !== form.get('password2') ? 'The two passwords are not the same.' : '';
      if (error) return plain('Setup', views.setup({ code, business, error }), 400);
      db.set('business_name', business || 'Bulk SMS');
      db.set('password_hash', await hashPassword(password));
      startSession(res);
      return redirect('/messages/send');
    }

    if (path === '/setup') return redirect('/');
    if (path === '/login') {
      const form = method === 'POST' ? await readForm(req) : url.searchParams;
      const wanted = form.get('next') ?? '';
      const next = /^\/(?![/\\])[^\\\s]*$/.test(wanted) ? wanted : '/messages/send';
      if (method === 'GET') return plain('Log in', views.login({ next }));
      if (now() < lockedUntil) return plain('Log in', views.login({ next, error: 'Too many incorrect passwords. Wait one minute.' }), 429);
      // Count before the slow check, so that parallel requests cannot go around the limit.
      if (++failures >= 5) { lockedUntil = now() + 60_000; failures = 0; }
      if (!(await checkPassword(form.get('password') ?? '', settings.password_hash))) {
        return plain('Log in', views.login({ next, error: 'The password is not correct.' }), 401);
      }
      failures = 0;
      lockedUntil = 0;
      startSession(res);
      return redirect(next);
    }

    const token = /(?:^|;\s*)sid=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];
    const session = token && sha(token);
    if (!session || !db.get('SELECT 1 FROM sessions WHERE token_hash = ? AND expires_at > ?', session, now())) {
      return redirect('/login' + (method === 'GET' && path !== '/' ? `?next=${encodeURIComponent(path + url.search)}` : ''));
    }
    if (method === 'GET' && (path === '/' || path === '/ui/tenant/messages/send')) return redirect('/messages/send' + url.search);

    const [route, id] = match(method, path);
    if (!route) throw new HttpError(404, 'This page does not exist.');
    await route({
      req, res, url, id, session, redirect,
      form: method === 'POST' ? await readForm(req) : null,
      pageNo: Math.min(Math.max(parseInt(url.searchParams.get('page'), 10) || 1, 1), 1e6),
      flash: (kind, text) => flashes.set(session, { kind, text }),
      show: (title, body, status = 200) => {
        const flash = flashes.get(session);
        flashes.delete(session);
        send(status, views.page({ title, path, settings: db.settings(), flash, body }));
      },
    });
  }

  return createServer((req, res) => {
    handle(req, res).catch((e) => {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error(e);
      if (res.headersSent) return res.destroy();
      const message = status === 500 ? 'The server had an internal error. Look at the terminal window.' : e.message;
      res.writeHead(status, { ...HEADERS, 'content-type': 'text/html; charset=utf-8', ...(status === 413 && { connection: 'close' }) });
      res.end(views.page({ title: `Error ${status}`, path: '', settings: { business_name: 'Bulk SMS' }, body: message, plain: true }));
    });
  });
}
