'use strict';
// Software test (stubbed browser, fake transport). NOT hardware verification.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

let src = fs.readFileSync(path.join(__dirname, '..', 'js', 'app.js'), 'utf8');
const hook = "document.addEventListener('DOMContentLoaded', () => new App().init());";
assert(src.includes(hook));
src = src.replace(hook, 'window.__t = { App, Protocol, POWER_SCENARIOS };');

// Timers run 100x faster so the 3 s command timeout takes 30 ms.
const fastTimeout = (fn, ms) => setTimeout(fn, Math.max(1, Math.floor(ms / 100)));
const win = { isSecureContext: true };
const ctx = { window: win, document: { addEventListener() {} }, navigator: {}, localStorage: { getItem() { return null; }, setItem() {} }, console, setTimeout: fastTimeout, clearTimeout, setInterval, TextEncoder, TextDecoder };
win.window = win;
vm.createContext(ctx);
vm.runInContext(src, ctx);
const { App, Protocol, POWER_SCENARIOS } = ctx.window.__t;

let failed = 0;
const t = async (name, fn) => { try { await fn(); console.log('PASS ' + name); } catch (e) { failed += 1; console.log('FAIL ' + name + ': ' + e.message); } };
const flush = () => new Promise((r) => setImmediate(r));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeApp() {
  const app = new App();
  const sent = [];
  app.ble.connected = true;
  app.ble.commandChar = {};
  app.ble.write = (x) => { sent.push(x); return Promise.resolve(); };
  app.state = 'connected';
  app.toasts = [];
  app.toast = (m, type) => app.toasts.push([type, m]);
  app.updateEngine = () => {};
  app.store.apply = () => {};
  for (let i = 0; i < 5; i += 1) {
    app.cards[i] = { pscen: { value: '' }, pnote: { dataset: {}, textContent: '' }, powerApplied: null, powerError: null };
  }
  return { app, sent };
}

(async () => {
  await t('Initial status is unknown, with no error', () => {
    const { app } = makeApp();
    app.resetPowerStatus();
    app.cards.forEach((c) => {
      assert.strictEqual(c.pnote.textContent, 'Applied: unknown');
      assert.strictEqual(c.pnote.dataset.state, 'unknown');
    });
  });

  await t('NORMAL and the other 10 scenarios: sent only after selection, shown only after ACK, right meter', async () => {
    const { app, sent } = makeApp();
    for (let n = 1; n <= 5; n += 1) {
      for (const s of POWER_SCENARIOS) {
        const before = sent.length;
        const p = app.sendPowerScenario(n, { value: s.code });
        await flush();
        assert.strictEqual(sent[before], 'P,' + n + ',C,' + s.code);
        assert.notStrictEqual(app.cards[n - 1].powerApplied, s.code, 'shown before ACK');
        app.onMessage('ACK,P' + n + ',C');
        assert.strictEqual(await p, true);
        assert.strictEqual(app.cards[n - 1].powerApplied, s.code);
        assert.strictEqual(app.cards[n - 1].pnote.textContent, 'Applied: ' + s.label);
        for (let o = 1; o <= 5; o += 1) if (o !== n) assert.notStrictEqual(app.cards[o - 1].pnote.textContent, 'Applied: ' + s.label + 'x');
      }
    }
  });

  await t('ACK for another meter does not confirm the command', async () => {
    const { app } = makeApp();
    const sel = { value: 'OV' };
    const p = app.sendPowerScenario(2, sel);
    await flush();
    app.onMessage('ACK,P3,C');
    app.onMessage('ACK,2,C');
    assert.strictEqual(app.cards[1].powerApplied, null);
    app.onMessage('ACK,P2,C');
    assert.strictEqual(await p, true);
  });

  await t('ERR,P,SCENARIO: error toast, dropdown reverts, other meters unchanged', async () => {
    const { app } = makeApp();
    const ok3 = app.sendPowerScenario(3, { value: 'UV' });
    await flush();
    app.onMessage('ACK,P3,C');
    await ok3;
    const sel = { value: 'GF' };
    const p = app.sendPowerScenario(1, sel);
    await flush();
    app.onMessage('ERR,P,SCENARIO');
    assert.strictEqual(await p, false);
    assert.strictEqual(sel.value, '');
    assert.strictEqual(app.cards[2].powerApplied, 'UV');
    assert(app.toasts.some((x) => x[0] === 'error' && /Power meter 1/.test(x[1])));
    assert(/No Power reply/.test(app.cards[0].pnote.textContent));
    assert.strictEqual(app.cards[0].pnote.dataset.state, 'error');
  });

  await t('Firmware without Power module (ERR,MODULE) shows a clear error, not a silent UNKNOWN', async () => {
    const { app } = makeApp();
    const q = app.queryPowerStatus();
    await flush();
    app.onMessage('ERR,MODULE');
    await q;
    app.cards.forEach((c) => {
      assert.strictEqual(c.pnote.dataset.state, 'error');
      assert(/no Power module/.test(c.pnote.textContent), c.pnote.textContent);
    });
    assert(app.toasts.some((x) => /Power meters not available/.test(x[1])));
  });

  await t('Missing response: timeout shows a communication error', async () => {
    const { app } = makeApp();
    const sel = { value: 'OL' };
    const ok = await app.sendPowerScenario(4, sel);
    assert.strictEqual(ok, false);
    assert(/timeout/.test(app.cards[3].pnote.textContent), app.cards[3].pnote.textContent);
    assert.strictEqual(sel.value, '');
    assert.strictEqual(app.cards[3].powerApplied, null);
  });

  await t('A later valid ACK clears the error state', async () => {
    const { app } = makeApp();
    app.cards[0].powerError = 'x';
    const p = app.sendPowerScenario(1, { value: 'N' });
    await flush();
    app.onMessage('ACK,P1,C');
    await p;
    assert.strictEqual(app.cards[0].powerError, null);
    assert.strictEqual(app.cards[0].pnote.dataset.state, 'normal');
  });

  await t('Engine command queued during a Power command: serialized, no cross-resolution', async () => {
    const { app, sent } = makeApp();
    const pp = app.sendPowerScenario(2, { value: 'OV' });
    const ee = app.run(Protocol.start(1));
    await flush();
    assert.deepStrictEqual(Array.from(sent), ['P,2,C,OV']);
    app.onMessage('ACK,1,S'); // Engine ACK must not resolve the Power command
    assert.strictEqual(app.cards[1].powerApplied, null);
    app.onMessage('ACK,P2,C');
    assert.strictEqual(await pp, true);
    await flush();
    assert.deepStrictEqual(Array.from(sent), ['P,2,C,OV', 'E,1,S']);
    app.onMessage('ACK,1,S');
    assert.strictEqual(await ee, true);
  });

  await t('Engine ERR does not fail an in-flight Power command; telemetry unaffected', async () => {
    const { app } = makeApp();
    const p = app.sendPowerScenario(5, { value: 'PI' });
    await flush();
    const pk = app.stats.packets;
    app.onMessage('E,1,12,2,1500,50');
    app.onMessage('ERR,SCENARIO');
    assert.strictEqual(app.stats.packets, pk + 1);
    assert.strictEqual(app.commands.inflight !== null, true);
    app.onMessage('ACK,P5,C');
    assert.strictEqual(await p, true);
  });

  console.log(failed ? '\n' + failed + ' FAILED' : '\nall power status tests passed');
  if (failed) process.exitCode = 1;
})();
