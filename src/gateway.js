// Client for the "SMSGate" Android app (https://github.com/capcom6/android-sms-gateway).
// The app has the same API on the phone (local mode) and on its cloud server (cloud mode).

export const CLOUD_URL = 'https://api.sms-gate.app/3rdparty/v1';

export class GatewayError extends Error {
  /** @param {boolean} rejected true if the gateway refused this message and a retry cannot help */
  constructor(message, { rejected = false, status = 0 } = {}) {
    super(message);
    this.rejected = rejected;
    this.status = status;
  }
}

export function isConfigured(s) {
  return s.mode === 'cloud' || s.mode === 'local'
    ? Boolean(s.gateway_user && s.gateway_password && (s.mode === 'cloud' || s.gateway_url))
    : false;
}

async function call(s, method, path, body) {
  const base = s.mode === 'cloud' ? CLOUD_URL : s.gateway_url.replace(/\/+$/, '');
  let res;
  let text;
  try {
    res = await fetch(base + path, {
      method,
      headers: {
        authorization: 'Basic ' + Buffer.from(`${s.gateway_user}:${s.gateway_password}`).toString('base64'),
        ...(body && { 'content-type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
      redirect: 'error',
    });
    text = await res.text();
  } catch (e) {
    const reason = e.name === 'TimeoutError' ? 'no answer in 15 seconds' : e.cause?.code || e.message;
    throw new GatewayError(`The phone gateway is not available (${reason}).`);
  }
  let data = null;
  try { data = JSON.parse(text); } catch { /* some errors are not JSON */ }
  if (res.ok) return data;
  const detail = String(data?.message ?? '').slice(0, 200);
  if (res.status === 401 || res.status === 403) {
    throw new GatewayError('The phone gateway refused the username or the password.', { status: res.status });
  }
  throw new GatewayError(`The phone gateway gave error ${res.status}${detail && `: ${detail}`}.`, {
    status: res.status,
    rejected: [400, 413, 422].includes(res.status),
  });
}

/** Gives one message to the gateway. The id lets us ask about the message if the answer is lost. */
export async function send(s, { id, phone, body }) {
  try {
    await call(s, 'POST', '/message', {
      id,
      textMessage: { text: body },
      phoneNumbers: [phone],
      withDeliveryReport: true,
      ttl: 86_400,
      ...(s.sim && { simNumber: Number(s.sim) }),
    });
  } catch (e) {
    if (e.status !== 409) throw e; // 409: the gateway already has this id
  }
}

/** Returns { state, error }, or null if the gateway does not know the id. */
export async function getState(s, id) {
  try {
    const data = await call(s, 'GET', '/message/' + encodeURIComponent(id));
    if (!data?.state) throw new GatewayError('The phone gateway gave an answer that is not correct. Check the address.');
    return { state: data.state, error: data.recipients?.[0]?.error || '' };
  } catch (e) {
    if (e.status === 404) return null;
    throw e;
  }
}
