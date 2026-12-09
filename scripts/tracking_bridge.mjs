#!/usr/bin/env node
/**
 * Zero-dependency Local Motion Tracking Bridge (Node.js >= 20, ESM)
 *
 * Bridges local UDP motion trackers into any browser tab (including GitHub Pages):
 *   - UDP 39539  → VMC / OSC 1.0 (VSeeFace, VMagicMirror, Warudo, VirtualMotionCapture)
 *   - UDP 49983  → iFacialMocap v1/v2 (iPhone ARKit TrueDepth)
 *   - WS  8765   → Local RFC 6455 WebSocket server (`ws://127.0.0.1:8765`)
 *
 * Usage:
 *   npm run bridge
 *   npm run bridge -- --iphone 192.168.1.42
 *   npm run bridge -- --ws-port 8765 --vmc-port 39539 --ifacial-port 49983
 */

import dgram from 'node:dgram';
import http from 'node:http';
import crypto from 'node:crypto';
import os from 'node:os';

const IFACIAL_HANDSHAKE = 'iFacialMocap_sahuasouryya9218sauhuiayeta91555dy3719';
const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

// ---------------------------------------------------------------------------
// CLI Arguments
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const cfg = {
    wsHost: '127.0.0.1',
    wsPort: 8765,
    vmcPort: 39539,
    ifacialPort: 49983,
    iphoneIp: '',
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === '--help' || arg === '-h') cfg.help = true;
    else if (arg === '--ws-port') cfg.wsPort = Number(next()) || cfg.wsPort;
    else if (arg === '--ws-host') cfg.wsHost = next() || cfg.wsHost;
    else if (arg === '--vmc-port') cfg.vmcPort = Number(next()) || cfg.vmcPort;
    else if (arg === '--ifacial-port') cfg.ifacialPort = Number(next()) || cfg.ifacialPort;
    else if (arg === '--iphone') cfg.iphoneIp = (next() || '').trim();
  }
  return cfg;
}

const config = parseArgs(process.argv.slice(2));

if (config.help) {
  console.log(`
LangCore Live2D Studio — External Tracking Bridge (Zero-Dependency)

Usage:
  npm run bridge -- [options]

Options:
  --ws-port <port>       WebSocket port for browser studio (default: 8765)
  --ws-host <host>       WebSocket bind host (default: 127.0.0.1)
  --vmc-port <port>      UDP port for VMC / OSC 1.0 packets (default: 39539)
  --ifacial-port <port>  UDP port for iFacialMocap datagrams (default: 49983)
  --iphone <LAN_IP>      Send official iFacialMocap handshake to iPhone at <LAN_IP>:49983
  -h, --help             Show this help
`);
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Minimal RFC 6455 WebSocket Server (~80 lines, zero dependencies)
// ---------------------------------------------------------------------------

function encodeWsFrame(opcode, payloadBuf) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

function sendWsText(socket, text) {
  if (!socket.writable || socket.destroyed) return;
  // Drop frame for congested clients rather than buffering unbounded tracking history
  if (socket.writableLength > 262144) return;
  socket.write(encodeWsFrame(0x1, Buffer.from(text, 'utf8')));
}

function attachWsClient(socket, clients, onTextMessage) {
  socket.setNoDelay(true);
  clients.add(socket);
  let rxBuf = Buffer.alloc(0);

  const cleanup = () => {
    clients.delete(socket);
  };

  socket.on('data', (chunk) => {
    rxBuf = rxBuf.length ? Buffer.concat([rxBuf, chunk]) : chunk;
    while (rxBuf.length >= 2) {
      const opcode = rxBuf[0] & 0x0f;
      const masked = (rxBuf[1] & 0x80) !== 0;
      let payloadLen = rxBuf[1] & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (rxBuf.length < 4) return;
        payloadLen = rxBuf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (rxBuf.length < 10) return;
        payloadLen = Number(rxBuf.readBigUInt64BE(2));
        offset = 10;
      }

      const maskBytes = masked ? 4 : 0;
      const frameLen = offset + maskBytes + payloadLen;
      if (payloadLen > 1024 * 1024) {
        socket.end(encodeWsFrame(0x8, Buffer.alloc(0)));
        return;
      }
      if (rxBuf.length < frameLen) return;

      const payload = Buffer.allocUnsafe(payloadLen);
      if (masked) {
        const mask = rxBuf.subarray(offset, offset + 4);
        const dataStart = offset + 4;
        for (let i = 0; i < payloadLen; i++) {
          payload[i] = rxBuf[dataStart + i] ^ mask[i & 3];
        }
      } else {
        rxBuf.copy(payload, 0, offset, offset + payloadLen);
      }
      rxBuf = rxBuf.subarray(frameLen);

      if (opcode === 0x8) {
        socket.end(encodeWsFrame(0x8, Buffer.alloc(0)));
        return;
      }
      if (opcode === 0x9) {
        if (socket.writable) socket.write(encodeWsFrame(0xa, payload));
      } else if (opcode === 0x1 && onTextMessage) {
        onTextMessage(payload.toString('utf8'), socket);
      }
    }
  });

  socket.on('close', cleanup);
  socket.on('error', cleanup);
}

