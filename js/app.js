'use strict';

/*
 * ESP32 BLE Configurator - EngineBLE client
 * Protocol source: firmware-reference/EngineBLE.cpp (verified).
 * Items marked UNVERIFIED depend on EngineSimulator.h, which is not in the reference folder.
 */ 

(() => {
  const APP_VERSION = '1.0.0';

  const CONFIG = Object.freeze({
    deviceName: 'BLE_RND-Sim',
    serviceUuid: '7b2e0001-6f5a-4c8d-9a21-123456789001',
    telemetryUuid: '7b2e0002-6f5a-4c8d-9a21-123456789001',
    commandUuid: '7b2e0003-6f5a-4c8d-9a21-123456789001',
    engineCount: 5,
    commandTimeoutMs: 3000,
    connectTimeoutMs: 15000,
    maxCommandBytes: 95,
    minStaleMs: 5000,
    prefsKey: 'esp32-ble-configurator.prefs',
    // UNVERIFIED: numeric values of EngineState (sent as uint8_t in the E packet).
    stateNames: Object.freeze({ 0: 'OFF', 1: 'CRANKING', 2: 'RUNNING', 3: 'STOPPING' })
  });

  // Verified: opcodes accepted by EngineBLE::parseScenario()
  const SCENARIOS = [
    { code: 'N', label: 'Normal' },
    { code: 'OT', label: 'Over Temperature' },
    { code: 'OP', label: 'Low Oil Pressure' },
    { code: 'FP', label: 'Low Fuel Pressure' },
    { code: 'OB', label: 'Over Boost' },
    { code: 'LB', label: 'Low Battery' }
  ];

  // Verified: parameter codes from EngineBLE::parseParameter(). Load uses the L command.
  // UNVERIFIED: min/max/units are provisional UI limits. The ESP32 gives the final answer (ERR,MANUAL).
  const PARAMS = [
    { code: 'RPM', label: 'Engine Speed', unit: 'rpm', min: 0, max: 4000, step: 10, field: 'rpm' },
    { code: 'BP', label: 'Boost Pressure', unit: 'kPa', min: 0, max: 600, step: 1, field: 'boost' },
    { code: 'OP', label: 'Oil Pressure', unit: 'kPa', min: 0, max: 1000, step: 1, field: 'oilP' },
    { code: 'FP', label: 'Fuel Pressure', unit: 'kPa', min: 0, max: 1000, step: 1, field: 'fuelP' },
    { code: 'FR', label: 'Fuel Rate', unit: 'L/h', min: 0, max: 500, step: 0.1, field: 'fuelRate' },
    { code: 'CT', label: 'Coolant Temperature', unit: 'Â°C', min: -40, max: 150, step: 1, field: 'coolant' },
    { code: 'OT', label: 'Oil Temperature', unit: 'Â°C', min: -40, max: 150, step: 1, field: 'oilT' },
    { code: 'BV', label: 'Battery Voltage', unit: 'V', min: 0, max: 32, step: 0.1, field: 'batt' },
    { code: 'LOAD', label: 'Engine Load', unit: '%', min: 0, max: 100, step: 1, field: 'load', isLoad: true }
  ];

  // Verified: ERR codes sent by EngineBLE::processCommand()
  const ERROR_TEXT = {
    FORMAT: 'Malformed command',
    MODULE: 'Unknown module',
    ENGINE: 'Unknown engine number',
    VALUE: 'Value rejected by the ESP32',
    SCENARIO: 'Unknown scenario',
    PARAMETER: 'Unknown parameter',
    MANUAL: 'The ESP32 rejected the manual override value',
    ACTION: 'Unknown action',
    METER: 'Unknown Power meter number'
  };

  // PROPOSED Power protocol (see firmware-proposed/). Index = PowerScenario enum value in PowerSimulator.h.
  const POWER_METER_COUNT = 5;
  const POWER_SCENARIOS = [
    { code: 'N', label: 'NORMAL' },
    { code: 'NL', label: 'NO_LOAD' },
    { code: 'OL', label: 'OVERLOAD' },
    { code: 'OC', label: 'OVERCURRENT' },
    { code: 'UV', label: 'UNDERVOLTAGE' },
    { code: 'OV', label: 'OVERVOLTAGE' },
    { code: 'UF', label: 'UNDERFREQUENCY' },
    { code: 'OF', label: 'OVERFREQUENCY' },
    { code: 'LP', label: 'LOW_POWER_FACTOR' },
    { code: 'PI', label: 'PHASE_IMBALANCE' },
    { code: 'GF', label: 'GRID_FAILURE' }
  ];

  /* ---------------- Utilities ---------------- */

  const $ = (id) => document.getElementById(id);
  const fmtNum = (v) => String(Math.round(v * 100) / 100);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const refreshIcons = () => { if (window.lucide) window.lucide.createIcons(); };
  const show = (v, d) => (v === null || v === undefined ? '--' : Number(v).toFixed(d));

  const withTimeout = (promise, ms, message) => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); }
    );
  });

  const validateNumber = (raw, min, max) => {
    const text = String(raw).trim();
    if (text === '') return { error: 'Enter a value' };
    const value = Number(text);
    if (!Number.isFinite(value)) return { error: 'Not a valid number' };
    if (value < min || value > max) return { error: 'Must be between ' + min + ' and ' + max };
    return { value };
  };

  const friendlyError = (e) => {
    switch (e && e.name) {
      case 'SecurityError':
        return 'Bluetooth access was blocked. Open the page over HTTPS or localhost and allow Bluetooth.';
      case 'NetworkError':
        return 'Could not connect to the ESP32. Make sure it is powered, in range and not connected to another device.';
      case 'NotSupportedError':
        return 'This device or browser does not support the required Bluetooth features.';
      default:
        return (e && e.message) || 'Unknown Bluetooth error';
    }
  };

  /* ---------------- Protocol (EngineBLE) ---------------- */

  const Protocol = {
    command(engine, action, param, value) {
      const parts = ['E', engine, action];
      if (param !== undefined) parts.push(param);
      if (value !== undefined) parts.push(fmtNum(value));
      return { engine, action, key: [engine, action, param || ''].join(':'), text: parts.join(',') };
    },
    start: (n) => Protocol.command(n, 'S'),
    stop: (n) => Protocol.command(n, 'X'),
    load: (n, v) => Protocol.command(n, 'L', undefined, v),
    scenario: (n, code) => Protocol.command(n, 'C', code),
    override: (n, param, v) => Protocol.command(n, 'M', param, v),
    clear: (n, param) => Protocol.command(n, 'R', param),
    clearAll: (n) => Protocol.command(n, 'Z'),
    // Power module (proposed firmware): P,<n>,C,<code> -> ACK,P<n>,C ; P,<n>,Q -> PS,<n>,<code>
    powerScenario: (n, code) => ({ engine: 'P' + n, action: 'C', key: 'P' + n + ':C', text: ['P', n, 'C', code].join(',') }),
    powerQuery: (n) => ({ engine: 'P' + n, action: 'Q', key: 'P' + n + ':Q', text: ['P', n, 'Q'].join(',') }),

    // Telemetry: E,n,sa,state,rpm,load | P,n,boost,oilP,fuelP | T,n,coolant,oilT,batt | F,n,rate,used | H,n,hours
    // Responses: ACK,n,action | ERR,code
    parse(line) {
      const invalid = { kind: 'invalid', raw: line };
      const t = line.split(',').map((s) => s.trim());
      const type = t[0];
      const num = (s) => (s !== undefined && s !== '' && Number.isFinite(Number(s)) ? Number(s) : null);

      if (type === 'ACK' && /^P[1-9]$/.test(t[1] || '')) {
        return t.length === 3 && t[2] ? { kind: 'ack', engine: t[1], action: t[2] } : invalid;
      }
      if (type === 'ERR' && t[1] === 'P') {
        return t.length === 3 && t[2] ? { kind: 'err', code: t[2], power: true } : invalid;
      }
      if (type === 'PS') {
        const meter = num(t[1]);
        const known = POWER_SCENARIOS.some((s) => s.code === t[2]);
        return t.length === 3 && Number.isInteger(meter) && meter >= 1 && meter <= POWER_METER_COUNT && known ? { kind: 'ps', meter, code: t[2] } : invalid;
      }
      if (type === 'ACK') {
        const engine = num(t[1]);
        if (t.length !== 3 || engine === null || !t[2]) return invalid;
        return { kind: 'ack', engine, action: t[2] };
      }
      if (type === 'ERR') {
        return t.length === 2 && t[1] ? { kind: 'err', code: t[1] } : invalid;
      }

      const lengths = { E: 6, P: 5, T: 5, F: 4, H: 3 };
      if (!Object.prototype.hasOwnProperty.call(lengths, type) || t.length !== lengths[type]) return invalid;

      const v = t.slice(1).map(num);
      if (v.some((x) => x === null)) return invalid;
      const engine = v[0];
      if (!Number.isInteger(engine) || engine < 1 || engine > CONFIG.engineCount) return invalid;

      const d = { kind: 'telemetry', type, engine };
      switch (type) {
        case 'E': Object.assign(d, { sa: v[1], state: v[2], rpm: v[3], load: v[4] }); break;
        case 'P': Object.assign(d, { boost: v[1], oilP: v[2], fuelP: v[3] }); break;
        case 'T': Object.assign(d, { coolant: v[1], oilT: v[2], batt: v[3] }); break;
        case 'F': Object.assign(d, { fuelRate: v[1], fuelUsed: v[2] }); break;
        case 'H': Object.assign(d, { hours: v[1] }); break;
        default: return invalid;
      }
      return d;
    }
  };

  /* ---------------- Engine state ---------------- */

  class EngineStore {
    constructor(count) {
      this.engines = Array.from({ length: count }, (_, i) => ({
        number: i + 1, sa: null, state: null, rpm: null, load: null,
        boost: null, oilP: null, fuelP: null, coolant: null, oilT: null, batt: null,
        fuelRate: null, fuelUsed: null, hours: null,
        lastSeen: 0,
        overrides: new Map() // overrides this app sent; the firmware does not report them back
      }));
    }
    get(n) { return this.engines[n - 1]; }
    apply(d) {
      const e = this.get(d.engine);
      const { kind, type, engine, ...fields } = d;
      Object.assign(e, fields);
      e.lastSeen = Date.now();
      return e;
    }
    clearLive() { this.engines.forEach((e) => { e.lastSeen = 0; }); }
  }

  /* ---------------- BLE transport ---------------- */

  class BleClient {
    constructor(handlers) {
      this.handlers = handlers;
      this.device = null;
      this.telemetryChar = null;
      this.commandChar = null;
      this.connected = false;
      this.decoder = new TextDecoder('utf-8');
      this.encoder = new TextEncoder();
      this.onNotify = this.onNotify.bind(this);
      this.onGattDisconnected = this.onGattDisconnected.bind(this);
    }

    static isSupported() {
      return Boolean(navigator.bluetooth) && window.isSecureContext;
    }

    requestDevice() {
      return navigator.bluetooth.requestDevice({
        filters: [{ name: CONFIG.deviceName }, { services: [CONFIG.serviceUuid] }],
        optionalServices: [CONFIG.serviceUuid]
      });
    }

    async open(device) {
      this.teardown(false);
      this.device = device;
      device.addEventListener('gattserverdisconnected', this.onGattDisconnected);
      try {
        const server = await withTimeout(device.gatt.connect(), CONFIG.connectTimeoutMs, 'Connection timed out');
        const service = await server.getPrimaryService(CONFIG.serviceUuid);
        this.telemetryChar = await service.getCharacteristic(CONFIG.telemetryUuid);
        this.commandChar = await service.getCharacteristic(CONFIG.commandUuid);

        const tp = this.telemetryChar.properties;
        if (!tp.notify && !tp.indicate) throw new Error('Telemetry characteristic does not support notifications');
        const cp = this.commandChar.properties;
        if (!cp.write && !cp.writeWithoutResponse) throw new Error('Command characteristic is not writable');

        this.telemetryChar.removeEventListener('characteristicvaluechanged', this.onNotify);
        this.telemetryChar.addEventListener('characteristicvaluechanged', this.onNotify);
        await this.telemetryChar.startNotifications();
        this.connected = true;
      } catch (err) {
        this.teardown(true);
        throw err;
      }
    }

    teardown(disconnectGatt) {
      const ch = this.telemetryChar;
      if (ch) {
        ch.removeEventListener('characteristicvaluechanged', this.onNotify);
        if (this.connected && this.device && this.device.gatt.connected) {
          ch.stopNotifications().catch(() => {});
        }
      }
      if (this.device) {
        this.device.removeEventListener('gattserverdisconnected', this.onGattDisconnected);
        if (disconnectGatt && this.device.gatt.connected) this.device.gatt.disconnect();
      }
      this.telemetryChar = null;
      this.commandChar = null;
      this.connected = false;
    }

    disconnect() {
      const was = this.connected;
      this.teardown(true);
      if (was) this.handlers.onDisconnected({ unexpected: false });
    }

    onGattDisconnected() {
      if (!this.connected) return;
      this.teardown(false);
      this.handlers.onDisconnected({ unexpected: true });
    }

    onNotify(event) {
      const text = this.decoder.decode(event.target.value).replace(/\u0000/g, '');
      text.split(/[\r\n]+/).map((s) => s.trim()).filter(Boolean).forEach((line) => this.handlers.onMessage(line));
    }

    async write(text) {
      if (!this.connected || !this.commandChar) throw new Error('Not connected');
      const bytes = this.encoder.encode(text);
      if (bytes.length > CONFIG.maxCommandBytes) throw new Error('Command is too long for the ESP32 buffer');
      const ch = this.commandChar;
      if (ch.properties.write && ch.writeValueWithResponse) await ch.writeValueWithResponse(bytes);
      else if (ch.properties.write) await ch.writeValue(bytes);
      else await ch.writeValueWithoutResponse(bytes);
    }
  }

  /* ---------------- Command queue ---------------- */

  class CommandManager {
    constructor(transport, hooks) {
      this.transport = transport;
      this.hooks = hooks;
      this.queue = [];
      this.inflight = null;
    }

    send(cmd) {
      if (!this.transport.connected) return Promise.reject(new Error('Not connected'));

      // Identical command already in flight: share its result instead of sending twice.
      if (this.inflight && this.inflight.cmd.text === cmd.text) return this.inflight.promise;

      // Same target still waiting in the queue: keep only the newest value.
      const queued = this.queue.find((q) => q.cmd.key === cmd.key);
      if (queued) { queued.cmd = cmd; return queued.promise; }

      const item = { cmd, timer: null };
      item.promise = new Promise((resolve, reject) => { item.resolve = resolve; item.reject = reject; });
      this.queue.push(item);
      this.pump();
      return item.promise;
    }

    pump() {
      if (this.inflight || this.queue.length === 0) return;
      const item = this.queue.shift();
      this.inflight = item;
      item.timer = setTimeout(() => this.finish(item, new Error('No response from the ESP32 (timeout)')), CONFIG.commandTimeoutMs);
      this.hooks.onSent();
      this.transport.write(item.cmd.text).catch((err) => this.finish(item, err));
    }

    finish(item, error) {
      if (this.inflight !== item) return;
      clearTimeout(item.timer);
      this.inflight = null;
      if (error) { this.hooks.onFailed(); item.reject(error); } else item.resolve();
      this.pump();
    }

    handleAck(ack) {
      const cur = this.inflight;
      if (cur && cur.cmd.engine === ack.engine && cur.cmd.action === ack.action) this.finish(cur, null);
    }

    // ERR carries no engine number, so it can only belong to the command in flight.
    handlePs(ps) {
      const cur = this.inflight;
      if (cur && cur.cmd.engine === 'P' + ps.meter && cur.cmd.action === 'Q') this.finish(cur, null);
    }

    handleErr(code, isPower) {
      const cur0 = this.inflight;
      if (cur0) {
        const curIsPower = String(cur0.cmd.engine).charAt(0) === 'P';
        // Power ERR only fails a Power command and Engine ERR only an Engine command (MODULE applies to either).
        if (curIsPower !== Boolean(isPower) && code !== 'MODULE') return;
      }
      if (this.inflight) this.finish(this.inflight, new Error(ERROR_TEXT[code] || ('ESP32 error: ' + code)));
    }

    rejectAll(error) {
      const pending = [this.inflight, ...this.queue].filter(Boolean);
      if (this.inflight) clearTimeout(this.inflight.timer);
      this.inflight = null;
      this.queue = [];
      pending.forEach((item) => { this.hooks.onFailed(); item.reject(error); });
    }
  }

  /* ---------------- Preferences ---------------- */

  const Prefs = {
    defaults: { compact: false, extra: true, staleMs: 5000, confirmReset: true, loadOnRelease: true },
    load() {
      try {
        const raw = localStorage.getItem(CONFIG.prefsKey);
        return Object.assign({}, this.defaults, raw ? JSON.parse(raw) : {});
      } catch (e) {
        return Object.assign({}, this.defaults);
      }
    },
    save(p) {
      try { localStorage.setItem(CONFIG.prefsKey, JSON.stringify(p)); } catch (e) { /* storage unavailable */ }
    }
  };

  /* ---------------- Application / UI ---------------- */

  class App {
    constructor() {
      this.prefs = Prefs.load();
      this.store = new EngineStore(CONFIG.engineCount);
      this.stats = { packets: 0, invalid: 0, lastPacket: 0, cmdSent: 0, cmdFailed: 0 };
      this.state = 'disconnected';
      this.busy = false;
      this.dashboardVisible = false;
      this.cards = [];
      this.loadTimers = {};
      this.overrideEngine = null;
      this.powerCards = [];
      this.ble = new BleClient({
        onMessage: (line) => this.onMessage(line),
        onDisconnected: (info) => this.onDisconnected(info)
      });
      this.commands = new CommandManager(this.ble, {
        onSent: () => { this.stats.cmdSent += 1; },
        onFailed: () => { this.stats.cmdFailed += 1; }
      });
    }

    init() {
      $('emptyDeviceName').textContent = CONFIG.deviceName;
      $('setServiceUuid').textContent = CONFIG.serviceUuid;
      $('setTelemetryUuid').textContent = CONFIG.telemetryUuid;
      $('setCommandUuid').textContent = CONFIG.commandUuid;
      $('setVersion').textContent = APP_VERSION;

      this.buildCards();
      this.buildPower();
      this.applyPrefsToInputs();
      this.applyPrefsToCards();
      this.bindEvents();

      if (!BleClient.isSupported()) {
        $('unsupportedBanner').hidden = false;
        $('btnConnect').disabled = true;
      }

      this.setConnState('disconnected', 'Disconnected');
      refreshIcons();
      setInterval(() => this.tick(), 1000);
      this.tick();
    }

    /* ----- cards ----- */

    cardHtml(n) {
      const scen = SCENARIOS.map((s) => "<option value='" + s.code + "'>" + s.label + '</option>').join('');
      const extra = (f, label, unit) =>
        "<div class='extra-item'><div class='label'>" + label + "</div><div><span class='value' data-f='" + f + "'>--</span><span class='unit'>" + unit + '</span></div></div>';
      return `<article class='engine-card' data-engine='${n}' data-state='UNKNOWN' data-stale='true' data-compact='false'>
        <div class='card-head'>
          <div class='engine-title'><h3>Engine ${n}</h3><div class='engine-sa' data-f='sa'>SA --</div></div>
          <span class='state-badge' data-f='badge'>NO DATA</span>
        </div>
        <div class='metrics'>
          <div class='metric'><div class='label'>Engine Speed</div><div><span class='value' data-f='rpm'>--</span><span class='unit'>rpm</span></div></div>
          <div class='metric'><div class='label'>Engine Load</div><div><span class='value' data-f='load'>--</span><span class='unit'>%</span></div><div class='bar'><span data-f='loadBar'></span></div></div>
        </div>
        <div class='extra-grid' data-f='extraGrid'>
          ${extra('boost', 'Boost', 'kPa')}${extra('oilP', 'Oil Press.', 'kPa')}${extra('fuelP', 'Fuel Press.', 'kPa')}
          ${extra('coolant', 'Coolant', 'Â°C')}${extra('oilT', 'Oil Temp.', 'Â°C')}${extra('batt', 'Battery', 'V')}
          ${extra('fuelRate', 'Fuel Rate', 'L/h')}${extra('fuelUsed', 'Fuel Used', 'L')}${extra('hours', 'Hours', 'h')}
        </div>
        <div class='controls'>
          <div class='btn-row'>
            <button class='btn btn-success' data-act='start'><i data-lucide='play'></i><span>Start</span></button>
            <button class='btn btn-danger' data-act='stop'><i data-lucide='square'></i><span>Stop</span></button>
          </div>
          <div class='load-row'>
            <span class='field-label'>Load setpoint (%)</span>
            <input type='range' min='0' max='100' step='1' value='0' data-act='loadRange' aria-label='Engine ${n} load'>
            <input type='number' min='0' max='100' step='1' value='0' data-act='loadNum' aria-label='Engine ${n} load value'>
          </div>
          <div class='select-row'>
            <span class='field-label'>Scenario</span>
            <select data-act='scenario' aria-label='Engine ${n} scenario'><option value='' disabled selected>Select scenario...</option>${scen}</select>
          </div>
          <button class='btn' data-act='params'><i data-lucide='sliders-horizontal'></i><span>Manual Parameters</span><span class='override-count' data-f='count' hidden>0</span></button>
        </div>
        <div class='card-foot'><span class='comm-status' data-state='stale' data-f='comm'>No data</span></div>
      </article>`;
    }

    buildCards() {
      const grid = $('engineGrid');
      let html = '';
      for (let n = 1; n <= CONFIG.engineCount; n += 1) html += this.cardHtml(n);
      grid.innerHTML = html;
      grid.querySelectorAll('.engine-card').forEach((root, i) => {
        const q = (f) => root.querySelector("[data-f='" + f + "']");
        const fields = {};
        ['rpm', 'load', 'boost', 'oilP', 'fuelP', 'coolant', 'oilT', 'batt', 'fuelRate', 'fuelUsed', 'hours'].forEach((f) => { fields[f] = q(f); });
        this.cards[i] = {
          root, fields,
          sa: q('sa'), badge: q('badge'), loadBar: q('loadBar'), comm: q('comm'), count: q('count'), extraGrid: q('extraGrid'),
          start: root.querySelector("[data-act='start']"),
          stop: root.querySelector("[data-act='stop']"),
          range: root.querySelector("[data-act='loadRange']"),
          num: root.querySelector("[data-act='loadNum']"),
          scen: root.querySelector("[data-act='scenario']"),
          params: root.querySelector("[data-act='params']"),
          loadCommanded: false,
          scenario: ''
        };
      });
    }

    stateName(v) {
      if (v === null || v === undefined) return null;
      return Object.prototype.hasOwnProperty.call(CONFIG.stateNames, v) ? CONFIG.stateNames[v] : 'STATE ' + v;
    }

    isKnownState(name) { return Object.values(CONFIG.stateNames).includes(name); }

    updateEngine(n) {
      const e = this.store.get(n);
      const c = this.cards[n - 1];
      const name = this.stateName(e.state);

      c.sa.textContent = e.sa === null ? 'SA --' : 'SA ' + e.sa + ' (0x' + e.sa.toString(16).toUpperCase().padStart(2, '0') + ')';
      c.root.dataset.state = this.isKnownState(name) ? name : 'UNKNOWN';
      c.badge.textContent = name || 'NO DATA';

      c.fields.rpm.textContent = show(e.rpm, 0);
      c.fields.load.textContent = show(e.load, 0);
      c.loadBar.style.width = e.load === null ? '0%' : clamp(e.load, 0, 100) + '%';
      c.fields.boost.textContent = show(e.boost, 0);
      c.fields.oilP.textContent = show(e.oilP, 0);
      c.fields.fuelP.textContent = show(e.fuelP, 0);
      c.fields.coolant.textContent = show(e.coolant, 0);
      c.fields.oilT.textContent = show(e.oilT, 0);
      c.fields.batt.textContent = show(e.batt, 1);
      c.fields.fuelRate.textContent = show(e.fuelRate, 1);
      c.fields.fuelUsed.textContent = show(e.fuelUsed, 1);
      c.fields.hours.textContent = show(e.hours, 1);

      if (!c.loadCommanded && e.load !== null && document.activeElement !== c.num && document.activeElement !== c.range) {
        c.range.value = clamp(e.load, 0, 100);
        c.num.value = clamp(e.load, 0, 100);
      }
      this.updateControls(n);
    }

    updateControls(n) {
      const c = this.cards[n - 1];
      const e = this.store.get(n);
      const on = this.state === 'connected';
      const name = this.stateName(e.state);
      const unknown = name === null || !this.isKnownState(name);
      c.start.disabled = !on || !(unknown || name === 'OFF');
      c.stop.disabled = !on || !(unknown || name === 'CRANKING' || name === 'RUNNING');
      c.range.disabled = !on;
      c.num.disabled = !on;
      c.scen.disabled = !on;
      c.params.disabled = !on;
    }

    updateAllControls() {
      for (let n = 1; n <= CONFIG.engineCount; n += 1) this.updateControls(n);
      this.updatePowerControls();
    }

    updateOverrideBadge(n) {
      const c = this.cards[n - 1];
      const count = this.store.get(n).overrides.size;
      c.count.textContent = String(count);
      c.count.hidden = count === 0;
    }

    /* ----- periodic status ----- */

    staleMs() { return Math.max(CONFIG.minStaleMs, Number(this.prefs.staleMs) || CONFIG.minStaleMs); }

    tick() {
      const now = Date.now();
      const connected = this.state === 'connected';
      let live = 0;
      this.store.engines.forEach((e, i) => {
        const c = this.cards[i];
        const age = now - e.lastSeen;
        const isLive = connected && e.lastSeen > 0 && age <= this.staleMs();
        if (isLive) live += 1;
        c.root.dataset.stale = isLive ? 'false' : 'true';
        c.comm.dataset.state = isLive ? 'live' : 'stale';
        if (!connected) c.comm.textContent = 'Offline';
        else if (e.lastSeen === 0) c.comm.textContent = 'No data yet';
        else if (isLive) c.comm.textContent = 'Live';
        else c.comm.textContent = 'Stale (' + Math.round(age / 1000) + ' s)';
      });

      const chip = $('telemetryChip');
      if (!connected) {
        $('telemetryStatus').textContent = 'Not connected';
        chip.dataset.state = '';
      } else if (live > 0) {
        $('telemetryStatus').textContent = 'Live: ' + live + '/' + CONFIG.engineCount + ' engines reporting';
        chip.dataset.state = 'live';
      } else {
        $('telemetryStatus').textContent = 'Waiting for telemetry';
        chip.dataset.state = 'stale';
      }
      if ($('settingsDialog').open) this.refreshSettings();
    }

    refreshSettings() {
      const dev = this.ble.device;
      $('setConnStatus').textContent = this.state;
      $('setDeviceName').textContent = dev && dev.name ? dev.name : '-';
      $('setPacketCount').textContent = String(this.stats.packets);
      $('setInvalidCount').textContent = String(this.stats.invalid);
      $('setLastPacket').textContent = this.stats.lastPacket ? new Date(this.stats.lastPacket).toLocaleTimeString() : '-';
      $('setCmdCount').textContent = String(this.stats.cmdSent);
      $('setCmdFailCount').textContent = String(this.stats.cmdFailed);
    }

    /* ----- connection ----- */

    setConnState(state, label) {
      this.state = state;
      const pill = $('connPill');
      pill.dataset.state = state;
      $('connLabel').textContent = label;
      const idle = state === 'disconnected' || state === 'error';
      $('btnConnect').hidden = !idle;
      $('btnConnect').disabled = !BleClient.isSupported();
      $('btnReconnect').hidden = !(idle && this.ble.device);
      $('btnDisconnect').hidden = state !== 'connected';
      $('emptyState').hidden = this.dashboardVisible;
      $('dashboard').hidden = !this.dashboardVisible;
      this.updateAllControls();
      this.refreshSettings();
    }

    async connect(reuse) {
      if (this.busy || this.state === 'connected') return;
      if (!BleClient.isSupported()) return;
      this.busy = true;
      $('btnConnect').disabled = true;
      $('btnReconnect').disabled = true;
      this.hideError();
      try {
        let device = reuse && this.ble.device ? this.ble.device : null;
        if (!device) device = await this.ble.requestDevice();
        this.setConnState('connecting', 'Connecting...');
        await this.ble.open(device);
        this.onConnected();
      } catch (err) {
        if (err && err.name === 'NotFoundError') {
          this.setConnState('disconnected', 'Disconnected');
          this.toast('No device selected', 'info');
        } else {
          this.setConnState('error', 'Connection failed');
          this.showError(friendlyError(err));
        }
      } finally {
        this.busy = false;
        $('btnReconnect').disabled = false;
        if (this.state !== 'connecting' && this.state !== 'connected') $('btnConnect').disabled = !BleClient.isSupported();
      }
    }

    disconnect() { this.ble.disconnect(); }

    onConnected() {
      this.store.clearLive();
      this.stats = { packets: 0, invalid: 0, lastPacket: 0, cmdSent: 0, cmdFailed: 0 };
      this.dashboardVisible = true;
      this.hideError();
      const name = (this.ble.device && this.ble.device.name) || CONFIG.deviceName;
      this.setConnState('connected', 'Connected: ' + name);
      this.toast('Connected to ' + name, 'success');
      this.resetPowerStatus();
      this.queryPowerStatus();
      this.tick();
    }

    onDisconnected(info) {
      this.commands.rejectAll(new Error('Disconnected'));
      this.resetPowerStatus();
      Object.keys(this.loadTimers).forEach((k) => clearTimeout(this.loadTimers[k]));
      this.loadTimers = {};
      if (info.unexpected) {
        this.setConnState('disconnected', 'Connection lost');
        this.showError('The BLE connection to the ESP32 was lost. Press Reconnect to try again.');
        this.toast('Connection lost', 'error');
      } else {
        this.dashboardVisible = false;
        this.setConnState('disconnected', 'Disconnected');
        this.toast('Disconnected', 'info');
      }
      if ($('overrideDialog').open) $('overrideDialog').close();
      this.tick();
    }

    /* ----- incoming messages ----- */

    onMessage(line) {
      const m = Protocol.parse(line);
      if (m.kind === 'telemetry') {
        this.stats.packets += 1;
        this.stats.lastPacket = Date.now();
        this.store.apply(m);
        this.updateEngine(m.engine);
      } else if (m.kind === 'ps') {
        this.setPowerApplied(m.meter, m.code);
        this.commands.handlePs(m);
      } else if (m.kind === 'ack') {
        this.commands.handleAck(m);
      } else if (m.kind === 'err') {
        this.commands.handleErr(m.code, m.power);
      } else {
        this.stats.invalid += 1;
        console.warn('Ignored invalid message:', line);
      }
    }

    /* ----- commands ----- */

    async run(cmd, opts) {
      const o = opts || {};
      if (this.state !== 'connected') {
        this.toast('Not connected to the ESP32', 'error');
        return false;
      }
      if (o.button) o.button.classList.add('is-busy');
      try {
        await this.commands.send(cmd);
        if (o.ok) this.toast(o.ok, 'success');
        return true;
      } catch (err) {
        this.toast((String(cmd.engine).charAt(0) === 'P' ? 'Power meter ' + String(cmd.engine).slice(1) : 'Engine ' + cmd.engine) + ': ' + err.message, 'error');
        return false;
      } finally {
        if (o.button) o.button.classList.remove('is-busy');
      }
    }

    async sendLoad(n, raw) {
      const c = this.cards[n - 1];
      const r = validateNumber(raw, 0, 100);
      if (r.error) {
        c.num.classList.add('invalid');
        this.toast('Engine ' + n + ' load: ' + r.error, 'error');
        return false;
      }
      c.num.classList.remove('invalid');
      const ok = await this.run(Protocol.load(n, r.value), { ok: 'Engine ' + n + ': load set to ' + r.value + '%' });
      if (ok) c.loadCommanded = true;
      return ok;
    }

    async sendScenario(n, select) {
      const c = this.cards[n - 1];
      const code = select.value;
      const ok = await this.run(Protocol.scenario(n, code), {
        ok: 'Engine ' + n + ': scenario set to ' + (SCENARIOS.find((s) => s.code === code) || {}).label
      });
      if (ok) c.scenario = code;
      else select.value = c.scenario;
    }

    /* ----- power meter section (additive; Engine code is untouched) ----- */

    powerLabel(code) {
      const s = POWER_SCENARIOS.find((x) => x.code === code);
      return s ? s.label : code;
    }

    buildPower() {
      const grid = $('powerGrid');
      if (!grid) return;
      const opts = POWER_SCENARIOS.map((s) => "<option value='" + s.code + "'>" + s.label + '</option>').join('');
      let html = '';
      for (let n = 1; n <= POWER_METER_COUNT; n += 1) {
        html += `<article class='engine-card power-card' data-meter='${n}' data-mode='unknown'>
          <div class='card-head'>
            <div class='engine-title'><h3>Power Meter ${n}</h3><div class='engine-sa'>Meter ${n}</div></div>
            <span class='state-badge' data-f='pbadge'>UNKNOWN</span>
          </div>
          <div class='select-row'>
            <span class='field-label'>Fault scenario</span>
            <select data-pwr='sel' aria-label='Power meter ${n} scenario'>${opts}</select>
          </div>
          <div class='btn-row'>
            <button class='btn btn-primary' data-pwr='apply'><span>Apply Scenario</span></button>
            <button class='btn' data-pwr='normal'><span>Return to NORMAL</span></button>
          </div>
          <div class='card-foot'><span class='comm-status' data-f='pnote'>Applied scenario unknown</span></div>
        </article>`;
      }
      grid.innerHTML = html;
      this.powerCards = Array.from(grid.querySelectorAll('.power-card')).map((root) => ({
        root,
        sel: root.querySelector("[data-pwr='sel']"),
        apply: root.querySelector("[data-pwr='apply']"),
        normal: root.querySelector("[data-pwr='normal']"),
        badge: root.querySelector("[data-f='pbadge']"),
        note: root.querySelector("[data-f='pnote']"),
        applied: null
      }));
      grid.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-pwr]');
        if (!b || b.disabled) return;
        const n = Number(b.closest('.power-card').dataset.meter);
        const c = this.powerCards[n - 1];
        if (b.dataset.pwr === 'apply') {
          this.sendPowerScenario(n, c.sel.value, b);
        } else if (b.dataset.pwr === 'normal') {
          c.sel.value = 'N';
          this.sendPowerScenario(n, 'N', b);
        }
      });
      grid.addEventListener('change', (e) => {
        const card = e.target.closest('.power-card');
        if (card && e.target.dataset.pwr === 'sel') this.refreshPowerCard(Number(card.dataset.meter));
      });
      this.resetPowerStatus();
    }

    refreshPowerCard(n) {
      const c = this.powerCards[n - 1];
      if (!c) return;
      if (c.applied === null) {
        c.root.dataset.mode = 'unknown';
        c.badge.textContent = 'UNKNOWN';
        c.note.textContent = 'Applied scenario unknown';
        return;
      }
      const normal = c.applied === 'N';
      c.root.dataset.mode = normal ? 'normal' : 'testing';
      c.badge.textContent = normal ? 'NORMAL' : 'TESTING';
      let text = 'Applied: ' + this.powerLabel(c.applied);
      if (c.sel.value !== c.applied) text += ' | selected: ' + this.powerLabel(c.sel.value) + ' (not applied)';
      c.note.textContent = text;
    }

    setPowerApplied(n, code) {
      const c = this.powerCards[n - 1];
      if (!c) return;
      c.applied = code;
      c.sel.value = code;
      this.refreshPowerCard(n);
    }

    resetPowerStatus() {
      this.powerCards.forEach((c, i) => { c.applied = null; this.refreshPowerCard(i + 1); });
    }

    updatePowerControls() {
      const on = this.state === 'connected';
      this.powerCards.forEach((c) => { c.sel.disabled = !on; c.apply.disabled = !on; c.normal.disabled = !on; });
    }

    async sendPowerScenario(n, code, button) {
      if (!POWER_SCENARIOS.some((s) => s.code === code)) {
        this.toast('Power meter ' + n + ': invalid scenario', 'error');
        return false;
      }
      const ok = await this.run(Protocol.powerScenario(n, code), {
        button,
        ok: 'Power meter ' + n + ': ' + this.powerLabel(code) + ' acknowledged'
      });
      if (ok) this.setPowerApplied(n, code);
      return ok;
    }

    // Reads each meter's current scenario (P,n,Q). Stops quietly at the first failure,
    // for example when the connected firmware has no Power module yet.
    async queryPowerStatus() {
      const note = $('powerNote');
      for (let n = 1; n <= POWER_METER_COUNT; n += 1) {
        if (this.state !== 'connected') return;
        try {
          // eslint-disable-next-line no-await-in-loop
          await this.commands.send(Protocol.powerQuery(n));
        } catch (err) {
          if (note) note.textContent = 'Power commands not answered by the ESP32 (needs the PowerBLE firmware patch)';
          return;
        }
      }
      if (note) note.textContent = 'Simulated faults only. Reported by the ESP32';
    }

    /* ----- manual parameter dialog ----- */

    paramDef(code) { return PARAMS.find((p) => p.code === code); }

    openOverrides(n) {
      this.overrideEngine = n;
      $('overrideTitle').textContent = 'Engine ' + n + ' - Manual Parameters';
      this.renderParamRows(n);
      $('overrideDialog').showModal();
    }

    renderParamRows(n) {
      const e = this.store.get(n);
      const list = $('paramList');
      list.innerHTML = '';
      PARAMS.forEach((def) => {
        const active = !def.isLoad && e.overrides.has(def.code);
        const cur = active ? e.overrides.get(def.code) : (e[def.field] === null ? def.min : e[def.field]);
        const row = document.createElement('div');
        row.className = 'param-row';
        row.dataset.code = def.code;
        row.dataset.active = String(active);
        const cmdText = def.isLoad ? 'L' : 'M,' + def.code;
        row.innerHTML =
          "<div class='param-head'><div><div class='param-name'>" + def.label + ' (' + def.unit + ")</div><div class='param-meta'>" + cmdText + ' | ' + def.min + ' to ' + def.max + ' ' + def.unit + "</div></div><span class='param-tag'" + (active ? '' : ' hidden') + '>OVERRIDE</span></div>' +
          "<div class='param-inputs'><input type='range' min='" + def.min + "' max='" + def.max + "' step='" + def.step + "'><input type='number' min='" + def.min + "' max='" + def.max + "' step='" + def.step + "'></div>" +
          "<div class='param-error'></div>" +
          "<div class='param-actions'>" +
          (def.isLoad ? '' : "<button class='btn btn-ghost btn-small' data-pact='reset'" + (active ? '' : ' disabled') + '>Reset override</button>') +
          "<button class='btn btn-primary btn-small' data-pact='apply'>Apply</button></div>";
        list.appendChild(row);
        const v = clamp(cur, def.min, def.max);
        row.querySelector('input[type=range]').value = v;
        row.querySelector('input[type=number]').value = v;
      });
      refreshIcons();
    }

    validateRow(row) {
      const def = this.paramDef(row.dataset.code);
      const num = row.querySelector('input[type=number]');
      const err = row.querySelector('.param-error');
      const r = validateNumber(num.value, def.min, def.max);
      num.classList.toggle('invalid', Boolean(r.error));
      err.textContent = r.error || '';
      return r.error ? null : r.value;
    }

    setRowActive(row, active) {
      row.dataset.active = String(active);
      row.querySelector('.param-tag').hidden = !active;
      const reset = row.querySelector("[data-pact='reset']");
      if (reset) reset.disabled = !active;
    }

    async applyRow(row, button) {
      const n = this.overrideEngine;
      const def = this.paramDef(row.dataset.code);
      const value = this.validateRow(row);
      if (value === null) return false;
      const cmd = def.isLoad ? Protocol.load(n, value) : Protocol.override(n, def.code, value);
      const ok = await this.run(cmd, { button, ok: 'Engine ' + n + ': ' + def.label + ' set to ' + value + ' ' + def.unit });
      if (!ok) return false;
      row.dataset.dirty = '0';
      if (def.isLoad) {
        const c = this.cards[n - 1];
        c.loadCommanded = true;
        c.range.value = value;
        c.num.value = value;
      } else {
        this.store.get(n).overrides.set(def.code, value);
        this.setRowActive(row, true);
        this.updateOverrideBadge(n);
      }
      return true;
    }

    async resetRow(row, button) {
      const n = this.overrideEngine;
      const def = this.paramDef(row.dataset.code);
      const ok = await this.run(Protocol.clear(n, def.code), { button, ok: 'Engine ' + n + ': ' + def.label + ' override cleared' });
      if (!ok) return;
      this.store.get(n).overrides.delete(def.code);
      this.setRowActive(row, false);
      this.updateOverrideBadge(n);
    }

    async applyChanged() {
      const rows = Array.from($('paramList').querySelectorAll(".param-row[data-dirty='1']"));
      if (rows.length === 0) { this.toast('No changes to apply', 'info'); return; }
      const button = $('btnOverrideApplyAll');
      for (const row of rows) {
        // eslint-disable-next-line no-await-in-loop
        const ok = await this.applyRow(row, button);
        if (!ok) return;
      }
    }

    async resetAll() {
      const n = this.overrideEngine;
      if (this.prefs.confirmReset) {
        const yes = await this.confirm('Reset all overrides', 'Clear every manual override on Engine ' + n + '? The simulation returns to its scenario values.', 'Reset all');
        if (!yes) return;
      }
      const ok = await this.run(Protocol.clearAll(n), { button: $('btnResetAll'), ok: 'Engine ' + n + ': all overrides cleared' });
      if (!ok) return;
      this.store.get(n).overrides.clear();
      this.updateOverrideBadge(n);
      this.renderParamRows(n);
    }

    /* ----- dialogs, toasts, banners ----- */

    confirm(title, message, yesLabel) {
      return new Promise((resolve) => {
        const dlg = $('confirmDialog');
        $('confirmTitle').textContent = title;
        $('confirmMessage').textContent = message;
        $('confirmYes').textContent = yesLabel || 'Confirm';
        const done = (v) => { dlg.close(); resolve(v); };
        $('confirmYes').onclick = () => done(true);
        $('confirmNo').onclick = () => done(false);
        dlg.oncancel = () => resolve(false);
        dlg.showModal();
      });
    }

    toast(message, type, duration) {
      const el = document.createElement('div');
      el.className = 'toast';
      el.dataset.type = type || 'info';
      el.textContent = message;
      const stack = $('toastStack');
      stack.appendChild(el);
      while (stack.children.length > 4) stack.removeChild(stack.firstChild);
      setTimeout(() => {
        el.classList.add('leaving');
        setTimeout(() => el.remove(), 220);
      }, duration || 3500);
    }

    showError(text) {
      $('errorBannerText').textContent = text;
      $('errorBanner').hidden = false;
    }

    hideError() { $('errorBanner').hidden = true; }

    /* ----- preferences ----- */

    applyPrefsToInputs() {
      $('prefCompact').checked = this.prefs.compact;
      $('prefExtra').checked = this.prefs.extra;
      $('prefConfirmReset').checked = this.prefs.confirmReset;
      $('prefLoadOnRelease').checked = this.prefs.loadOnRelease;
      const sel = $('prefStale');
      const want = String(this.staleMs());
      if (!Array.from(sel.options).some((o) => o.value === want)) {
        const opt = document.createElement('option');
        opt.value = want;
        opt.textContent = (Number(want) / 1000) + ' s';
        sel.appendChild(opt);
      }
      sel.value = want;
    }

    applyPrefsToCards() {
      this.cards.forEach((c) => {
        c.root.dataset.compact = String(this.prefs.compact);
        c.extraGrid.hidden = !this.prefs.extra;
      });
    }

    /* ----- event wiring ----- */

    bindEvents() {
      $('btnConnect').addEventListener('click', () => this.connect(false));
      $('btnReconnect').addEventListener('click', () => this.connect(true));
      $('btnDisconnect').addEventListener('click', () => this.disconnect());
      $('btnDismissError').addEventListener('click', () => this.hideError());
      $('btnSettings').addEventListener('click', () => {
        this.refreshSettings();
        $('settingsDialog').showModal();
      });

      document.addEventListener('click', (e) => {
        const closer = e.target.closest('[data-close]');
        if (closer) $(closer.dataset.close).close();
      });

      const grid = $('engineGrid');

      grid.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-act]');
        if (!b || b.disabled) return;
        const n = Number(b.closest('.engine-card').dataset.engine);
        switch (b.dataset.act) {
          case 'start': this.run(Protocol.start(n), { button: b, ok: 'Engine ' + n + ': start acknowledged' }); break;
          case 'stop': this.run(Protocol.stop(n), { button: b, ok: 'Engine ' + n + ': stop acknowledged' }); break;
          case 'params': this.openOverrides(n); break;
          default: break;
        }
      });

      grid.addEventListener('input', (e) => {
        const t = e.target;
        if (!t.dataset || !t.dataset.act) return;
        const n = Number(t.closest('.engine-card').dataset.engine);
        const c = this.cards[n - 1];
        if (t.dataset.act === 'loadRange') {
          c.num.value = t.value;
          c.num.classList.remove('invalid');
          c.loadCommanded = true;
          if (!this.prefs.loadOnRelease) {
            clearTimeout(this.loadTimers[n]);
            this.loadTimers[n] = setTimeout(() => this.sendLoad(n, c.range.value), 200);
          }
        } else if (t.dataset.act === 'loadNum') {
          const r = validateNumber(t.value, 0, 100);
          t.classList.toggle('invalid', Boolean(r.error));
          if (!r.error) c.range.value = r.value;
        }
      });

      grid.addEventListener('change', (e) => {
        const t = e.target;
        if (!t.dataset || !t.dataset.act) return;
        const n = Number(t.closest('.engine-card').dataset.engine);
        const c = this.cards[n - 1];
        if (t.dataset.act === 'loadRange' && this.prefs.loadOnRelease) this.sendLoad(n, t.value);
        else if (t.dataset.act === 'loadNum') this.sendLoad(n, t.value).then((ok) => { if (ok) c.range.value = t.value; });
        else if (t.dataset.act === 'scenario') this.sendScenario(n, t);
      });

      const list = $('paramList');
      list.addEventListener('input', (e) => {
        const row = e.target.closest('.param-row');
        if (!row) return;
        const range = row.querySelector('input[type=range]');
        const num = row.querySelector('input[type=number]');
        if (e.target === range) num.value = range.value;
        else if (e.target === num && Number.isFinite(Number(num.value)) && num.value !== '') range.value = num.value;
        row.dataset.dirty = '1';
        this.validateRow(row);
      });
      list.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-pact]');
        if (!b || b.disabled) return;
        const row = b.closest('.param-row');
        if (b.dataset.pact === 'apply') this.applyRow(row, b);
        else if (b.dataset.pact === 'reset') this.resetRow(row, b);
      });

      $('btnOverrideApplyAll').addEventListener('click', () => this.applyChanged());
      $('btnOverrideCancel').addEventListener('click', () => $('overrideDialog').close());
      $('btnResetAll').addEventListener('click', () => this.resetAll());

      const savePrefs = () => Prefs.save(this.prefs);
      $('prefCompact').addEventListener('change', (e) => { this.prefs.compact = e.target.checked; this.applyPrefsToCards(); savePrefs(); });
      $('prefExtra').addEventListener('change', (e) => { this.prefs.extra = e.target.checked; this.applyPrefsToCards(); savePrefs(); });
      $('prefConfirmReset').addEventListener('change', (e) => { this.prefs.confirmReset = e.target.checked; savePrefs(); });
      $('prefLoadOnRelease').addEventListener('change', (e) => { this.prefs.loadOnRelease = e.target.checked; savePrefs(); });
      $('prefStale').addEventListener('change', (e) => { this.prefs.staleMs = Number(e.target.value); savePrefs(); this.tick(); });
    }
  }

  document.addEventListener('DOMContentLoaded', () => new App().init());
})();
