import { countParts, parseRecipients } from './sms.js';

const $ = (id) => document.getElementById(id);
const count = (n, one, many = one + 's') => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

// Ask before an action that you cannot undo. The listener is on the document because #live changes.
document.addEventListener('submit', (e) => {
  const question = e.target.dataset.confirm;
  if (question && !confirm(question)) e.preventDefault();
});

const recipients = $('recipients');
if (recipients) {
  const info = $('recipients-info');
  const help = info.textContent;
  const update = () => {
    if (!recipients.value.trim()) { info.textContent = help; return; }
    const r = parseRecipients(recipients.value);
    info.textContent = [
      `${count(r.recipients.length, 'correct number')}.`,
      r.duplicates && `${count(r.duplicates, 'duplicate')}.`,
      r.invalid.length && `Not correct: ${r.invalid.slice(0, 3).join(', ')}${r.invalid.length > 3 ? ` and ${r.invalid.length - 3} more` : ''}.`,
    ].filter(Boolean).join(' ');
  };
  let timer;
  recipients.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(update, 200); });
  update();

  $('csv').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const bytes = await file.arrayBuffer();
    e.target.value = '';
    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      text = new TextDecoder('windows-1252').decode(bytes); // older Excel files
    }
    if (text.includes('\0')) {
      info.textContent = 'This file is not a CSV file. In Excel, use “Save as” and select CSV.';
      return;
    }
    // Read the file alone, because its header line applies only to the file.
    const parsed = parseRecipients(text);
    const lines = parsed.recipients.map((r) => (r.name ? `${r.phone}, "${r.name.replaceAll('"', '""')}"` : r.phone));
    recipients.value = [recipients.value.trim(), ...lines, ...parsed.invalid].filter(Boolean).join('\n') + '\n';
    update();
  });
}

const message = $('message_body');
if (message) {
  const info = $('message-info');
  const help = info.textContent;
  const update = () => {
    const c = countParts(message.value.trim());
    info.textContent = !c.parts ? help
      : `${c.length} of ${c.limit} characters. ${count(c.parts, 'SMS', 'SMS')} for each person.` +
        (c.unicode ? ` Special characters make each SMS shorter: ${c.special.slice(0, 5).join(' ')}` : '');
  };
  message.addEventListener('input', update);
  update();
}

const mode = $('mode');
if (mode) {
  const update = () => {
    const value = mode.querySelector('input:checked')?.value;
    document.querySelectorAll('[data-mode]').forEach((el) => { el.hidden = !el.dataset.mode.split(' ').includes(value); });
  };
  mode.addEventListener('change', update);
  update();
}

// Show the progress without a full page load.
setInterval(async () => {
  const live = $('live');
  if (!live?.hasAttribute('data-refresh') || document.hidden || live.contains(document.activeElement)) return;
  try {
    const res = await fetch(location.href);
    if (!res.ok || res.redirected) return;
    const next = new DOMParser().parseFromString(await res.text(), 'text/html').getElementById('live');
    if (next && !live.contains(document.activeElement)) live.replaceWith(next);
  } catch { /* the server is not available: try again later */ }
}, 4000);