// ---------------------------------------------------------------------------
// State & Metrics
// ---------------------------------------------------------------------------

const wsClients = new Set();
const stats = {
  vmcTotal: 0,
  ifacialTotal: 0,
  vmcWindow: 0,
  ifacialWindow: 0,
  lastSender: 'none',
};

function broadcastJson(obj) {
  if (wsClients.size === 0) return;
  const serialized = JSON.stringify(obj);
  for (const client of wsClients) {
    sendWsText(client, serialized);
  }
}

function getLanIps() {
  const ips = [];
  const nets = os.networkInterfaces();
  for (const entries of Object.values(nets)) {
    for (const net of entries || []) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push(net.address);
      }
    }
  }
  return ips.length ? ips : ['127.0.0.1'];
}

// ---------------------------------------------------------------------------
// UDP Listeners (VMC/OSC + iFacialMocap)
// ---------------------------------------------------------------------------

const vmcSocket = dgram.createSocket('udp4');
const ifacialSocket = dgram.createSocket('udp4');

function sendIfacialHandshake(targetIp) {
  if (!targetIp) return;
  const msg = Buffer.from(IFACIAL_HANDSHAKE, 'utf8');
  ifacialSocket.send(msg, config.ifacialPort, targetIp, (err) => {
    if (err) {
      console.error(`\n[iFacial] Handshake error (${targetIp}:${config.ifacialPort}): ${err.message}`);
    }
  });
}

vmcSocket.on('message', (msg, rinfo) => {
  stats.vmcTotal += 1;
  stats.vmcWindow += 1;
  stats.lastSender = `VMC ${rinfo.address}`;
  broadcastJson({
    protocol: 'vmc',
    b64: msg.toString('base64'),
  });
});

vmcSocket.on('error', (err) => {
  console.error(`\n[VMC UDP:${config.vmcPort}] Error: ${err.message}`);
});

ifacialSocket.on('message', (msg, rinfo) => {
  stats.ifacialTotal += 1;
  stats.ifacialWindow += 1;
  stats.lastSender = `iFacial ${rinfo.address}`;
  broadcastJson({
    protocol: 'ifacial',
    text: msg.toString('utf8'),
  });
});

ifacialSocket.on('error', (err) => {
  console.error(`\n[iFacial UDP:${config.ifacialPort}] Error: ${err.message}`);
});

// ---------------------------------------------------------------------------
// HTTP + WebSocket Upgrade Server
// ---------------------------------------------------------------------------

const httpServer = http.createServer((req, res) => {
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(
    JSON.stringify({
      ok: true,
      bridge: 'langcore-live2d-tracking-bridge',
      ws: `ws://${config.wsHost}:${config.wsPort}`,
      vmcPort: config.vmcPort,
      ifacialPort: config.ifacialPort,
      clients: wsClients.size,
      vmcPackets: stats.vmcTotal,
      ifacialPackets: stats.ifacialTotal,
    }),
  );
});

httpServer.on('upgrade', (req, socket) => {
  const upgrade = String(req.headers.upgrade || '').toLowerCase();
  const key = req.headers['sec-websocket-key'];
  if (upgrade !== 'websocket' || typeof key !== 'string') {
    socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
    socket.destroy();
    return;
  }

  const accept = crypto
    .createHash('sha1')
    .update(key + WS_MAGIC_GUID)
    .digest('base64');

  socket.write(
    [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '\r\n',
    ].join('\r\n'),
  );

  attachWsClient(socket, wsClients, (text) => {
    try {
      const cmd = JSON.parse(text);
      if (cmd && cmd.cmd === 'handshake' && typeof cmd.ip === 'string' && cmd.ip.trim()) {
        sendIfacialHandshake(cmd.ip.trim());
      }
    } catch {
      // Ignore unrecognized client messages
    }
  });

  sendWsText(
    socket,
    JSON.stringify({
      type: 'hello',
      bridge: 'langcore-live2d-tracking-bridge',
      vmcPort: config.vmcPort,
      ifacialPort: config.ifacialPort,
    }),
  );
});

