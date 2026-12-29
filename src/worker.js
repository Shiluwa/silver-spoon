import * as defaultGateway from './gateway.js';
import { formatTime, inSendingHours, startOfDay } from './time.js';

const HOUR = 3600_000;
const RETRY_DELAY = 30_000;
const MAX_WAITING = 10; // messages that the phone has but did not start
const CHECK_PERIOD = 72 * HOUR;
const pad = (h) => String(h).padStart(2, '0') + ':00';

/** Takes messages from the queue and gives them to the phone, one at a time. */
export class Worker {
  constructor(db, { gateway = defaultGateway, now = Date.now } = {}) {
    this.db = db;
    this.gateway = gateway;
    this.now = now;
    this.retryAt = 0;
    this.error = '';
    this.running = null;
  }

  start() {
    this.timer = setInterval(() => this.tick(), 1000);
  }

  async stop() {
    clearInterval(this.timer);
    await this.running;
  }

  /** Settings changed: try again immediately. */
  reset() {
    this.retryAt = 0;
    this.error = '';
  }

  tick() {
    this.running ??= this.#work()
      .catch((e) => { console.error(e); })
      .finally(() => { this.running = null; });
    return this.running;
  }

  /** The reason why real messages do not go out now, or an empty string. */
  hold(s = this.db.settings()) {
    const now = this.now();
    if (s.mode === 'test') return 'Test mode is on. Real messages wait until you connect the phone in Settings.';
    if (!this.gateway.isConfigured(s)) return 'The phone is not connected. Go to Settings.';
    if (this.error) return `${this.error} The system tries again every 30 seconds.`;
    if (!inSendingHours(now, +s.start_hour, +s.end_hour)) {
      return `Messages wait until ${pad(s.start_hour)}. The sending hours are ${pad(s.start_hour)} to ${pad(s.end_hour)}.`;
    }
    const today = this.db.get('SELECT COALESCE(SUM(parts), 0) AS n FROM send_log WHERE at >= ?', startOfDay(now)).n;
    if (today >= +s.per_day) return `The limit of ${s.per_day} SMS for today is complete. Sending starts again tomorrow.`;
    const waiting = this.db.get(
      `SELECT COUNT(*) AS n FROM messages WHERE status = 'accepted' AND waiting = 1 AND accepted_at > ?`,
      now - CHECK_PERIOD).n;
    if (waiting >= MAX_WAITING) {
      return `The phone has ${waiting} messages that it did not send. Make sure that the phone is on and that the app operates.`;
    }
    return '';
  }

