import type { RGB } from '../types/lighting.ts';

/**
 * Govee Razer Chroma / DreamView LAN UDP Protocol Encoder
 *
 * Transport: UDP port 4003 (unicast to device local IP)
 * JSON Wrapper: { "msg": { "cmd": "razer", "data": { "pt": "<base64>" } } }
 *
 * Binary Packet Structure inside `pt`:
 *  - Byte 0:      0xBB (Magic Header)
 *  - Bytes 1..2:  16-bit big-endian payload data length (bytes following command byte)
 *  - Byte 3:      Sub-command:
 *                   0xB1 = Enable/Disable Razer streaming mode
 *                   0xB0 = Stream RGB pixel/zone frame
 *  - Bytes 4..N:  Payload:
 *                   For 0xB1: [0x01] (enable) or [0x00] (disable)
 *                   For 0xB0: [gradientFlag (0x00|0x01), count, R0, G0, B0, ...]
 *  - Final Byte:  XOR checksum of all preceding bytes
 */

export const GOVEE_UDP_PORT = 4003;
export const GOVEE_DISCOVERY_MULTICAST = '239.255.255.250';
export const GOVEE_DISCOVERY_SEND_PORT = 4001;
export const GOVEE_DISCOVERY_LISTEN_PORT = 4002;

export function calculateXorChecksum(bytes: Uint8Array, length = bytes.length): number {
  let xor = 0;
  for (let i = 0; i < length; i++) {
    xor ^= bytes[i];
  }
  return xor & 0xff;
}

export function buildRazerEnablePacket(enabled: boolean): Uint8Array {
  // Enable:  [0xBB, 0x00, 0x01, 0xB1, 0x01, 0x0A] -> base64 "uwABsQEK"
  // Disable: [0xBB, 0x00, 0x01, 0xB1, 0x00, 0x0B] -> base64 "uwABsQAL"
  const packet = new Uint8Array(6);
  packet[0] = 0xbb;
  packet[1] = 0x00;
  packet[2] = 0x01;
  packet[3] = 0xb1;
  packet[4] = enabled ? 0x01 : 0x00;
  packet[5] = calculateXorChecksum(packet, 5);
  return packet;
}

