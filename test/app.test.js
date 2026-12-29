import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { Worker } from '../src/worker.js';
import { fakePhone } from './fake-phone.js';

const MINUTE = 60_000;
const NOON = Date.parse('2026-03-02T12:00:00+02:00');
let clock, db, worker, server, base, cookie, phone;

const request = (path, form, headers = {}) => fetch(base + path, {
  redirect: 'manual',
  headers: { ...(cookie && { cookie }), ...headers },
  ...(form && { method: 'POST', body: new URLSearchParams(form) }),
});
const page = async (path, form) => (await request(path, form)).text();
const field = (text, name) => new RegExp(`name="${name}" value="([^"]*)"`).exec(text)[1];
const statuses = () => db.all('SELECT status FROM messages ORDER BY id').map((m) => m.status);

async function sendMessages(form) {
  const check = await page('/messages/send', { step: 'preview', ...form });
  assert.match(check, /Check before you send/);
  const confirm = { ...form, step: 'confirm', token: field(check, 'token'), count: field(check, 'count'), mode: field(check, 'mode') };
  const res = await request('/messages/send', confirm);
  assert.equal(res.status, 303);
  return { confirm, location: res.headers.get('location') };
}
const connectPhone = (extra = {}) => {
  const s = { mode: 'local', gateway_url: phone.url, gateway_user: 'sms', gateway_password: 'secret', per_hour: 60, ...extra };
  Object.entries(s).forEach(([k, v]) => db.set(k, v));
};
const run = async (minutes) => { for (let i = 0; i < minutes; i++) { await worker.tick(); clock += MINUTE; } };

before(async () => { phone = await fakePhone(); });
after(() => phone.close());
beforeEach(async () => {
  clock = NOON;
  cookie = '';
  Object.assign(phone, { sent: [], loseAnswer: false, reject: false, state: 'Sent', error: null });
  phone.messages.clear();
  db = openDb(null);
  worker = new Worker(db, { now: () => clock });
  server = createApp({ db, worker, setupCode: 'code', now: () => clock });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  const res = await request('/setup', { code: 'code', business_name: 'Test', password: 'long password', password2: 'long password' });
  cookie = res.headers.get('set-cookie').split(';')[0];
});
afterEach(() => { server.closeAllConnections(); server.close(); db.close(); });

test('setup needs the code and works one time', async () => {
  assert.equal((await request('/setup?code=code')).headers.get('location'), '/');
  const fresh = openDb(null);
  const s2 = createApp({ db: fresh, worker, setupCode: 'code' });
  await new Promise((r) => s2.listen(0, '127.0.0.1', r));
  const res = await fetch(`http://127.0.0.1:${s2.address().port}/setup`, { method: 'POST', body: new URLSearchParams({ code: 'x', password: 'long password', password2: 'long password' }) });
  assert.equal(res.status, 403);
  assert.equal(fresh.settings().password_hash, undefined);
  s2.closeAllConnections(); s2.close(); fresh.close();
});

test('pages need a login, and login has a limit', async () => {
  const good = cookie;
  cookie = '';
  for (const path of ['/messages/send', '/messages', '/contacts', '/settings', '/messages/1/export.csv']) {
    const res = await request(path);
    assert.equal(res.status, 303);
    assert.match(res.headers.get('location'), /^\/login/);
  }
  assert.equal((await request('/login', { password: 'long password', next: '//evil.example' })).headers.get('location'), '/messages/send');
  for (let i = 0; i < 5; i++) assert.equal((await request('/login', { password: 'no' })).status, 401);
  assert.equal((await request('/login', { password: 'long password' })).status, 429);
  cookie = good;
  assert.equal((await request('/messages')).status, 200);
});

