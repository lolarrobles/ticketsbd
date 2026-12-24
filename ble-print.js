/* ble-print.js — Impresión ESC/POS por Bluetooth Low Energy (Web Bluetooth)
 *
 * Expone lo que usa index.html:
 *   connectBluetoothPrinter()   -> abre el selector y conecta la impresora
 *   isBlePrinterReady()         -> true si hay una impresora Bluetooth elegida
 *   sendEscPosViaBle(bytes)     -> envía bytes ESC/POS (reconecta sola si se cayó)
 *
 * Ajuste opcional de velocidad (si salen caracteres raros, usar "lenta"):
 *   setBleSpeed('muyrapida' | 'rapida' | 'normal' | 'lenta')  (también está en Ajustes)
 */
(function () {
  'use strict';

  // Servicios BLE más comunes en impresoras térmicas genéricas
  var KNOWN_SERVICES = [
    '0000ff00-0000-1000-8000-00805f9b34fb',
    '0000ffe0-0000-1000-8000-00805f9b34fb',
    '0000fff0-0000-1000-8000-00805f9b34fb',
    '000018f0-0000-1000-8000-00805f9b34fb',
    '0000af30-0000-1000-8000-00805f9b34fb',
    '0000ae30-0000-1000-8000-00805f9b34fb',
    'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
    '49535343-fe7d-4ae5-8fa9-9fafd205e455',
    '6e400001-b5a3-f393-e0a9-e50e24dcca9e'
  ];

  // chunk = bytes por escritura · delay = pausa entre escrituras (ms)
  var SPEEDS = {
    muyrapida: { chunk: 180, delay: 8 },
    rapida: { chunk: 180, delay: 15 },
    normal: { chunk: 100, delay: 25 },
    lenta: { chunk: 20, delay: 30 }
  };

  var device = null;
  var characteristic = null;
  var forcedChunk = null; // se baja a 20 si la impresora rechaza bloques grandes

  function $(id) { return document.getElementById(id); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function toast(msg, type) {
    if (typeof showToast === 'function') showToast(msg, type || 'success');
    else console.log('[BLE]', msg);
  }

  function setStatus(connected, label) {
    var dot = $('printerDot');
    var lab = $('printerLabel');
    if (dot) dot.classList.toggle('connected', !!connected);
    if (lab) lab.textContent = label;
  }

  function readStore(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }

  function getSpeed() {
    return SPEEDS[readStore('bleSpeed') || 'normal'] || SPEEDS.normal;
  }

  function normalizeUuid(u) {
    u = (u || '').trim().toLowerCase();
    if (/^[0-9a-f]{4}$/.test(u)) return '0000' + u + '-0000-1000-8000-00805f9b34fb';
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(u)) return u;
    return null;
  }

  function onDisconnected() {
    characteristic = null;
    if (device) setStatus(false, 'Bluetooth desconectada');
  }

  function release() {
    try {
      if (device) {
        device.removeEventListener('gattserverdisconnected', onDisconnected);
        if (device.gatt && device.gatt.connected) device.gatt.disconnect();
      }
    } catch (e) { /* nada */ }
    device = null;
    characteristic = null;
    forcedChunk = null;
  }

  // Conecta el GATT y busca la característica donde se escribe
  async function openGatt() {
    var server = await device.gatt.connect();
    var services;
    try {
      services = await server.getPrimaryServices();
    } catch (err) {
      if (err && err.name === 'NotFoundError') {
        throw new Error('Esta impresora no usa un servicio Bluetooth conocido. Si es Bluetooth clásico, no funciona desde el navegador: usá USB.');
      }
      throw err;
    }

    var found = null;
    for (var i = 0; i < services.length; i++) {
      var chars = await services[i].getCharacteristics();
      for (var j = 0; j < chars.length; j++) {
        var p = chars[j].properties;
        if (!(p.writeWithoutResponse || p.write)) continue;
        if (!found || (p.writeWithoutResponse && !found.properties.writeWithoutResponse)) found = chars[j];
      }
    }
    if (!found) {
      throw new Error('No encontré el canal de impresión de esta impresora.');
    }
    characteristic = found;
  }

  async function connectBluetoothPrinter() {
    if (!navigator.bluetooth) {
      toast('Este navegador no soporta Bluetooth web. Usá Chrome o Edge (Android, Windows, Mac) o Bluefy en iPhone.', 'error');
      return;
    }

    var services = KNOWN_SERVICES.slice();
    var custom = normalizeUuid(readStore('bleServiceUuid'));
    if (custom && services.indexOf(custom) === -1) services.push(custom);

    var picked;
    try {
      picked = await navigator.bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: services
      });
    } catch (err) {
      if (err && err.name === 'NotFoundError') return; // canceló el selector
      throw err;
    }

    release();
    device = picked;
    device.addEventListener('gattserverdisconnected', onDisconnected);
    setStatus(false, 'Conectando...');

    try {
      await openGatt();
    } catch (err) {
      release();
      setStatus(false, 'Sin impresora');
      throw err;
    }

    setStatus(true, (device.name || 'Impresora') + ' (BT)');
    toast('Impresora Bluetooth conectada ✓', 'success');
  }

  async function writePart(part, noResponse) {
    var c = characteristic;
    if (noResponse) {
      if (c.writeValueWithoutResponse) return c.writeValueWithoutResponse(part);
      return c.writeValue(part);
    }
    if (c.writeValueWithResponse) return c.writeValueWithResponse(part);
    return c.writeValue(part);
  }

  async function sendEscPosViaBle(data) {
    if (!device) {
      throw new Error('Sin impresora Bluetooth. Tocá "Conectar Bluetooth".');
    }

    if (!device.gatt.connected || !characteristic) {
      setStatus(false, 'Reconectando...');
      try {
        await openGatt();
      } catch (err) {
        release();
        setStatus(false, 'Sin impresora');
        throw new Error('Se perdió la conexión Bluetooth. Volvé a tocar "Conectar Bluetooth".');
      }
      setStatus(true, (device.name || 'Impresora') + ' (BT)');
    }

    var speed = getSpeed();
    var chunk = forcedChunk || speed.chunk;
    var noResponse = !!characteristic.properties.writeWithoutResponse;

    await sleep(50);
    var i = 0;
    while (i < data.length) {
      var part = data.slice(i, i + chunk);
      try {
        await writePart(part, noResponse);
      } catch (err) {
        if (chunk > 20) { // la impresora no acepta bloques grandes: reintenta con 20 bytes
          chunk = 20;
          forcedChunk = 20;
          continue;
        }
        throw err;
      }
      i += part.length;
      await sleep(speed.delay);
    }
    await sleep(150);
  }

  window.connectBluetoothPrinter = connectBluetoothPrinter;
  window.isBlePrinterReady = function () { return !!device; };
  window.sendEscPosViaBle = sendEscPosViaBle;
  window.disconnectBluetoothPrinter = function () { release(); setStatus(false, 'Sin impresora'); };
  window.setBleSpeed = function (name) {
    if (!SPEEDS[name]) return false;
    try { localStorage.setItem('bleSpeed', name); } catch (e) { /* nada */ }
    forcedChunk = null;
    return true;
  };

  // Mostrar la velocidad guardada en el selector de Ajustes
  var sel = $('cfgBleSpeed');
  if (sel) sel.value = SPEEDS[readStore('bleSpeed')] ? readStore('bleSpeed') : 'normal';
})();