export function buildRazerFramePacket(colors: RGB[], gradient: boolean): Uint8Array {
  const count = Math.max(1, Math.min(255, colors.length));
  const dataLength = 2 + count * 3; // [gradientFlag, count, ...R,G,B]
  const packet = new Uint8Array(4 + dataLength + 1);

  packet[0] = 0xbb;
  packet[1] = (dataLength >> 8) & 0xff;
  packet[2] = dataLength & 0xff;
  packet[3] = 0xb0;
  packet[4] = gradient ? 0x01 : 0x00;
  packet[5] = count;

  let offset = 6;
  for (let i = 0; i < count; i++) {
    const c = colors[i];
    packet[offset++] = Math.max(0, Math.min(255, Math.round(c.r)));
    packet[offset++] = Math.max(0, Math.min(255, Math.round(c.g)));
    packet[offset++] = Math.max(0, Math.min(255, Math.round(c.b)));
  }

  packet[offset] = calculateXorChecksum(packet, offset);
  return packet;
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function bytesToHex(bytes: Uint8Array, maxBytes = 24): string {
  const slice = bytes.length > maxBytes ? bytes.subarray(0, maxBytes) : bytes;
  const hex = Array.from(slice)
    .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
    .join(' ');
  if (bytes.length > maxBytes) {
    const lastByte = bytes[bytes.length - 1].toString(16).toUpperCase().padStart(2, '0');
    return `${hex} … ${lastByte}`;
  }
  return hex;
}

export function wrapRazerCommand(packet: Uint8Array): { pt: string; json: string } {
  const pt = bytesToBase64(packet);
  const json = JSON.stringify({
    msg: {
      cmd: 'razer',
      data: { pt },
    },
  });
  return { pt, json };
}

export function buildPowerCommand(on: boolean): string {
  return JSON.stringify({
    msg: {
      cmd: 'turn',
      data: { value: on ? 1 : 0 },
    },
  });
}

export function buildBrightnessCommand(level: number): string {
  const clamped = Math.max(1, Math.min(100, Math.round(level)));
  return JSON.stringify({
    msg: {
      cmd: 'brightness',
      data: { value: clamped },
    },
  });
}

/**
 * Resamples an array of RGB puck colors to a target output LED/zone count.
 * Preserves sharp twinkles by using peak-weighted box sampling when downsampling.
 */
export function resampleLedArray(
  colors: RGB[],
  targetCount: number,
  reverseOrder = false
): RGB[] {
  const source = reverseOrder ? [...colors].reverse() : colors;
  const srcLen = source.length;
  const dstLen = Math.max(1, Math.min(200, Math.round(targetCount)));

  if (srcLen === 0) {
    return Array.from({ length: dstLen }, () => ({ r: 0, g: 0, b: 0 }));
  }
  if (srcLen === dstLen) {
    return source.map((c) => ({
      r: Math.max(0, Math.min(255, Math.round(c.r))),
      g: Math.max(0, Math.min(255, Math.round(c.g))),
      b: Math.max(0, Math.min(255, Math.round(c.b))),
    }));
  }

  const out: RGB[] = new Array(dstLen);
  if (dstLen < srcLen) {
    // Downsampling: blend average + peak so random twinkles remain crisp on lower zone counts
    const ratio = srcLen / dstLen;
    for (let i = 0; i < dstLen; i++) {
      const start = Math.floor(i * ratio);
      const end = Math.max(start + 1, Math.floor((i + 1) * ratio));
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let maxR = 0;
      let maxG = 0;
      let maxB = 0;
      const count = end - start;
      for (let j = start; j < end; j++) {
        const c = source[j];
        sumR += c.r;
        sumG += c.g;
        sumB += c.b;
        if (c.r > maxR) maxR = c.r;
        if (c.g > maxG) maxG = c.g;
        if (c.b > maxB) maxB = c.b;
      }
      out[i] = {
        r: Math.round((sumR / count) * 0.65 + maxR * 0.35),
        g: Math.round((sumG / count) * 0.65 + maxG * 0.35),
        b: Math.round((sumB / count) * 0.65 + maxB * 0.35),
      };
    }
  } else {
    // Linear interpolation upsampling
    for (let i = 0; i < dstLen; i++) {
      const pos = (i / Math.max(1, dstLen - 1)) * (srcLen - 1);
      const lo = Math.floor(pos);
      const hi = Math.min(srcLen - 1, lo + 1);
      const t = pos - lo;
      out[i] = {
        r: Math.round(source[lo].r + (source[hi].r - source[lo].r) * t),
        g: Math.round(source[lo].g + (source[hi].g - source[lo].g) * t),
        b: Math.round(source[lo].b + (source[hi].b - source[lo].b) * t),
      };
    }
  }

  return out;
}

/**
 * Validates that an IPv4 string belongs strictly to a private RFC 1918 LAN subnet.
 * Prevents outbound UDP packets to public IPs, loopback, or cloud metadata addresses.
 */
export function isValidPrivateLanIp(ip: string): boolean {
  if (typeof ip !== 'string') return false;
  const trimmed = ip.trim();
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(trimmed);
  if (!match) return false;

  const octets = [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    Number(match[4]),
  ];
  if (octets.some((o) => Number.isNaN(o) || o < 0 || o > 255)) return false;

  const [a, b, , d] = octets;
  // Reject broadcast/network endings (.0 or .255)
  if (d === 0 || d === 255) return false;

  // 10.0.0.0/8
  if (a === 10) return true;
  // 172.16.0.0/12
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.168.0.0/16
  if (a === 192 && b === 168) return true;

  return false;
}
