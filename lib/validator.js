import net from 'node:net';

/**
 * Checks if an IPv4 address belongs to private, loopback, link-local, or reserved ranges.
 * @param {string} ip
 * @returns {boolean}
 */
function isPrivateIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // Multicast / reserved
  return false;
}

/**
 * Checks if an IPv6 address belongs to loopback, link-local, unique-local, or IPv4-mapped private space.
 * @param {string} ip
 * @returns {boolean}
 */
function isPrivateIpv6(ip) {
  const normalized = ip.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  if (normalized === '::' || normalized === '::1') return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
  if (normalized.startsWith('fe80:')) return true;
  if (normalized.startsWith('::ffff:')) {
    const mapped = normalized.slice('::ffff:'.length);
    if (net.isIPv4(mapped)) {
      return isPrivateIpv4(mapped);
    }
  }
  return false;
}

/**
 * Validates and normalizes an external media URL, rejecting SSRF / local targets and invalid schemes.
 * @param {string} rawUrl
 * @returns {string}
 */
export function validateMediaUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    throw new Error('Informe um link válido.');
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('Cole o link do vídeo ou áudio antes de continuar.');
  }
  if (trimmed.startsWith('-')) {
    throw new Error('Link inválido.');
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Formato de URL inválido. Certifique-se de incluir https:// ou http://');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Apenas links HTTP e HTTPS são suportados.');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) {
    throw new Error('O link precisa conter um domínio válido.');
  }

  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.home.arpa')
  ) {
    throw new Error('Links locais ou internos não são permitidos.');
  }

  const ipVersion = net.isIP(hostname);
  if (ipVersion === 4 && isPrivateIpv4(hostname)) {
    throw new Error('Endereços IP privados ou locais não são permitidos.');
  }
  if (ipVersion === 6 && isPrivateIpv6(hostname)) {
    throw new Error('Endereços IPv6 privados ou locais não são permitidos.');
  }

  return parsed.toString();
}

const PLATFORM_RULES = [
  { key: 'youtube', label: 'YouTube', color: '#ef4444', hosts: ['youtube.com', 'youtu.be', 'youtube-nocookie.com', 'music.youtube.com'] },
  { key: 'instagram', label: 'Instagram', color: '#ec4899', hosts: ['instagram.com', 'instagr.am'] },
  { key: 'tiktok', label: 'TikTok', color: '#22d3ee', hosts: ['tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com'] },
  { key: 'x', label: 'X / Twitter', color: '#a1a1aa', hosts: ['x.com', 'twitter.com', 't.co', 'fxtwitter.com', 'vxtwitter.com'] },
  { key: 'facebook', label: 'Facebook', color: '#3b82f6', hosts: ['facebook.com', 'fb.watch', 'fb.com', 'm.facebook.com'] },
  { key: 'reddit', label: 'Reddit', color: '#f97316', hosts: ['reddit.com', 'redd.it', 'v.redd.it'] },
  { key: 'pinterest', label: 'Pinterest', color: '#e11d48', hosts: ['pinterest.com', 'pin.it', 'br.pinterest.com'] },
  { key: 'vimeo', label: 'Vimeo', color: '#38bdf8', hosts: ['vimeo.com', 'player.vimeo.com'] },
  { key: 'twitch', label: 'Twitch', color: '#a855f7', hosts: ['twitch.tv', 'clips.twitch.tv'] },
  { key: 'soundcloud', label: 'SoundCloud', color: '#f97316', hosts: ['soundcloud.com', 'on.soundcloud.com'] },
  { key: 'threads', label: 'Threads', color: '#e4e4e7', hosts: ['threads.net', 'threads.com'] },
  { key: 'kwai', label: 'Kwai', color: '#fb923c', hosts: ['kwai.com', 'k.kwai.com', 'kw.ai'] },
  { key: 'linkedin', label: 'LinkedIn', color: '#0ea5e9', hosts: ['linkedin.com', 'lnkd.in'] }
];

/**
 * Detects platform metadata from a URL for UI badges.
 * @param {string} urlString
 * @returns {{ key: string, label: string, color: string }}
 */
export function detectPlatform(urlString) {
  try {
    const host = new URL(urlString).hostname.toLowerCase().replace(/^www\./, '');
    for (const rule of PLATFORM_RULES) {
      if (rule.hosts.some((h) => host === h || host.endsWith('.' + h))) {
        return { key: rule.key, label: rule.label, color: rule.color };
      }
    }
  } catch {
    // Fallback below
  }
  return { key: 'web', label: 'Web / Mídia', color: '#818cf8' };
}

/**
 * Strips Windows-illegal characters and collapses whitespace into a safe filename stem or full name.
 * @param {string} name
 * @param {string} [fallback='media']
 * @returns {string}
 */
export function sanitizeFilename(name, fallback = 'media') {
  if (typeof name !== 'string') return fallback;
  const cleaned = name
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (!cleaned) return fallback;
  return cleaned.slice(0, 100).trim() || fallback;
}

/**
 * Builds an RFC 5987 safe Content-Disposition header with an ASCII-only fallback.
 * @param {string} filename
 * @param {boolean} [inline=false]
 * @returns {string}
 */
export function buildContentDisposition(filename, inline = false) {
  const disposition = inline ? 'inline' : 'attachment';
  const safeUtf8 = sanitizeFilename(filename, 'media.mp4');
  const asciiFallback = safeUtf8
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, '_')
    .replace(/["\\;]/g, '_')
    .replace(/\s+/g, ' ')
    .trim() || 'media';

  const encoded = encodeURIComponent(safeUtf8).replace(
    /['()*!]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()
  );

  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}