  async #work() {
    this.#sendTestMessages();
    const s = this.db.settings();
    if (!this.gateway.isConfigured(s) || this.now() < this.retryAt) return;
    try {
      // Do this first: a message must not go out two times.
      const unsure = this.db.get(`SELECT * FROM messages WHERE status = 'sending' LIMIT 1`);
      if (unsure) await this.#resolve(s, unsure);
      await this.#checkStates(s);
      this.error = '';
      if (!this.hold(s)) await this.#sendNext(s);
    } catch (e) {
      if (!(e instanceof Error) || !('rejected' in e)) throw e;
      this.error = e.message;
      this.retryAt = this.now() + RETRY_DELAY;
    }
  }

  #update(id, status, error = '') {
    this.db.run('UPDATE messages SET status = ?, error = ?, updated_at = ? WHERE id = ?', status, error, this.now(), id);
  }

  #next(test) {
    return this.db.get(
      `SELECT m.* FROM messages m JOIN campaigns c ON c.id = m.campaign_id
       WHERE m.status = 'queued' AND c.status = 'active' AND c.test = ? AND c.send_at <= ?
       ORDER BY c.send_at, m.id LIMIT 1`, test, this.now());
  }

  #sendTestMessages() {
    for (let i = 0; i < 20; i++) {
      const m = this.#next(1);
      if (!m) return;
      this.#update(m.id, 'delivered');
    }
  }

  #accept(m) {
    const now = this.now();
    this.db.transaction(() => {
      this.db.run(
        `UPDATE messages SET status = 'accepted', waiting = 1, error = '', accepted_at = ?, checks = 0,
         next_check = ?, updated_at = ? WHERE id = ?`, now, now + 5000, now, m.id);
      this.db.run('INSERT INTO send_log VALUES (?, ?)', now, m.parts);
      this.db.run('DELETE FROM send_log WHERE at < ?', now - 48 * HOUR);
    });
  }

  /** The answer for this message was lost. Ask the gateway if it has the message. */
  async #resolve(s, m) {
    if (await this.gateway.getState(s, m.gateway_id)) return this.#accept(m);
    const campaign = this.db.get('SELECT status FROM campaigns WHERE id = ?', m.campaign_id);
    this.#update(m.id, campaign.status === 'cancelled' ? 'cancelled' : 'queued');
  }

  async #sendNext(s) {
    const last = this.db.get('SELECT at, parts FROM send_log ORDER BY at DESC, rowid DESC LIMIT 1');
    if (last && this.now() < last.at + (last.parts * HOUR) / +s.per_hour) return;
    let m;
    while ((m = this.#next(0)) && this.db.get('SELECT 1 FROM optouts WHERE phone = ?', m.phone)) {
      this.#update(m.id, 'opted_out');
    }
    if (!m) return;
    this.#update(m.id, 'sending');
    try {
      await this.gateway.send(s, { id: m.gateway_id, phone: m.phone, body: m.body });
    } catch (e) {
      if (e.rejected) return this.#update(m.id, 'failed', e.message);
      throw e; // the status stays "sending" and #resolve() finds the result
    }
    this.#accept(m);
  }

  async #checkStates(s) {
    const now = this.now();
    const due = this.db.all(
      `SELECT * FROM messages WHERE next_check <= ? AND status IN ('accepted', 'sent') ORDER BY next_check LIMIT 5`, now);
    for (const m of due) {
      const result = await this.gateway.getState(s, m.gateway_id);
      const status = { Sent: 'sent', Delivered: 'delivered', Failed: 'failed', Cancelled: 'cancelled' }[result?.state]
        ?? m.status;
      const wait = Math.min(5000 * 2 ** m.checks, 600_000);
      const done = !result || !['accepted', 'sent'].includes(status) || now - m.accepted_at > CHECK_PERIOD;
      this.db.run(
        `UPDATE messages SET status = ?, waiting = ?, error = ?, checks = checks + 1, next_check = ?, updated_at = ?
         WHERE id = ?`,
        status, result?.state === 'Pending' ? 1 : 0, explain(result?.error ?? m.error),
        done ? null : now + wait, status === m.status ? m.updated_at : now, m.id);
    }
  }

  /** Estimated time to send a number of SMS parts, as text. */
  static estimate(parts, s, now) {
    let t = now;
    const step = HOUR / +s.per_hour;
    let left = parts;
    let day = 0;
    let dayStart = startOfDay(t);
    while (left > 0 && t - now < 366 * 24 * HOUR) {
      if (startOfDay(t) !== dayStart) { dayStart = startOfDay(t); day = 0; }
      if (day >= +s.per_day) { t = dayStart + 24 * HOUR; continue; }
      if (!inSendingHours(t, +s.start_hour, +s.end_hour)) { t = (Math.floor(t / HOUR) + 1) * HOUR; continue; }
      left--; day++; t += step;
    }
    return formatTime(t);
  }
}

function explain(error) {
  if (/LIMIT_EXCEEDED/.test(error)) {
    return `${error}: Android stopped the message because the phone sent too many. Decrease the speed in Settings.`;
  }
  if (/NO_SERVICE|RADIO_OFF/.test(error)) return `${error}: the phone has no network.`;
  return error;
}