test('a different website cannot send a form', async () => {
  assert.equal((await request('/optouts', { phone: '0811234567' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await request('/optouts', { phone: '0811234567' }, { 'sec-fetch-site': 'cross-site' })).status, 403);
  assert.equal(db.all('SELECT * FROM optouts').length, 0);
});

test('a Tuma SMS link fills in the form and sends nothing', async () => {
  const link = '/ui/tenant/messages/send?phone=264811234567&message_body=Hi%2C%20%3Cb%3Ethis%3C%2Fb%3E%20works';
  const res = await request(link);
  assert.equal(res.headers.get('location'), '/messages/send?phone=264811234567&message_body=Hi%2C%20%3Cb%3Ethis%3C%2Fb%3E%20works');
  const text = await page(res.headers.get('location'));
  assert.match(text, /264811234567<\/textarea>/);
  assert.match(text, /Hi, &lt;b&gt;this&lt;\/b&gt; works<\/textarea>/);
  assert.equal(statuses().length, 0);
});

test('test mode does not send real SMS, also after the phone is connected', async () => {
  await sendMessages({ recipients: '0811234567', message_body: 'Hello' });
  connectPhone();
  await run(3);
  assert.deepEqual(statuses(), ['delivered']);
  assert.equal(phone.sent.length, 0);
});

test('bulk send: groups, names, opt-outs, duplicates, and a double click', async () => {
  connectPhone({ sim: '2' });
  await request('/contacts', { recipients: '0811111111, Anna\n0812222222, Ben\n0813333333', group: 'Clients' });
  await request('/optouts', { phone: '0812222222' });
  const { confirm, location } = await sendMessages({ recipients: '0811111111\n0854444444, Eve\nbad', group: '1', message_body: 'Hi {name|friend}' });
  assert.equal((await request('/messages/send', confirm)).headers.get('location'), location);
  assert.equal(statuses().length, 3);
  await run(6);
  assert.deepEqual(phone.sent.map((m) => [m.phoneNumbers[0], m.textMessage.text, m.simNumber]), [
    ['+264811111111', 'Hi Anna', 2], ['+264854444444', 'Hi Eve', 2], ['+264813333333', 'Hi friend', 2]]);
  assert.deepEqual(statuses(), ['sent', 'sent', 'sent']);
  assert.match(await page(`${location}/export.csv`), /\+264811111111,Anna,sent,,1,Hi Anna/);
});

test('the summary shows again if the list changed after the check', async () => {
  const text = await page('/messages/send', { step: 'confirm', token: 't', count: '1', mode: 'test', recipients: '0811111111\n0812222222', message_body: 'x' });
  assert.match(text, /Check before you send/);
  assert.equal(statuses().length, 0);
});

test('a person who opts out after the queue starts gets no message', async () => {
  connectPhone();
  await sendMessages({ recipients: '0811111111\n0812222222', message_body: 'x' });
  await run(1);
  await request('/optouts', { phone: '0812222222' });
  await run(3);
  assert.equal(phone.sent.length, 1);
  assert.equal(statuses()[1], 'opted_out');
});

test('speed, daily limit and sending hours', async () => {
  connectPhone({ per_hour: 30, per_day: 3, start_hour: 8, end_hour: 13 });
  await sendMessages({ recipients: '0811111111\n0812222222\n0813333333\n0814444444\n0815555555', message_body: 'x' });
  await run(2);
  assert.equal(phone.sent.length, 1); // one each 2 minutes
  await run(10);
  assert.equal(phone.sent.length, 3);
  assert.match(worker.hold(), /limit of 3/);
  clock = NOON + 19 * 60 * MINUTE; // 07:00
  await run(1);
  assert.equal(phone.sent.length, 3);
  assert.match(worker.hold(), /wait until 08:00/);
  clock += 60 * MINUTE;
  await run(1);
  assert.equal(phone.sent.length, 4);
});

test('a long message uses more of the speed limit', async () => {
  connectPhone();
  await sendMessages({ recipients: '0811111111\n0812222222', message_body: 'x'.repeat(400) });
  await run(3);
  assert.equal(phone.sent.length, 1);
  await run(1);
  assert.equal(phone.sent.length, 2);
});

test('a lost answer does not send the message two times', async () => {
  connectPhone();
  await sendMessages({ recipients: '0811111111\n0812222222', message_body: 'x' });
  phone.loseAnswer = true;
  await worker.tick();
  assert.deepEqual(statuses(), ['sending', 'queued']);
  assert.match(worker.hold(), /not available/);
  phone.loseAnswer = false;
  await run(5);
  assert.deepEqual(phone.sent.map((m) => m.phoneNumbers[0]), ['+264811111111', '+264812222222']);
  assert.deepEqual(statuses(), ['sent', 'sent']);
});

test('messages wait if the phone is off, and go out later', async () => {
  connectPhone({ gateway_url: 'http://127.0.0.1:1' });
  await sendMessages({ recipients: '0811111111', message_body: 'x' });
  await run(2);
  assert.deepEqual(statuses(), ['sending']);
  connectPhone();
  worker.reset();
  await run(3);
  assert.equal(phone.sent.length, 1);
  assert.deepEqual(statuses(), ['sent']);
});

test('cancel stops messages that wait, also when the phone is off', async () => {
  connectPhone({ gateway_url: 'http://127.0.0.1:1' });
  const { location } = await sendMessages({ recipients: '0811111111\n0812222222', message_body: 'x' });
  await run(1);
  await request(`${location}/cancel`, {});
  connectPhone();
  await run(3);
  assert.deepEqual(statuses(), ['cancelled', 'cancelled']);
  assert.equal(phone.sent.length, 0);
});

test('failed messages show the reason and can go out again', async () => {
  connectPhone();
  Object.assign(phone, { state: 'Failed', error: 'RESULT_ERROR_LIMIT_EXCEEDED' });
  const { location } = await sendMessages({ recipients: '0811111111', message_body: 'x' });
  await run(2);
  assert.match(await page(location), /phone sent too many/);
  phone.state = 'Delivered';
  await request(`${location}/retry`, {});
  await run(3);
  assert.deepEqual(statuses(), ['delivered']);
  assert.equal(new Set(phone.sent.map((m) => m.id)).size, 2);
});

test('the queue stops if the phone does not start on its messages', async () => {
  connectPhone();
  phone.state = 'Pending';
  await sendMessages({ recipients: Array.from({ length: 15 }, (_, i) => `08112345${String(i).padStart(2, '0')}`).join('\n'), message_body: 'x' });
  await run(20);
  assert.equal(phone.sent.length, 10);
  phone.state = 'Sent';
  await run(40);
  assert.equal(phone.sent.length, 15);
});

test('scheduled messages wait for the time', async () => {
  connectPhone();
  await sendMessages({ recipients: '0811111111', message_body: 'x', send_at: '2026-03-02T12:10' });
  await run(10);
  assert.equal(phone.sent.length, 0);
  await run(1);
  assert.equal(phone.sent.length, 1);
  assert.match(await page('/messages/send', { step: 'preview', recipients: '0811111111', message_body: 'x', send_at: '2020-01-01T10:00' }), /in the past/);
});

test('settings check the phone and do not show its password', async () => {
  const form = { business_name: 'Test', mode: 'local', gateway_url: phone.url.slice(7), gateway_user: 'sms', gateway_password: 'wrong', sim: '', per_hour: '55', per_day: '500', start_hour: '8', end_hour: '20' };
  await request('/settings', form);
  assert.match(await page('/settings'), /refused the username or the password/);
  await request('/settings', { ...form, gateway_password: 'secret' });
  await request('/settings', { ...form, gateway_password: '' });
  const text = await page('/settings');
  assert.match(text, /phone gateway answered/);
  assert.ok(!text.includes('secret'));
  assert.equal(db.settings().gateway_password, 'secret');
  await request('/settings/test', { phone: '0811111111' });
  assert.match(await page('/settings'), /The phone sent the SMS to \+264811111111/);
});

test('the CSV export does not contain formulas', async () => {
  const { location } = await sendMessages({ recipients: '0811111111, "=HYPERLINK(1)a"', message_body: '=1+1' });
  const text = await page(`${location}/export.csv`);
  assert.match(text, /,'=HYPERLINK\(1\)a,/);
  assert.match(text, /,'=1\+1/);
});