// ---------------------------------------------------------------------------
// Startup Banner & Live Status Loop
// ---------------------------------------------------------------------------

let handshakeTimer = null;
let statusTimer = null;

function printBanner() {
  const lanIps = getLanIps();
  const primaryLan = lanIps[0];
  console.log('');
  console.log('╔══════════════════════════════════════════════════════════════════╗');
  console.log('║        LangCore Live2D Studio — External Tracking Bridge         ║');
  console.log('╠══════════════════════════════════════════════════════════════════╣');
  console.log(`║  WebSocket (Browser) : ws://${config.wsHost}:${String(config.wsPort).padEnd(33)}║`);
  console.log(`║  VMC / OSC UDP Port  : ${String(config.vmcPort).padEnd(42)}║`);
  console.log(`║  iFacialMocap UDP    : ${String(config.ifacialPort).padEnd(42)}║`);
  console.log(`║  This Mac/PC LAN IP  : ${primaryLan.padEnd(42)}║`);
  console.log('╚══════════════════════════════════════════════════════════════════╝');
  console.log('');
  console.log('  ▸ Browser Studio (Local or GitHub Pages):');
  console.log(`      Select Tracking Mode → External Bridge → Connect to ws://${config.wsHost}:${config.wsPort}`);
  console.log('');
  console.log('  ▸ VMC / OSC (VSeeFace, VMagicMirror, Warudo, VirtualMotionCapture):');
  console.log(`      Enable VMC Sender → Host: ${primaryLan} (or 127.0.0.1)  Port: ${config.vmcPort}`);
  console.log('');
  console.log('  ▸ iPhone iFacialMocap (ARKit TrueDepth):');
  console.log(`      1. Open iFacialMocap on iPhone (same Wi-Fi) & note its LAN IP.`);
  console.log(`      2. Run: npm run bridge -- --iphone <iPhone_LAN_IP>`);
  console.log(`         (or enter Destination IP ${primaryLan} / Port ${config.ifacialPort} in iFacialMocap).`);
  if (config.iphoneIp) {
    console.log('');
    console.log(`  ✦ Sending iFacialMocap handshake to ${config.iphoneIp}:${config.ifacialPort} ...`);
  }
  console.log('');
}

Promise.all([
  new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(config.wsPort, config.wsHost, resolve);
  }),
  new Promise((resolve, reject) => {
    vmcSocket.once('error', reject);
    vmcSocket.bind(config.vmcPort, '0.0.0.0', resolve);
  }),
  new Promise((resolve, reject) => {
    ifacialSocket.once('error', reject);
    ifacialSocket.bind(config.ifacialPort, '0.0.0.0', resolve);
  }),
])
  .then(() => {
    printBanner();

    if (config.iphoneIp) {
      sendIfacialHandshake(config.iphoneIp);
      handshakeTimer = setInterval(() => {
        if (stats.ifacialTotal === 0) {
          sendIfacialHandshake(config.iphoneIp);
        } else if (handshakeTimer) {
          clearInterval(handshakeTimer);
          handshakeTimer = null;
        }
      }, 4000);
    }

    statusTimer = setInterval(() => {
      const line =
        `  [LIVE] Browser tabs: ${wsClients.size}  |  ` +
        `VMC: ${stats.vmcTotal} pkts (${stats.vmcWindow}/s)  |  ` +
        `iFacial: ${stats.ifacialTotal} pkts (${stats.ifacialWindow}/s)  |  ` +
        `Last: ${stats.lastSender}`;
      stats.vmcWindow = 0;
      stats.ifacialWindow = 0;
      if (process.stdout.isTTY) {
        process.stdout.write(`\r${line.padEnd(96)}`);
      } else {
        console.log(line);
      }
    }, 1000);
  })
  .catch((err) => {
    console.error(`\n[Bridge] Failed to start: ${err.message}`);
    process.exit(1);
  });

function shutdown() {
  if (handshakeTimer) clearInterval(handshakeTimer);
  if (statusTimer) clearInterval(statusTimer);
  if (process.stdout.isTTY) process.stdout.write('\n');
  console.log('[Bridge] Shutting down...');
  for (const client of wsClients) {
    try {
      client.end(encodeWsFrame(0x8, Buffer.alloc(0)));
    } catch {
      // Ignore close errors
    }
  }
  httpServer.close();
  try {
    vmcSocket.close();
  } catch {
    // Ignore
  }
  try {
    ifacialSocket.close();
  } catch {
    // Ignore
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
