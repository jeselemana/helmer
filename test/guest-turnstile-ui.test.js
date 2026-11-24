import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { JSDOM } from 'jsdom';
const source = await fs.readFile(new URL('../public/security.js', import.meta.url), 'utf8');

for (const cancel of [false, true]) test(`guest verification ${cancel ? 'cancels on identity change' : 'retries with a fresh proof and the same key'}`, async () => {
  const dom = new JSDOM('<body></body>', { url: 'http://localhost:5050', runScripts: 'outside-only' });
  const { window } = dom;
  window.Headers = Headers;
  const calls = [];
  window.fetch = async (url, init) => {
    if (url === '/api/auth/config') return Response.json({ turnstileSiteKey: 'test-site' });
    calls.push(init);
    return calls.length === 1 ? Response.json({ code: 'BOT_VERIFICATION_REQUIRED' }, { status: 403 }) : Response.json({ reply: 'OK' });
  };
  window.turnstile = {
    render(slot, options) {
      assert.equal(options.action, 'guest-ai');
      queueMicrotask(() => cancel
        ? window.dispatchEvent(new window.Event('helmer:user-changed'))
        : options.callback('fresh-proof'));
      return 'widget';
    },
    remove() {},
  };
  window.eval(source);
  try {
    const request = window.fetch('/api/ask', { method: 'POST', body: '{}' });
    if (cancel) {
      await assert.rejects(request, { name: 'AbortError' });
      assert.equal(calls.length, 1);
    } else {
      assert.equal((await request).status, 200);
      assert.equal(calls.length, 2);
      assert.equal(calls[1].headers.get('X-Helmer-Turnstile-Token'), 'fresh-proof');
      assert.equal(calls[0].headers.get('Idempotency-Key'), calls[1].headers.get('Idempotency-Key'));
    }
    assert.equal(window.document.querySelector('.modal-backdrop'), null);
  } finally { window.close(); }
});
