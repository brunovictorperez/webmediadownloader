import os from 'node:os';
import QRCode from 'qrcode';

/**
 * Returns the best non-internal IPv4 LAN address for mobile access on the same Wi-Fi.
 * Prefers 192.168.*, then 10.*, then 172.16-31.*, then any non-internal IPv4.
 * @returns {string | null}
 */
export function getLocalLanIp() {
  const interfaces = os.networkInterfaces();
  const candidates = [];

  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (addr.address.startsWith('169.254.')) continue; // APIPA
      candidates.push({ name: name.toLowerCase(), ip: addr.address });
    }
  }

  if (candidates.length === 0) return null;

  const score = (entry) => {
    let s = 0;
    if (entry.ip.startsWith('192.168.')) s += 30;
    else if (entry.ip.startsWith('10.')) s += 20;
    else if (/^172\.(1[6-9]|2\d|3[01])\./.test(entry.ip)) s += 10;

    if (entry.name.includes('wi-fi') || entry.name.includes('wifi') || entry.name.includes('wlan')) s += 5;
    if (entry.name.includes('vethernet') || entry.name.includes('wsl') || entry.name.includes('virtual') || entry.name.includes('docker')) {
      s -= 25;
    }
    return s;
  };

  candidates.sort((a, b) => score(b) - score(a));
  return candidates[0].ip;
}

/**
 * Generates an inline SVG QR code for a given URL or text.
 * @param {string} text
 * @returns {Promise<string>}
 */
export async function generateQrSvg(text) {
  return QRCode.toString(text, {
    type: 'svg',
    margin: 2,
    width: 220,
    color: {
      dark: '#f4f4f5',
      light: '#00000000'
    }
  });
}
