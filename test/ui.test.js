'use strict';
// Software test (no browser, no BLE hardware). Verifies the Engine-card Power Scenario integration.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const root = path.join(__dirname, '..');
let src = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'css', 'style.css'), 'utf8');

const hook = "document.addEventListener('DOMContentLoaded', () => new App().init());";
assert(src.includes(hook), 'DOMContentLoaded hook not found');
src = src.replace(hook, 'window.__t = { App, POWER_SCENARIOS };');

const win = { isSecureContext: true };
const ctx = { window: win, document: { addEventListener() {} }, navigator: {}, localStorage: { getItem() { return null; }, setItem() {} }, console, setTimeout, clearTimeout, setInterval, TextEncoder, TextDecoder };
win.window = win;
vm.createContext(ctx);
vm.runInContext(src, ctx);
const { App, POWER_SCENARIOS } = ctx.window.__t;

let failed = 0;
const t = async (name, fn) => { try { await fn(); console.log('PASS ' + name); } catch (e) { failed += 1; console.log('FAIL ' + name + ': ' + e.message); } };

(async () => {
  await t('Obsolete Power section is gone from app, html and css', () => {
    ['powerGrid', 'powerNote', 'powerCards', 'buildPower', 'updatePowerControls', 'data-pwr'].forEach((k) => {
      assert(!src.includes(k), 'app.js still contains ' + k);
      assert(!html.includes(k), 'index.html still contains ' + k);
    });
    ['power-card', 'section-gap'].forEach((k) => assert(!css.includes(k), 'style.css still contains ' + k));
    assert(!html.includes('Power Meters'), 'Power Meters heading still in html');
  });

  const app = new App();

  await t('All 5 Engine cards have Engine Scenario and Power Scenario selectors', () => {
    for (let n = 1; n <= 5; n += 1) {
      const h = app.cardHtml(n);
      assert(h.includes('>Engine Scenario<'), 'card ' + n + ' lacks Engine Scenario label');
      assert(h.includes('>Power Scenario<'), 'card ' + n + ' lacks Power Scenario label');
      assert(h.includes("data-act='scenario'"), 'card ' + n + ' lacks engine select');
      assert(h.includes("data-act='powerScenario'"), 'card ' + n + ' lacks power select');
      assert(h.includes("data-f='pnote'"), 'card ' + n + ' lacks applied label');
      POWER_SCENARIOS.forEach((s) => assert(h.includes("value='" + s.code + "'"), 'card ' + n + ' missing option ' + s.code));
      assert(!/Apply Scenario|Return to NORMAL/.test(h), 'card ' + n + ' still has Apply/Return button');
    }
    assert.strictEqual(POWER_SCENARIOS.length, 11);
    assert.strictEqual(POWER_SCENARIOS[0].label, 'NORMAL');
  });

  // Fake cards and transport.
  const sent = [];
  app.ble.connected = true;
  app.ble.commandChar = {};
  app.ble.write = (text) => { sent.push(text); return Promise.resolve(); };
  app.state = 'connected';
  app.toasts = [];
  app.toast = (m, type) => app.toasts.push([type, m]);
  for (let i = 0; i < 5; i += 1) {
    app.cards[i] = { pscen: { value: '' }, pnote: { dataset: {}, textContent: '' }, powerApplied: null };
  }
  const flush = () => new Promise((r) => setImmediate(r));

  await t('Selecting a Power scenario sends P,<n>,C,<code> immediately, label updates only after ACK', async () => {
    const sel = { value: 'OV' };
    const p = app.sendPowerScenario(3, sel);
    await flush();
    assert.deepStrictEqual(Array.from(sent), ['P,3,C,OV']);
    assert.strictEqual(app.cards[2].powerApplied, null, 'label changed before ACK');
    app.onMessage('ACK,P3,C');
    assert.strictEqual(await p, true);
    assert.strictEqual(app.cards[2].powerApplied, 'OV');
    assert.strictEqual(app.cards[2].pnote.textContent, 'Applied: OVERVOLTAGE');
    assert.strictEqual(app.cards[2].pnote.dataset.state, 'testing');
  });

  await t('NORMAL from the dropdown restores NORMAL', async () => {
    const p = app.sendPowerScenario(3, { value: 'N' });
    await flush();
    assert.strictEqual(sent[sent.length - 1], 'P,3,C,N');
    app.onMessage('ACK,P3,C');
    await p;
    assert.strictEqual(app.cards[2].pnote.textContent, 'Applied: NORMAL');
    assert.strictEqual(app.cards[2].pnote.dataset.state, 'normal');
  });

  await t('Meters are independent: ERR on meter 2 leaves meter 3 and others unchanged', async () => {
    const sel = { value: 'GF' };
    const p = app.sendPowerScenario(2, sel);
    await flush();
    assert.strictEqual(sent[sent.length - 1], 'P,2,C,GF');
    app.onMessage('ERR,P,SCENARIO');
    assert.strictEqual(await p, false);
    assert.strictEqual(app.cards[1].powerApplied, null);
    assert.strictEqual(sel.value, '', 'select not reverted');
    assert.strictEqual(app.cards[2].powerApplied, 'N');
    assert(app.toasts.some((x) => x[0] === 'error' && /Power meter 2/.test(x[1])), 'no error toast');
  });

  await t('All 5 meters x 11 scenarios send the right command and ACK', async () => {
    for (let n = 1; n <= 5; n += 1) {
      for (const s of POWER_SCENARIOS) {
        const before = sent.length;
        const p = app.sendPowerScenario(n, { value: s.code });
        await flush();
        assert.strictEqual(sent[before], 'P,' + n + ',C,' + s.code);
        app.onMessage('ACK,P' + n + ',C');
        assert.strictEqual(await p, true);
        assert.strictEqual(app.cards[n - 1].powerApplied, s.code);
      }
    }
  });

  await t('Invalid scenario code is rejected locally and sends nothing', async () => {
    const before = sent.length;
    const sel = { value: 'ZZ' };
    assert.strictEqual(await app.sendPowerScenario(1, sel), false);
    assert.strictEqual(sent.length, before);
  });

  await t('PS reply updates the applied label of the right card only', () => {
    app.onMessage('PS,4,UF');
    assert.strictEqual(app.cards[3].powerApplied, 'UF');
    assert.strictEqual(app.cards[3].pnote.textContent, 'Applied: UNDERFREQUENCY');
    assert.strictEqual(app.cards[0].powerApplied, 'GF');
  });

  console.log(failed ? '\n' + failed + ' FAILED' : '\nall UI tests passed');
  if (failed) process.exitCode = 1;
})();
