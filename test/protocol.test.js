'use strict';
// Software test (no BLE hardware). Loads js/app.js with stubbed browser globals.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

let src = fs.readFileSync(path.join(__dirname, '..', 'js', 'app.js'), 'utf8');
const hook = "document.addEventListener('DOMContentLoaded', () => new App().init());";
assert(src.includes(hook), 'DOMContentLoaded hook not found');
src = src.replace(hook, 'window.__t = { Protocol, CommandManager, POWER_SCENARIOS, SCENARIOS };');

const win = { isSecureContext: true };
const ctx = { window: win, document: { addEventListener() {} }, navigator: {}, localStorage: { getItem() { return null; }, setItem() {} }, console, setTimeout, clearTimeout, setInterval, TextEncoder, TextDecoder };
win.window = win;
vm.createContext(ctx);
vm.runInContext(src, ctx);
const { Protocol, CommandManager, POWER_SCENARIOS, SCENARIOS } = ctx.window.__t;

let passed = 0;
const t = (name, fn) => { try { fn(); passed += 1; console.log('PASS ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } };
const ta = async (name, fn) => { try { await fn(); passed += 1; console.log('PASS ' + name); } catch (e) { console.log('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } };

const mkMgr = () => {
  const sent = [];
  const transport = { connected: true, write: (x) => { sent.push(x); return Promise.resolve(); } };
  const mgr = new CommandManager(transport, { onSent() {}, onFailed() {} });
  return { mgr, sent };
};

// ---- Engine regression ----
t('Engine commands unchanged', () => {
  assert.strictEqual(Protocol.start(1).text, 'E,1,S');
  assert.strictEqual(Protocol.stop(5).text, 'E,5,X');
  assert.strictEqual(Protocol.load(2, 75).text, 'E,2,L,75');
  assert.strictEqual(Protocol.scenario(3, 'OT').text, 'E,3,C,OT');
  assert.strictEqual(Protocol.override(1, 'CT', 95).text, 'E,1,M,CT,95');
  assert.strictEqual(Protocol.clear(1, 'CT').text, 'E,1,R,CT');
  assert.strictEqual(Protocol.clearAll(4).text, 'E,4,Z');
  assert.strictEqual(SCENARIOS.length, 6);
});
t('Engine responses and telemetry still parse', () => {
  assert.deepStrictEqual({ ...Protocol.parse('ACK,1,L') }, { kind: 'ack', engine: 1, action: 'L' });
  assert.deepStrictEqual({ ...Protocol.parse('ERR,SCENARIO') }, { kind: 'err', code: 'SCENARIO' });
  assert.strictEqual(Protocol.parse('E,2,12,2,1500,50').kind, 'telemetry');
  assert.strictEqual(Protocol.parse('F,2,12.5,3.0').fuelRate, 12.5);
  assert.strictEqual(Protocol.parse('E,2,12,2,1500').kind, 'invalid');
});

// ---- Power ----
t('11 Power scenarios, codes unique, order matches PowerScenario enum', () => {
  const names = ['NORMAL','NO_LOAD','OVERLOAD','OVERCURRENT','UNDERVOLTAGE','OVERVOLTAGE','UNDERFREQUENCY','OVERFREQUENCY','LOW_POWER_FACTOR','PHASE_IMBALANCE','GRID_FAILURE'];
  assert.deepStrictEqual(Array.from(POWER_SCENARIOS.map((s) => s.label)), names);
  assert.strictEqual(new Set(POWER_SCENARIOS.map((s) => s.code)).size, 11);
});
t('Power command text for 5 meters x 11 scenarios', () => {
  for (let n = 1; n <= 5; n += 1) POWER_SCENARIOS.forEach((s) => {
    const c = Protocol.powerScenario(n, s.code);
    assert.strictEqual(c.text, 'P,' + n + ',C,' + s.code);
    assert(c.text.length <= 95);
  });
  assert.strictEqual(Protocol.powerQuery(3).text, 'P,3,Q');
});
t('Power responses parse', () => {
  assert.deepStrictEqual({ ...Protocol.parse('ACK,P3,C') }, { kind: 'ack', engine: 'P3', action: 'C' });
  assert.deepStrictEqual({ ...Protocol.parse('ERR,P,SCENARIO') }, { kind: 'err', code: 'SCENARIO', power: true });
  assert.deepStrictEqual({ ...Protocol.parse('PS,2,GF') }, { kind: 'ps', meter: 2, code: 'GF' });
  assert.strictEqual(Protocol.parse('PS,2,ZZ').kind, 'invalid');
  assert.strictEqual(Protocol.parse('PS,9,N').kind, 'invalid');
  assert.strictEqual(Protocol.parse('ACK,P3').kind, 'invalid');
});

(async () => {
  await ta('Power ACK resolves only the matching Power command', async () => {
    const { mgr } = mkMgr();
    const p = mgr.send(Protocol.powerScenario(3, 'OV'));
    mgr.handleAck({ engine: 3, action: 'C' }); // Engine ACK must not resolve it
    assert(mgr.inflight, 'engine ACK wrongly resolved Power command');
    mgr.handleAck({ engine: 'P3', action: 'C' });
    await p;
    assert.strictEqual(mgr.inflight, null);
  });
  await ta('Engine ACK is not resolved by a Power ACK', async () => {
    const { mgr } = mkMgr();
    const p = mgr.send(Protocol.scenario(3, 'OT'));
    mgr.handleAck({ engine: 'P3', action: 'C' });
    assert(mgr.inflight, 'Power ACK wrongly resolved Engine command');
    mgr.handleAck({ engine: 3, action: 'C' });
    await p;
  });
  await ta('Power ERR rejects Power command; Engine ERR ignored for it', async () => {
    const { mgr } = mkMgr();
    const p = mgr.send(Protocol.powerScenario(2, 'XX'));
    mgr.handleErr('SCENARIO', false);
    assert(mgr.inflight, 'Engine ERR wrongly failed Power command');
    mgr.handleErr('SCENARIO', true);
    await assert.rejects(p, /Unknown scenario/);
  });
  await ta('Power ERR does not fail an in-flight Engine command', async () => {
    const { mgr } = mkMgr();
    const p = mgr.send(Protocol.start(1));
    mgr.handleErr('SCENARIO', true);
    assert(mgr.inflight, 'Power ERR wrongly failed Engine command');
    mgr.handleErr('ENGINE', false);
    await assert.rejects(p, /Unknown engine/);
  });
  await ta('Meters are independent in the queue', async () => {
    const { mgr, sent } = mkMgr();
    const a = mgr.send(Protocol.powerScenario(1, 'OL'));
    const b = mgr.send(Protocol.powerScenario(2, 'UV'));
    assert.deepStrictEqual(sent, ['P,1,C,OL']);
    mgr.handleAck({ engine: 'P1', action: 'C' });
    await a;
    assert.deepStrictEqual(sent, ['P,1,C,OL', 'P,2,C,UV']);
    mgr.handleAck({ engine: 'P2', action: 'C' });
    await b;
  });
  await ta('PS reply resolves a Power query', async () => {
    const { mgr } = mkMgr();
    const p = mgr.send(Protocol.powerQuery(4));
    mgr.handlePs({ meter: 4, code: 'N' });
    await p;
  });
  console.log('\n' + passed + ' passed' + (process.exitCode ? ', some FAILED' : ', 0 failed'));
})();
