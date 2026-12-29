import { randomBytes } from 'node:crypto';
import { createApp } from './src/app.js';
import { openDb } from './src/db.js';
import { Worker } from './src/worker.js';

const { PORT = '3000', HOST = '127.0.0.1', DATA_DIR = 'data', SECURE_COOKIES } = process.env;

const db = openDb(DATA_DIR);
const worker = new Worker(db);
const setupCode = randomBytes(12).toString('hex');
const server = createApp({ db, worker, setupCode, secureCookies: SECURE_COOKIES === '1' });

server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is in use. Is the website already open? Try PORT=3001.` : e);
  process.exit(1);
});
server.listen(Number(PORT), HOST, () => {
  const address = `http://${['127.0.0.1', '0.0.0.0', '::'].includes(HOST) ? 'localhost' : HOST}:${PORT}`;
  worker.start();
  console.log(db.settings().password_hash
    ? `The website is ready: ${address}`
    : `Open this link to set the password:\n  ${address}/setup?code=${setupCode}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    server.close();
    server.closeAllConnections();
    await worker.stop();
    db.close();
    process.exit(0);
  });
}
