import { createServer } from 'node:http';

/** Simulates the HTTP API of the SMSGate app. */
export async function fakePhone() {
  const phone = { messages: new Map(), sent: [], loseAnswer: false, reject: false, state: 'Sent', error: null };
  const server = createServer(async (req, res) => {
    const reply = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    if (req.headers.authorization !== 'Basic ' + Buffer.from('sms:secret').toString('base64')) return reply(401, { message: 'no' });
    if (req.method === 'POST' && req.url === '/message') {
      let text = '';
      for await (const c of req) text += c;
      const m = JSON.parse(text);
      if (phone.reject) return reply(400, { message: 'bad number' });
      if (phone.messages.has(m.id)) return reply(409, { message: 'duplicate' });
      phone.messages.set(m.id, m);
      phone.sent.push(m);
      if (phone.loseAnswer) return req.socket.destroy();
      return reply(202, { id: m.id, state: 'Pending', recipients: [] });
    }
    const m = phone.messages.get(req.url.split('/')[2]);
    if (!m) return reply(404, { message: 'not found' });
    return reply(200, { id: m.id, state: phone.state, recipients: [{ phoneNumber: m.phoneNumbers[0], state: phone.state, error: phone.error }] });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  phone.url = `http://127.0.0.1:${server.address().port}`;
  phone.close = () => { server.closeAllConnections(); server.close(); };
  return phone;
}
