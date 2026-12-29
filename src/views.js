import { html, raw } from './html.js';
import { formatTime } from './time.js';

const NAV = [['/messages/send', 'Send'], ['/messages', 'Messages'], ['/contacts', 'Contacts'], ['/settings', 'Settings']];
const STATUS = {
  queued: 'Waiting', sending: 'Sending', accepted: 'On the phone', sent: 'Sent', delivered: 'Delivered',
  failed: 'Failed', cancelled: 'Cancelled', opted_out: 'Opted out',
};
const n = (value) => Number(value).toLocaleString('en-US');
export const plural = (count, one, many = one + 's') => `${n(count)} ${Number(count) === 1 ? one : many}`;

export function page({ title, path, settings, flash, body, plain }) {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<title>${title} · ${settings.business_name}</title>
<link rel="stylesheet" href="/public/style.css">
<link rel="icon" href="/public/icon.svg" type="image/svg+xml">
<script type="module" src="/public/app.js"></script>
</head>
<body class="${plain ? 'plain' : ''}">
${plain ? '' : html`<header>
  <a class="brand" href="/messages/send">${settings.business_name}</a>
  <nav aria-label="Main">${NAV.map(([href, label]) => html`<a href="${href}" ${
    path === href || (href === '/messages' && /^\/messages\/\d/.test(path)) ? raw('aria-current="page"') : ''}>${label}</a>`)}</nav>
  <form method="post" action="/logout"><button class="link">Log out</button></form>
</header>`}
<main>
${!plain && settings.mode === 'test' ? html`<p class="note warn"><strong>Test mode.</strong> The system does not send real SMS. Connect your phone in <a href="/settings">Settings</a>.</p>` : ''}
${flash ? html`<p class="note ${flash.kind}" role="status">${flash.text}</p>` : ''}
<h1>${title}</h1>
${body}
</main>
</body>
</html>`.toString();
}

export const setup = ({ code, error, business }) => html`
<p>Make a password to protect this website.</p>
${error ? html`<p class="note bad" role="alert">${error}</p>` : ''}
<form method="post" action="/setup" class="stack">
  <input type="hidden" name="code" value="${code}">
  <label>Business name <input name="business_name" required maxlength="60" value="${business}"></label>
  <label>Password (10 characters or more) <input type="password" name="password" required minlength="10" autocomplete="new-password"></label>
  <label>Password again <input type="password" name="password2" required minlength="10" autocomplete="new-password"></label>
  <button class="primary">Start</button>
</form>`;

export const login = ({ next, error }) => html`
${error ? html`<p class="note bad" role="alert">${error}</p>` : ''}
<form method="post" action="/login" class="stack">
  <input type="hidden" name="next" value="${next}">
  <label>Password <input type="password" name="password" required autofocus autocomplete="current-password"></label>
  <button class="primary">Log in</button>
</form>`;

export const compose = ({ form, groups, error }) => html`
${error ? html`<p class="note bad" role="alert">${error}</p>` : ''}
<form method="post" action="/messages/send" id="compose" class="columns">
  <input type="hidden" name="step" value="preview">
  <section class="card stack">
    <label for="recipients">Phone numbers</label>
    <textarea id="recipients" name="recipients" rows="9" placeholder="0811234567, Maria&#10;+264811234568&#10;0851234567">${raw('\n')}${form.recipients}</textarea>
    <p class="hint" id="recipients-info" aria-live="polite">Write one number on each line. You can add a name after a comma.</p>
    <label class="file">Add numbers from a CSV file <input type="file" id="csv" accept=".csv,.txt,text/csv,text/plain"></label>
    ${groups.length ? html`<fieldset><legend>Contact groups</legend>
      ${groups.map((g) => html`<label class="check"><input type="checkbox" name="group" value="${g.id}" ${
        form.group.includes(String(g.id)) ? raw('checked') : ''}> ${g.name} <span class="muted">${n(g.size)}</span></label>`)}
    </fieldset>` : ''}
  </section>
  <section class="card stack">
    <label for="message_body">Message</label>
    <textarea id="message_body" name="message_body" rows="9" required>${raw('\n')}${form.message_body}</textarea>
    <p class="hint" id="message-info" aria-live="polite">One SMS holds 160 characters.</p>
    <p class="hint">Write <code>{name}</code> to add the name of each person. Write <code>{name|customer}</code> to use “customer” if there is no name.</p>
    <label>Send later (optional, Namibian time) <input type="datetime-local" name="send_at" value="${form.send_at}"></label>
    <button class="primary">Check the message</button>
    <p class="hint">The next page shows a summary. The system does not send messages before you confirm.</p>
  </section>
</form>`;

export const preview = ({ form, token, plan }) => html`
<section class="card">
  <dl class="facts">
    <div><dt>Recipients</dt><dd>${n(plan.messages.length)}</dd></div>
    <div><dt>Total SMS</dt><dd>${n(plan.parts)}</dd></div>
    <div><dt>Start</dt><dd>${plan.sendAt ? formatTime(plan.sendAt) : 'Now'}</dd></div>
    ${plan.finish ? html`<div><dt>Approximate end</dt><dd>${plan.finish}</dd></div>` : ''}
  </dl>
  ${plan.maxParts > 1 ? html`<p>This message is long. One message uses up to ${plan.maxParts} SMS, and the operator charges for each SMS.</p>` : ''}
  ${plan.special.length ? html`<p>These characters decrease the length of an SMS from 160 to 70 characters: <strong>${plan.special.join(' ')}</strong></p>` : ''}
  ${plan.noName ? html`<p class="note warn">${plural(plan.noName, 'recipient has', 'recipients have')} no name. The name stays empty in the text. Write <code>{name|customer}</code> to prevent this.</p>` : ''}
  ${plan.otherNetwork || plan.international ? html`<p>${[
    plan.otherNetwork ? `${plural(plan.otherNetwork, 'number is', 'numbers are')} on a different Namibian network. ` : '',
    plan.international ? `${plural(plan.international, 'number is', 'numbers are')} international. ` : '']}The cost can be different from MTC to MTC.</p>` : ''}
  ${plan.duplicates ? html`<p>The system removed ${plural(plan.duplicates, 'duplicate number')}.</p>` : ''}
  ${plan.optedOut.length ? html`<details><summary>${plural(plan.optedOut.length, 'person', 'people')} opted out and will not get the message</summary><p class="numbers">${plan.optedOut.join(', ')}</p></details>` : ''}
  ${plan.invalid.length ? html`<details open><summary>${plural(plan.invalid.length, 'entry is', 'entries are')} not a correct mobile number and will not get the message</summary><p class="numbers">${plan.invalid.slice(0, 50).join(' · ')}${plan.invalid.length > 50 ? ' …' : ''}</p></details>` : ''}
</section>
<h2>Example${plan.messages.length > 1 ? 's' : ''}</h2>
<div class="bubbles">${plan.messages.slice(0, 3).map((m) => html`<figure><figcaption>${m.phone}${m.name ? ` · ${m.name}` : ''}</figcaption><blockquote>${m.body}</blockquote></figure>`)}</div>
<form method="post" action="/messages/send" class="actions">
  <input type="hidden" name="token" value="${token}">
  <input type="hidden" name="count" value="${plan.messages.length}">
  <input type="hidden" name="mode" value="${plan.mode}">
  <textarea name="recipients" hidden>${raw('\n')}${form.recipients}</textarea>
  <textarea name="message_body" hidden>${raw('\n')}${form.message_body}</textarea>
  <input type="hidden" name="send_at" value="${form.send_at}">
  ${form.group.map((g) => html`<input type="hidden" name="group" value="${g}">`)}
  <button class="primary" name="step" value="confirm">${plan.mode === 'test' ? 'Send as a test' : plan.sendAt ? 'Schedule' : 'Send'} ${plural(plan.messages.length, 'message')}</button>
  <button name="step" value="edit">Go back and change</button>
</form>`;

function campaignState(c, now) {
  if (c.status === 'cancelled') return ['Cancelled', 'cancelled'];
  if (!c.open) return ['Complete', 'delivered'];
  if (c.status === 'paused') return ['Paused', 'failed'];
  if (c.send_at > now) return [`Scheduled ${formatTime(c.send_at)}`, 'queued'];
  return ['In progress', 'accepted'];
}
const badge = ([label, kind]) => html`<span class="badge ${kind}">${label}</span>`;
const pager = (url, pageNo, more) => pageNo > 1 || more ? html`<p class="actions">
  ${pageNo > 1 ? html`<a href="${url}page=${pageNo - 1}">Previous page</a>` : ''}
  ${more ? html`<a href="${url}page=${pageNo + 1}">Next page</a>` : ''}</p>` : '';

export const campaigns = ({ rows, hold, now, pageNo, more }) => html`
<div id="live" ${rows.some((c) => c.open && c.status === 'active') ? raw('data-refresh') : ''}>
${hold ? html`<p class="note warn">${hold}</p>` : ''}
${rows.length ? html`<div class="scroll"><table>
  <thead><tr><th>Message</th><th>Created</th><th class="num">Recipients</th><th class="num">Sent</th><th class="num">Failed</th><th>Status</th></tr></thead>
  <tbody>${rows.map((c) => html`<tr>
    <td class="text"><a href="/messages/${c.id}">${c.body}</a>${c.test ? html` <span class="badge">Test</span>` : ''}</td>
    <td class="nowrap">${formatTime(c.created_at)}</td>
    <td class="num">${n(c.total)}</td><td class="num">${n(c.done)}</td><td class="num">${n(c.failed)}</td>
    <td class="nowrap">${badge(campaignState(c, now))}</td></tr>`)}</tbody>
</table></div>` : html`<p>There are no messages. <a href="/messages/send">Send the first message.</a></p>`}
${pager('/messages?', pageNo, more)}
</div>`;

export const campaign = ({ c, counts, rows, filter, hold, now, pageNo, more }) => html`
<div id="live" ${c.open && c.status === 'active' ? raw('data-refresh') : ''}>
${hold ? html`<p class="note warn">${hold}</p>` : ''}
<section class="card">
  <p>${badge(campaignState(c, now))}${c.test ? html` <span class="badge">Test</span>` : ''} <span class="muted">Created ${formatTime(c.created_at)}</span></p>
  <blockquote>${c.body}</blockquote>
  <div class="actions">
    ${c.status === 'active' && counts.queued ? html`<form method="post" action="/messages/${c.id}/pause"><button>Pause</button></form>` : ''}
    ${c.status === 'paused' ? html`<form method="post" action="/messages/${c.id}/resume"><button class="primary">Continue</button></form>` : ''}
    ${c.status !== 'cancelled' && counts.queued ? html`<form method="post" action="/messages/${c.id}/cancel" data-confirm="Cancel all messages that wait? You cannot start them again."><button class="danger">Cancel the messages that wait</button></form>` : ''}
    ${c.status !== 'cancelled' && counts.failed ? html`<form method="post" action="/messages/${c.id}/retry" data-confirm="Send the failed messages again?"><button>Try failed messages again</button></form>` : ''}
    <a href="/messages/${c.id}/export.csv">Download CSV</a>
  </div>
</section>
<nav class="tabs" aria-label="Status filter">
  <a href="/messages/${c.id}" ${filter ? '' : raw('aria-current="page"')}>All ${n(c.total)}</a>
  ${Object.keys(STATUS).filter((k) => counts[k]).map((k) => html`<a href="/messages/${c.id}?status=${k}" ${filter === k ? raw('aria-current="page"') : ''}>${STATUS[k]} ${n(counts[k])}</a>`)}
</nav>
<div class="scroll"><table>
  <thead><tr><th>Phone</th><th>Name</th><th class="num">SMS</th><th>Status</th><th>Last change</th></tr></thead>
  <tbody>${rows.map((m) => html`<tr><td class="nowrap">${m.phone}</td><td>${m.name}</td><td class="num">${m.parts}</td>
    <td>${badge([STATUS[m.status], m.status])}${m.error ? html`<br><small>${m.error}</small>` : ''}</td>
    <td class="nowrap">${formatTime(m.updated_at)}</td></tr>`)}</tbody>
</table></div>
${pager(`/messages/${c.id}?${filter ? `status=${filter}&` : ''}`, pageNo, more)}
</div>`;

export const contacts = ({ rows, groups, group, q, total, optouts, pageNo, more }) => html`
<div class="columns">
<form method="post" action="/contacts" class="card stack">
  <h2>Add contacts</h2>
  <label for="recipients">Phone numbers and names</label>
  <textarea id="recipients" name="recipients" rows="5" required placeholder="0811234567, Maria"></textarea>
  <p class="hint" id="recipients-info" aria-live="polite">Write one contact on each line.</p>
  <label class="file">Add from a CSV file <input type="file" id="csv" accept=".csv,.txt,text/csv,text/plain"></label>
  <label>Group (optional) <input name="group" list="groups" maxlength="60"></label>
  <datalist id="groups">${groups.map((g) => html`<option value="${g.name}">`)}</datalist>
  <button class="primary">Add contacts</button>
</form>
<form method="post" action="/optouts" class="card stack">
  <h2>Opt-out list</h2>
  <p>People on this list do not get messages. If a person replies STOP, add the number here.</p>
  <label>Phone number <input name="phone" required inputmode="tel"></label>
  <button>Add to the opt-out list</button>
  ${optouts.length ? html`<details><summary>${plural(optouts.length, 'number')} on the list</summary><ul class="plain-list">${optouts.map((o) => html`<li>${o.phone} <button class="link" formaction="/optouts/remove" formnovalidate name="remove" value="${o.phone}">Remove</button></li>`)}</ul></details>` : ''}
</form>
</div>
<h2>${plural(total, 'contact')}</h2>
<div class="actions">
  <form method="get" action="/contacts" class="actions">
    <label>Find <input type="search" name="q" value="${q}"></label>
    <label>Group <select name="group"><option value="">All</option>${groups.map((g) => html`<option value="${g.id}" ${String(g.id) === group ? raw('selected') : ''}>${g.name} (${n(g.size)})</option>`)}</select></label>
    <button>Show</button>
  </form>
  ${group ? html`<form method="post" action="/groups/${group}/delete" data-confirm="Delete this group? The contacts stay."><button class="danger">Delete this group</button></form>` : ''}
</div>
${rows.length ? html`<div class="scroll"><table>
  <thead><tr><th>Phone</th><th>Name</th><th>Groups</th><th><span class="sr">Actions</span></th></tr></thead>
  <tbody>${rows.map((c) => html`<tr><td class="nowrap">${c.phone}${c.opted_out ? html` <span class="badge opted_out">Opted out</span>` : ''}</td><td>${c.name}</td><td>${c.groups}</td>
    <td class="nowrap"><a href="/messages/send?phone=${encodeURIComponent(c.phone)}">Send</a>
    <form method="post" action="/contacts/${c.id}/delete" class="inline" data-confirm="Delete ${c.phone}?"><button class="link">Delete</button></form></td></tr>`)}</tbody>
</table></div>` : html`<p>No contacts found.</p>`}
${pager(`/contacts?q=${encodeURIComponent(q)}&group=${group}&`, pageNo, more)}`;

export const settings = ({ s }) => html`
<form method="post" action="/settings" class="stack">
  <section class="card stack">
    <h2>Phone connection</h2>
    <p>Put the MTC SIM in an Android phone. Install the <a href="https://github.com/capcom6/android-sms-gateway/releases" rel="noreferrer">SMSGate app</a> on the phone. The app shows the address, the username and the password.</p>
    <fieldset id="mode"><legend>How messages go out</legend>
      ${[['test', 'Test mode', 'The system does not send real SMS.'],
        ['local', 'Phone on the same Wi-Fi', 'In the app, set “Local Server” to on. This website speaks directly to the phone.'],
        ['cloud', 'Phone in a different location', 'In the app, set “Cloud Server” to on. Your messages go through the sms-gate.app server.'],
      ].map(([value, label, help]) => html`<label class="check"><input type="radio" name="mode" value="${value}" ${s.mode === value ? raw('checked') : ''}> <span>${label}<br><small>${help}</small></span></label>`)}
    </fieldset>
    <label data-mode="local">Phone address <input name="gateway_url" value="${s.gateway_url}" placeholder="http://192.168.1.50:8080"></label>
    <label data-mode="local cloud">Username <input name="gateway_user" value="${s.gateway_user}" autocomplete="off"></label>
    <label data-mode="local cloud">Password <input type="password" name="gateway_password" autocomplete="new-password" placeholder="${s.gateway_password ? 'Saved. Write here only to change it.' : ''}"></label>
    <label data-mode="local cloud">SIM <select name="sim">${[['', 'Default SIM of the phone'], ['1', 'SIM 1'], ['2', 'SIM 2']].map(([v, l]) => html`<option value="${v}" ${s.sim === v ? raw('selected') : ''}>${l}</option>`)}</select></label>
  </section>
  <section class="card stack">
    <h2>Speed and hours</h2>
    <p>Android usually permits 30 SMS in 30 minutes for each app. If you increase the speed, first increase the limit on the phone. The README file tells you how. MTC can block a SIM that sends too many messages.</p>
    <div class="fields">
      <label>SMS each hour <input type="number" name="per_hour" min="1" max="3600" required value="${s.per_hour}"></label>
      <label>SMS each day <input type="number" name="per_day" min="1" max="100000" required value="${s.per_day}"></label>
      <label>Start hour <input type="number" name="start_hour" min="0" max="23" required value="${s.start_hour}"></label>
      <label>End hour <input type="number" name="end_hour" min="1" max="24" required value="${s.end_hour}"></label>
    </div>
    <label>Business name <input name="business_name" required maxlength="60" value="${s.business_name}"></label>
  </section>
  <div><button class="primary">Save settings</button></div>
</form>
${s.mode === 'test' ? '' : html`<form method="post" action="/settings/test" class="card stack">
  <h2>Send one test SMS</h2>
  <p>This sends a real SMS immediately.</p>
  <label>Phone number <input name="phone" required inputmode="tel" placeholder="0811234567"></label>
  <button>Send a test SMS</button>
</form>`}
<form method="post" action="/settings/password" class="card stack">
  <h2>Change the website password</h2>
  <label>Current password <input type="password" name="current" required autocomplete="current-password"></label>
  <label>New password (10 characters or more) <input type="password" name="password" required minlength="10" autocomplete="new-password"></label>
  <button>Change password</button>
</form>`;
