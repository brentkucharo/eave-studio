/**
 * Generates a zero-dependency local Node.js HTTP-to-UDP bridge (`govee-lan-bridge.mjs`)
 * that runs on the user's computer on their home Wi-Fi network.
 *
 * Listens on both 127.0.0.1:4004 and [::1]:4004 (so both 127.0.0.1 and localhost
 * resolve immediately on Windows/macOS/Linux), includes a built-in diagnostic page
 * at http://127.0.0.1:4004/, and forwards Govee discovery (4001/4002), devStatus,
 * power, brightness, and Razer 0xB1/0xB0 frames (UDP 4003).
 */
export function generateLocalBridgeScript(): string {
  return `#!/usr/bin/env node
/**
 * Eave Studio — Local Govee LAN Bridge (HTTP -> UDP 4003)
 *
 * Runs strictly on local loopback (127.0.0.1:4004 & [::1]:4004) on your home computer
 * so the Eave Studio web app can scan your home Wi-Fi and stream real-time Razer LAN
 * frames directly to your Govee Permanent Outdoor Lights Elite.
 *
 * Requirements: Node.js 18+ (zero npm packages required)
 * Usage:        node govee-lan-bridge.mjs
 */

import dgram from 'node:dgram';
import http from 'node:http';
import os from 'node:os';

const BRIDGE_PORT = 4004;
const GOVEE_CMD_PORT = 4003;
const GOVEE_SCAN_PORT = 4001;
const GOVEE_LISTEN_PORT = 4002;
const GOVEE_MULTICAST = '239.255.255.250';

const udpSender = dgram.createSocket('udp4');
udpSender.on('error', (err) => {
  console.error('[UDP Sender Error]', err.message);
});

function isValidPrivateLanIp(ip) {
  if (typeof ip !== 'string') return false;
  const m = /^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$/.exec(ip.trim());
  if (!m) return false;
  const o = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (o.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false;
  if (o[3] === 0 || o[3] === 255) return false;
  if (o[0] === 10) return true;
  if (o[0] === 172 && o[1] >= 16 && o[1] <= 31) return true;
  if (o[0] === 192 && o[1] === 168) return true;
  return false;
}

function xorChecksum(bytes, length = bytes.length) {
  let xor = 0;
  for (let i = 0; i < length; i++) xor ^= bytes[i];
  return xor & 0xff;
}

function buildRazerEnable(enabled) {
  const pkt = Uint8Array.from([0xbb, 0x00, 0x01, 0xb1, enabled ? 0x01 : 0x00, 0x00]);
  pkt[5] = xorChecksum(pkt, 5);
  return pkt;
}

function buildRazerFrame(colors, gradient) {
  const count = Math.max(1, Math.min(255, colors.length));
  const dataLen = 2 + count * 3;
  const pkt = new Uint8Array(4 + dataLen + 1);
  pkt[0] = 0xbb;
  pkt[1] = (dataLen >> 8) & 0xff;
  pkt[2] = dataLen & 0xff;
  pkt[3] = 0xb0;
  pkt[4] = gradient ? 0x01 : 0x00;
  pkt[5] = count;
  let off = 6;
  for (let i = 0; i < count; i++) {
    const c = colors[i];
    const r = Array.isArray(c) ? c[0] : c?.r;
    const g = Array.isArray(c) ? c[1] : c?.g;
    const b = Array.isArray(c) ? c[2] : c?.b;
    pkt[off++] = Math.max(0, Math.min(255, Math.round(Number(r) || 0)));
    pkt[off++] = Math.max(0, Math.min(255, Math.round(Number(g) || 0)));
    pkt[off++] = Math.max(0, Math.min(255, Math.round(Number(b) || 0)));
  }
  pkt[off] = xorChecksum(pkt, off);
  return pkt;
}

function wrapRazer(bytes) {
  const pt = Buffer.from(bytes).toString('base64');
  return { pt, json: JSON.stringify({ msg: { cmd: 'razer', data: { pt } } }) };
}

function sendUdp(ip, json) {
  return new Promise((resolve, reject) => {
    const buf = Buffer.from(json, 'utf8');
    udpSender.send(buf, GOVEE_CMD_PORT, ip, (err) => {
      if (err) reject(err);
      else resolve(buf.length);
    });
  });
}

function getLocalIpv4Addresses() {
  const ifaces = os.networkInterfaces();
  const addrs = [];
  for (const entries of Object.values(ifaces)) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal) {
        addrs.push(entry.address);
      }
    }
  }
  return addrs;
}

function discoverGoveeDevices() {
  return new Promise((resolve) => {
    const discovered = new Map();
    const listener = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let settled = false;
    let timer = null;

    const done = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { listener.close(); } catch {}
      resolve(Array.from(discovered.values()));
    };

    timer = setTimeout(done, 2500);

    listener.on('message', (msg, rinfo) => {
      try {
        const parsed = JSON.parse(msg.toString('utf8'));
        const data = parsed?.msg?.data;
        if (data && typeof data.ip === 'string' && isValidPrivateLanIp(data.ip)) {
          discovered.set(data.ip, {
            ip: data.ip,
            device: String(data.device || ''),
            sku: String(data.sku || 'Govee Device'),
            bleVersionHard: data.bleVersionHard ? String(data.bleVersionHard) : undefined,
            wifiVersionSoft: data.wifiVersionSoft ? String(data.wifiVersionSoft) : undefined,
          });
          console.log(\`[Scan] Found \${data.sku || 'Govee'} at \${data.ip}\`);
        } else if (rinfo.address && isValidPrivateLanIp(rinfo.address)) {
          discovered.set(rinfo.address, {
            ip: rinfo.address,
            device: 'unknown',
            sku: 'Govee LAN Device',
          });
          console.log(\`[Scan] Reply from \${rinfo.address}\`);
        }
      } catch {}
    });

    listener.on('error', (err) => {
      console.error('[Scan Listener Error]', err.message);
      done();
    });

    listener.bind(GOVEE_LISTEN_PORT, '0.0.0.0', () => {
      const localIps = getLocalIpv4Addresses();
      for (const localIp of localIps) {
        try { listener.addMembership(GOVEE_MULTICAST, localIp); } catch {}
      }
      try { listener.addMembership(GOVEE_MULTICAST); } catch {}

      const scanBuf = Buffer.from(
        JSON.stringify({ msg: { cmd: 'scan', data: { account_topic: 'reserve' } } }),
        'utf8'
      );

      const fireScan = () => {
        udpSender.send(scanBuf, GOVEE_SCAN_PORT, GOVEE_MULTICAST, () => {});
        for (const localIp of localIps) {
          const s = dgram.createSocket('udp4');
          s.on('error', () => { try { s.close(); } catch {} });
          s.bind(0, localIp, () => {
            try { s.setMulticastInterface(localIp); } catch {}
            s.send(scanBuf, GOVEE_SCAN_PORT, GOVEE_MULTICAST, () => {
              try { s.close(); } catch {}
            });
          });
        }
      };

      fireScan();
      setTimeout(fireScan, 400);
      if (timer) clearTimeout(timer);
      timer = setTimeout(done, 2000);
    });
  });
}

function queryDevStatus(ip) {
  return new Promise((resolve) => {
    const listener = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    let settled = false;
    let timer = null;

    const done = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { listener.close(); } catch {}
      resolve(result);
    };

    timer = setTimeout(
      () =>
        done({
          reachable: false,
          error:
            'Timed out waiting for UDP reply on port 4002. Check Windows/macOS firewall (allow Node.js on Private networks), IP address, and LAN Control in Govee Home.',
        }),
      1800
    );

    listener.on('message', (msg, rinfo) => {
      if (rinfo.address !== ip) return;
      try {
        const parsed = JSON.parse(msg.toString('utf8'));
        if (parsed?.msg?.cmd === 'devStatus' && parsed?.msg?.data) {
          console.log(\`[Status] Reply from \${ip}: onOff=\${parsed.msg.data.onOff}, brightness=\${parsed.msg.data.brightness}\`);
          done({ reachable: true, ip, status: parsed.msg.data });
        }
      } catch {}
    });

    listener.on('error', (err) => {
      done({ reachable: false, error: err.message });
    });

    listener.bind(GOVEE_LISTEN_PORT, '0.0.0.0', () => {
      const statusMsg = JSON.stringify({ msg: { cmd: 'devStatus', data: {} } });
      sendUdp(ip, statusMsg).catch((err) => done({ reachable: false, error: err.message }));
    });
  });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > 65536) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

const DIAGNOSTIC_HTML = \`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Eave Studio Local LAN Bridge</title>
<style>
  body { font-family: system-ui, sans-serif; background: #0a0c10; color: #e6eaf2; max-width: 680px; margin: 40px auto; padding: 0 20px; line-height: 1.5; }
  .card { background: #11151e; border: 1px solid #202634; border-radius: 8px; padding: 20px; margin-bottom: 16px; }
  h1 { font-size: 18px; margin: 0 0 8px; }
  button { background: #f59e0b; color: #0a0c10; border: 0; border-radius: 6px; padding: 8px 14px; font-weight: 600; cursor: pointer; margin-right: 8px; }
  button.sec { background: #1b2130; color: #e6eaf2; border: 1px solid #2b3447; }
  input { background: #0a0c10; color: #fff; border: 1px solid #2b3447; border-radius: 6px; padding: 8px 10px; font-family: monospace; width: 170px; margin-right: 8px; }
  pre { background: #0a0c10; border: 1px solid #1e2430; border-radius: 6px; padding: 12px; overflow: auto; font-size: 12px; color: #cbd5e1; }
</style>
</head>
<body>
  <div class="card">
    <h1>Eave Studio Local Govee Bridge — Running</h1>
    <p style="font-size:13px;color:#94a3b8;margin:0">Use this local diagnostic page to verify your PC can reach your Govee lights directly, or open Eave Studio in a full browser tab (not an embedded iframe) to stream live.</p>
  </div>
  <div class="card">
    <div style="margin-bottom:12px">
      <button onclick="runScan()">Scan Local LAN</button>
    </div>
    <div>
      <input id="ip" value="192.168.0.50" placeholder="192.168.0.x" />
      <button class="sec" onclick="testIp()">Test IP (devStatus)</button>
      <button class="sec" onclick="sendPower(true)">Power On</button>
      <button class="sec" onclick="sendPower(false)">Power Off</button>
    </div>
    <pre id="out">Ready. Click "Scan Local LAN" or enter your Govee IP and click "Test IP".</pre>
  </div>
  <script>
    const out = document.getElementById('out');
    async function runScan() {
      out.textContent = 'Scanning 239.255.255.250:4001 (2 seconds)...';
      const r = await fetch('/discover', { method: 'POST' });
      out.textContent = JSON.stringify(await r.json(), null, 2);
    }
    async function testIp() {
      const ip = document.getElementById('ip').value.trim();
      out.textContent = 'Querying devStatus on ' + ip + ':4003...';
      const r = await fetch('/dev-status', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ ip }) });
      out.textContent = JSON.stringify(await r.json(), null, 2);
    }
    async function sendPower(on) {
      const ip = document.getElementById('ip').value.trim();
      const r = await fetch('/power', { method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({ ip, on }) });
      out.textContent = JSON.stringify(await r.json(), null, 2);
    }
  </script>
</body>
</html>\`;

let frameCounter = 0;
let loggedBrowserOrigin = '';

async function handleRequest(req, res) {
  const origin = req.headers.origin || '*';
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const sendJson = (code, data) => {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(data));
  };

  try {
    const url = new URL(req.url || '/', \`http://127.0.0.1:\${BRIDGE_PORT}\`);
    const p = url.pathname;

    if (req.method === 'GET' && p === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(DIAGNOSTIC_HTML);
      return;
    }

    if (req.method === 'GET' && p === '/health') {
      if (req.headers.origin && req.headers.origin !== loggedBrowserOrigin) {
        loggedBrowserOrigin = req.headers.origin;
        console.log(\`[Bridge] Browser connected from \${loggedBrowserOrigin}\`);
      }
      return sendJson(200, {
        ok: true,
        mode: 'local-bridge',
        udpPort: GOVEE_CMD_PORT,
        interfaces: getLocalIpv4Addresses(),
      });
    }

    if (req.method === 'POST' && p === '/discover') {
      console.log('[Scan] Broadcasting Govee LAN discovery on 239.255.255.250:4001...');
      const devices = await discoverGoveeDevices();
      if (devices.length === 0) console.log('[Scan] No Govee devices replied.');
      return sendJson(200, { devices, scannedAt: Date.now() });
    }

    const body = req.method === 'POST' ? await readJsonBody(req) : {};
    const ip = typeof body.ip === 'string' ? body.ip.trim() : '';

    if (req.method === 'POST' && p === '/dev-status') {
      if (!isValidPrivateLanIp(ip)) return sendJson(400, { error: 'Invalid private LAN IPv4 address.' });
      console.log(\`[Status] Querying devStatus at \${ip}:4003...\`);
      const result = await queryDevStatus(ip);
      return sendJson(200, result);
    }

    if (req.method === 'POST' && p === '/razer-mode') {
      if (!isValidPrivateLanIp(ip)) return sendJson(400, { error: 'Invalid private LAN IPv4 address.' });
      const enabled = Boolean(body.enabled);
      const pkt = buildRazerEnable(enabled);
      const { pt, json } = wrapRazer(pkt);
      const bytesSent = await sendUdp(ip, json);
      console.log(\`[Razer] \${enabled ? 'ENABLED' : 'DISABLED'} on \${ip}:4003 (\${pt})\`);
      return sendJson(200, { ok: true, ip, enabled, bytesSent, pt });
    }

    if (req.method === 'POST' && p === '/power') {
      if (!isValidPrivateLanIp(ip)) return sendJson(400, { error: 'Invalid private LAN IPv4 address.' });
      const on = Boolean(body.on);
      const bytesSent = await sendUdp(ip, JSON.stringify({ msg: { cmd: 'turn', data: { value: on ? 1 : 0 } } }));
      console.log(\`[Power] \${on ? 'ON' : 'OFF'} -> \${ip}:4003\`);
      return sendJson(200, { ok: true, ip, on, bytesSent });
    }

    if (req.method === 'POST' && p === '/brightness') {
      if (!isValidPrivateLanIp(ip)) return sendJson(400, { error: 'Invalid private LAN IPv4 address.' });
      const level = Math.max(1, Math.min(100, Math.round(Number(body.level) || 100)));
      const bytesSent = await sendUdp(ip, JSON.stringify({ msg: { cmd: 'brightness', data: { value: level } } }));
      return sendJson(200, { ok: true, ip, level, bytesSent });
    }

    if (req.method === 'POST' && p === '/frame') {
      if (!isValidPrivateLanIp(ip)) return sendJson(400, { error: 'Invalid private LAN IPv4 address.' });
      const colors = Array.isArray(body.colors) ? body.colors : [];
      if (colors.length === 0 || colors.length > 200) {
        return sendJson(400, { error: 'Colors must contain 1..200 RGB entries.' });
      }
      const pkt = buildRazerFrame(colors, Boolean(body.gradient));
      const { pt, json } = wrapRazer(pkt);
      const bytesSent = await sendUdp(ip, json);
      frameCounter++;
      if (frameCounter === 1 || frameCounter % 100 === 0) {
        console.log(\`[Stream] Sent \${frameCounter} frames -> \${ip}:4003 (\${colors.length} zones, \${bytesSent} B)\`);
      }
      return sendJson(200, { ok: true, bytesSent, ledCount: colors.length, pt });
    }

    return sendJson(404, { error: 'Not found' });
  } catch (err) {
    return sendJson(500, { error: err instanceof Error ? err.message : 'Bridge error' });
  }
}

const serverV4 = http.createServer(handleRequest);
serverV4.listen(BRIDGE_PORT, '127.0.0.1', () => {
  console.log('');
  console.log('==============================================================');
  console.log('  Eave Studio — Local Govee LAN Bridge is RUNNING');
  console.log(\`  Bridge URL:  http://127.0.0.1:\${BRIDGE_PORT}  (also http://localhost:\${BRIDGE_PORT})\`);
  console.log(\`  Local NICs:  \${getLocalIpv4Addresses().join(', ') || 'none detected'}\`);
  console.log('==============================================================');
  console.log('  IMPORTANT: Open Eave Studio in a FULL browser tab (not the');
  console.log('  embedded AI Studio preview pane) and allow Local Network');
  console.log('  Access if Chrome prompts.');
  console.log('  Quick local test page: http://127.0.0.1:4004/');
  console.log('  Press Ctrl+C to stop.');
  console.log('');
});

// Also listen on IPv6 loopback (::1) so http://localhost:4004 connects instantly on Windows
const serverV6 = http.createServer(handleRequest);
serverV6.on('error', () => {});
serverV6.listen(BRIDGE_PORT, '::1', () => {});
`;
}
