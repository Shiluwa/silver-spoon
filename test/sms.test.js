import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countParts, needsName, normalizePhone, parseRecipients, personalize } from '../public/sms.js';

test('normalizePhone reads the usual Namibian formats', () => {
  for (const s of ['0811234567', '811234567', '264811234567', '+264811234567', '00264811234567', '+264 81 123 4567', '081-123-4567', '+264 (0)81 123 4567']) {
    assert.equal(normalizePhone(s), '+264811234567', s);
  }
  assert.equal(normalizePhone('+27821234567'), '+27821234567');
  for (const s of ['', '081123456', '08112345678', '061234567', '27821234567', '2.64811E+11', 'abc', '+264811', null]) {
    assert.equal(normalizePhone(s), null, String(s));
  }
});

test('countParts follows the GSM limits', () => {
  const parts = (s) => countParts(s).parts;
  assert.equal(parts(''), 0);
  assert.equal(parts('a'.repeat(160)), 1);
  assert.equal(parts('a'.repeat(161)), 2);
  assert.equal(parts('a'.repeat(306)), 2);
  assert.equal(parts('a'.repeat(307)), 3);
  assert.equal(parts('€'.repeat(80)), 1);
  assert.equal(parts('€'.repeat(81)), 2);
  assert.equal(parts('€'.repeat(153)), 3); // 76 of these characters go in one part, not 76.5
  assert.equal(parts('’'.repeat(70)), 1);
  assert.equal(parts('’'.repeat(71)), 2);
  assert.equal(parts('😀'.repeat(35)), 1);
  assert.deepEqual(countParts('It’s').special, ['’']);
});

test('parseRecipients reads lists and CSV files', () => {
  const r = parseRecipients('0811234567, Maria\n"Shikongo, Tom";+264851234567\n0811234567\n0811111111, 0812222222\nhello\n08112');
  assert.deepEqual(r.recipients, [
    { phone: '+264811234567', name: 'Maria' }, { phone: '+264851234567', name: 'Shikongo, Tom' },
    { phone: '+264811111111', name: '' }, { phone: '+264812222222', name: '' }]);
  assert.equal(r.duplicates, 1);
  assert.deepEqual(r.invalid, ['hello', '08112']);

  const csv = parseRecipients('\uFEFFID,Full name,Town,Cell number\r\n811111111,Anna,Windhoek,0813333333\r\n2,Ben,Oranjemund,\r\n');
  assert.deepEqual(csv.recipients, [{ phone: '+264813333333', name: 'Anna' }]);
  assert.equal(csv.invalid.length, 1);
});

test('personalize adds the name', () => {
  assert.equal(personalize('Hi {name}!', '$& Maria'), 'Hi $& Maria!');
  assert.equal(personalize('Hi {name|customer}!', ''), 'Hi customer!');
  assert.equal(needsName('Hi {name}'), true);
  assert.equal(needsName('Hi {name|customer}'), false);
});
