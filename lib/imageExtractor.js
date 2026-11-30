import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { sanitizeFilename } from './validator.js';

const FFMPEG_BIN = process.env.FFMPEG_BIN || 'ffmpeg';
const GALLERY_TTL_MS = 20 * 60 * 1000;
const GALLERY_CLEANUP_INTERVAL_MS = 5 * 60 * 1000;
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const IG_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/**
 * In-memory store mapping galleryId -> extracted media items so /api/gallery never acts as an open SSRF proxy.
 */
export class GalleryStore {
  constructor() {
    /** @type {Map<string, { createdAt: number, items: any[] }>} */
    this.galleries = new Map();
    this._timer = setInterval(() => this.cleanupExpired(), GALLERY_CLEANUP_INTERVAL_MS);
    this._timer.unref();
  }

  createGallery(items) {
    const id = crypto.randomUUID();
    this.galleries.set(id, { createdAt: Date.now(), items });
    return id;
  }

  getItem(galleryId, index) {
    const gallery = this.galleries.get(galleryId);
    if (!gallery) return null;
    const idx = Number.parseInt(String(index), 10);
    if (!Number.isFinite(idx) || idx < 1 || idx > gallery.items.length) return null;
    return gallery.items[idx - 1];
  }

  cleanupExpired() {
    const now = Date.now();
    for (const [id, gallery] of this.galleries.entries()) {
      if (now - gallery.createdAt > GALLERY_TTL_MS) {
        this.galleries.delete(id);
      }
    }
  }
}

/**
 * Parses Netscape cookies.txt and returns matching cookies for a domain suffix.
 * @param {string} cookiesPath
 * @param {string} domainSuffix
 * @returns {Promise<{ cookieHeader: string, map: Record<string, string> }>}
 */
export async function readCookiesForDomain(cookiesPath, domainSuffix) {
  const map = {};
  if (!cookiesPath) return { cookieHeader: '', map };

  let text = '';
  try {
    text = await fs.readFile(cookiesPath, 'utf8');
  } catch {
    return { cookieHeader: '', map };
  }

  const target = domainSuffix.toLowerCase().replace(/^\./, '');
  const pairs = [];

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || (trimmed.startsWith('#') && !trimmed.startsWith('#HttpOnly_'))) continue;
    const normalized = trimmed.startsWith('#HttpOnly_') ? trimmed.slice('#HttpOnly_'.length) : trimmed;
    const cols = normalized.split('\t');
    if (cols.length < 7) continue;

    const domain = cols[0].toLowerCase().replace(/^\./, '');
    const name = cols[5];
    const value = cols[6];
    if (!name) continue;

    if (domain === target || domain.endsWith('.' + target) || target.endsWith('.' + domain)) {
      map[name] = value;
      pairs.push(`${name}=${value}`);
    }
  }

  return { cookieHeader: pairs.join('; '), map };
}

/**
 * Converts an Instagram shortcode (e.g. from /p/<shortcode>/) to its numeric media_id.
 * @param {string} shortcode
 * @returns {string | null}
 */
export function shortcodeToMediaId(shortcode) {
  if (!shortcode || typeof shortcode !== 'string') return null;
  let id = 0n;
  for (const ch of shortcode) {
    const idx = IG_ALPHABET.indexOf(ch);
    if (idx === -1) return null;
    id = id * 64n + BigInt(idx);
  }
  return id > 0n ? id.toString() : null;
}

function extractIgShortcode(urlString) {
  try {
    const u = new URL(urlString);
    const host = u.hostname.toLowerCase();
    if (!host.includes('instagram.com') && !host.includes('instagr.am')) return null;
    const match = u.pathname.match(/\/(?:[^/]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/);
    return match ? { shortcode: match[1], isPostPath: /\/(?:[^/]+\/)?p\//.test(u.pathname) } : null;
  } catch {
    return null;
  }
}

function pickBestCandidate(candidates) {
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  return candidates
    .filter((c) => c && c.url)
    .sort((a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0))[0] || null;
}

function decodeHtmlEntities(str) {
  if (!str) return '';
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\\u0026/g, '&')
    .replace(/\\\//g, '/');
}

/**
 * Extracts image/carousel/video items from an Instagram post or reel URL.
 * @param {string} url
 * @param {string} cookiesPath
 */
export async function extractInstagramGallery(url, cookiesPath) {
  const parsed = extractIgShortcode(url);
  if (!parsed) return null;

  const { shortcode } = parsed;
  const mediaId = shortcodeToMediaId(shortcode);
  const { cookieHeader, map: cookieMap } = await readCookiesForDomain(cookiesPath, 'instagram.com');

  const headers = {
    'User-Agent': BROWSER_UA,
    'X-IG-App-ID': '936619743392459',
    Accept: 'application/json, text/plain, */*',
    Referer: 'https://www.instagram.com/'
  };
  if (cookieMap.csrftoken) headers['X-CSRFToken'] = cookieMap.csrftoken;
  if (cookieHeader) headers['Cookie'] = cookieHeader;

  // Strategy A: Instagram private web/iOS media info endpoint
  if (mediaId) {
    const endpoints = [
      `https://www.instagram.com/api/v1/media/${mediaId}/info/`,
      `https://i.instagram.com/api/v1/media/${mediaId}/info/`
    ];

    for (const endpoint of endpoints) {
      try {
        const resp = await fetch(endpoint, { headers, signal: AbortSignal.timeout(12000) });
        if (!resp.ok) continue;
        const json = await resp.json();
        const media = Array.isArray(json?.items) ? json.items[0] : null;
        if (!media) continue;

        const username = media.user?.username || media.user?.full_name || null;
        const rawCaption = media.caption?.text || '';
        const title = rawCaption
          ? rawCaption.split(/\r?\n/)[0].slice(0, 90)
          : username
            ? `Instagram de @${username}`
            : `Instagram ${shortcode}`;
        const stem = sanitizeFilename(username ? `instagram_${username}_${shortcode}` : `instagram_${shortcode}`);
        const items = [];

        const pushMediaItem = (node, idx) => {
          const bestImg = pickBestCandidate(node.image_versions2?.candidates);
          const bestVid = pickBestCandidate(node.video_versions);
          if (node.media_type === 2 || (bestVid && node.video_versions?.length > 0)) {
            items.push({
              index: idx,
              type: 'video',
              url: bestVid.url,
              thumbUrl: bestImg?.url || bestVid.url,
              width: bestVid.width || bestImg?.width || null,
              height: bestVid.height || bestImg?.height || null,
              filename: `${stem}_${idx}.mp4`
            });
          } else if (bestImg) {
            items.push({
              index: idx,
              type: 'image',
              url: bestImg.url,
              thumbUrl: bestImg.url,
              width: bestImg.width || null,
              height: bestImg.height || null,
              filename: `${stem}_${idx}.jpg`
            });
          }
        };

        if (media.media_type === 8 && Array.isArray(media.carousel_media)) {
          media.carousel_media.forEach((node, i) => pushMediaItem(node, i + 1));
        } else {
          pushMediaItem(media, 1);
        }

        if (items.length > 0) {
          const hasImages = items.some((i) => i.type === 'image');
          const mediaKind = items.length > 1 ? 'carousel' : hasImages ? 'image' : 'video';
          return {
            mediaKind,
            title,
            uploader: username ? `@${username}` : null,
            thumbnail: items[0].thumbUrl || null,
            items
          };
        }
      } catch {
        // Try next endpoint / Strategy B
      }
    }
  }

  // Strategy B: Public embed captioned fallback
  try {
    const embedUrl = `https://www.instagram.com/p/${shortcode}/embed/captioned/`;
    const resp = await fetch(embedUrl, {
      headers: {
        'User-Agent': BROWSER_UA,
        Accept: 'text/html,application/xhtml+xml',
        ...(cookieHeader ? { Cookie: cookieHeader } : {})
      },
      signal: AbortSignal.timeout(12000)
    });

    if (resp.ok) {
      const html = await resp.text();
      const items = [];
      const seenUrls = new Set();
      const stem = sanitizeFilename(`instagram_${shortcode}`);

      // Try embedded JSON children first
      const sidecarMatch = html.match(/"edge_sidecar_to_children"\s*:\s*\{"edges"\s*:\s*(\[[\s\S]*?\])\s*\}/);
      if (sidecarMatch) {
        try {
          const edges = JSON.parse(sidecarMatch[1]);
          edges.forEach((edge, i) => {
            const node = edge?.node;
            if (!node) return;
            const isVid = Boolean(node.is_video && node.video_url);
            const mediaUrl = decodeHtmlEntities(isVid ? node.video_url : node.display_url);
            const thumb = decodeHtmlEntities(node.display_url || mediaUrl);
            if (mediaUrl && !seenUrls.has(mediaUrl)) {
              seenUrls.add(mediaUrl);
              items.push({
                index: items.length + 1,
                type: isVid ? 'video' : 'image',
                url: mediaUrl,
                thumbUrl: thumb,
                width: node.dimensions?.width || null,
                height: node.dimensions?.height || null,
                filename: `${stem}_${i + 1}.${isVid ? 'mp4' : 'jpg'}`
              });
            }
          });
        } catch {
          // Fallback to regex below
        }
      }

      if (items.length === 0) {
        const displayMatches = [...html.matchAll(/"display_url"\s*:\s*"([^"]+)"/g)];
        for (const m of displayMatches) {
          const u = decodeHtmlEntities(m[1]);
          if (u && u.startsWith('http') && !seenUrls.has(u)) {
            seenUrls.add(u);
            items.push({
              index: items.length + 1,
              type: 'image',
              url: u,
              thumbUrl: u,
              width: null,
              height: null,
              filename: `${stem}_${items.length + 1}.jpg`
            });
          }
        }
      }

      if (items.length === 0) {
        const embedImg = html.match(/class="EmbeddedMediaImage"[^>]*src="([^"]+)"/i) || html.match(/property="og:image"\s+content="([^"]+)"/i);
        if (embedImg) {
          const u = decodeHtmlEntities(embedImg[1]);
          if (u && u.startsWith('http')) {
            items.push({
              index: 1,
              type: 'image',
              url: u,
              thumbUrl: u,
              width: null,
              height: null,
              filename: `${stem}_1.jpg`
            });
          }
        }
      }

      if (items.length > 0) {
        const userMatch = html.match(/"username"\s*:\s*"([^"]+)"/);
        const username = userMatch ? userMatch[1] : null;
        return {
          mediaKind: items.length > 1 ? 'carousel' : 'image',
          title: username ? `Instagram de @${username}` : `Instagram ${shortcode}`,
          uploader: username ? `@${username}` : null,
          thumbnail: items[0].thumbUrl,
          items
        };
      }
    }
  } catch {
    // Ignore embed errors
  }

  return null;
}

function extFromMime(mime) {
  const m = (mime || '').toLowerCase();
  if (m.includes('png')) return 'png';
  if (m.includes('gif')) return 'gif';
  if (m.includes('webp') || m.includes('avif') || m.includes('jpeg') || m.includes('jpg')) return 'jpg';
  return 'jpg';
}

/**
 * Extracts images/carousels from direct image URLs, X/Twitter, Reddit galleries, or webpage og:image tags.
 * @param {string} url
 */
export async function extractOtherImageGallery(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');

  // 1. Direct image URL check
  try {
    const headResp = await fetch(url, {
      method: 'HEAD',
      headers: { 'User-Agent': BROWSER_UA },
      redirect: 'follow',
      signal: AbortSignal.timeout(8000)
    });
    const ct = (headResp.headers.get('content-type') || '').toLowerCase();
    if (headResp.ok && ct.startsWith('image/')) {
      const pathParts = parsed.pathname.split('/').filter(Boolean);
      const rawName = pathParts[pathParts.length - 1] || 'imagem';
      const stem = sanitizeFilename(rawName.replace(/\.[^.]+$/, ''), 'imagem');
      const ext = extFromMime(ct);
      return {
        mediaKind: 'image',
        title: stem,
        uploader: host,
        thumbnail: url,
        items: [
          {
            index: 1,
            type: 'image',
            url,
            thumbUrl: url,
            width: null,
            height: null,
            filename: `${stem}.${ext}`
          }
        ]
      };
    }
  } catch {
    // Continue to platform extractors
  }

  // 2. X / Twitter status photos & mixed media via fxtwitter API
  if (['x.com', 'twitter.com', 'fxtwitter.com', 'vxtwitter.com', 'mobile.twitter.com'].includes(host)) {
    const statusMatch = parsed.pathname.match(/\/status\/(\d+)/);
    if (statusMatch) {
      try {
        const fxResp = await fetch(`https://api.fxtwitter.com/status/${statusMatch[1]}`, {
          headers: { 'User-Agent': BROWSER_UA },
          signal: AbortSignal.timeout(10000)
        });
        if (fxResp.ok) {
          const fx = await fxResp.json();
          const tweet = fx?.tweet;
          const allMedia = tweet?.media?.all || [];
          const stem = sanitizeFilename(tweet?.author?.screen_name ? `x_${tweet.author.screen_name}_${statusMatch[1]}` : `x_${statusMatch[1]}`);
          const items = [];

          allMedia.forEach((m, i) => {
            if (m.type === 'photo' && m.url) {
              items.push({
                index: items.length + 1,
                type: 'image',
                url: m.url,
                thumbUrl: m.url,
                width: m.width || null,
                height: m.height || null,
                filename: `${stem}_${i + 1}.jpg`
              });
            } else if ((m.type === 'video' || m.type === 'gif') && m.url) {
              items.push({
                index: items.length + 1,
                type: 'video',
                url: m.url,
                thumbUrl: m.thumbnail_url || m.url,
                width: m.width || null,
                height: m.height || null,
                filename: `${stem}_${i + 1}.mp4`
              });
            }
          });

          if (items.length > 0 && items.some((i) => i.type === 'image')) {
            return {
              mediaKind: items.length > 1 ? 'carousel' : 'image',
              title: (tweet.text || `Post de @${tweet.author?.screen_name || 'x'}`).slice(0, 90),
              uploader: tweet.author?.screen_name ? `@${tweet.author.screen_name}` : 'X / Twitter',
              thumbnail: items[0].thumbUrl,
              items
            };
          }
        }
      } catch {
        // Ignore fxtwitter error
      }
    }
  }

  // 3. Reddit posts / galleries
  if (host === 'reddit.com' || host.endsWith('.reddit.com')) {
    try {
      const cleanUrl = `${parsed.origin}${parsed.pathname.replace(/\/$/, '')}.json`;
      const rdResp = await fetch(cleanUrl, {
        headers: { 'User-Agent': 'MediaDrop/1.0' },
        signal: AbortSignal.timeout(10000)
      });
      if (rdResp.ok) {
        const rdJson = await rdResp.json();
        const post = rdJson?.[0]?.data?.children?.[0]?.data;
        if (post) {
          const stem = sanitizeFilename(post.title || 'reddit', 'reddit');
          const items = [];

          if (post.is_gallery && post.gallery_data?.items && post.media_metadata) {
            post.gallery_data.items.forEach((gItem, i) => {
              const meta = post.media_metadata[gItem.media_id];
              const rawUrl = decodeHtmlEntities(meta?.s?.u || meta?.s?.gif || '');
              if (rawUrl) {
                items.push({
                  index: items.length + 1,
                  type: 'image',
                  url: rawUrl,
                  thumbUrl: rawUrl,
                  width: meta?.s?.x || null,
                  height: meta?.s?.y || null,
                  filename: `${stem}_${i + 1}.jpg`
                });
              }
            });
          } else if (typeof post.url_overridden_by_dest === 'string' && /\.(jpe?g|png|webp|gif)(\?|$)/i.test(post.url_overridden_by_dest)) {
            items.push({
              index: 1,
              type: 'image',
              url: post.url_overridden_by_dest,
              thumbUrl: post.url_overridden_by_dest,
              width: null,
              height: null,
              filename: `${stem}.jpg`
            });
          }

          if (items.length > 0) {
            return {
              mediaKind: items.length > 1 ? 'carousel' : 'image',
              title: post.title || 'Reddit',
              uploader: post.subreddit_name_prefixed || 'Reddit',
              thumbnail: items[0].thumbUrl,
              items
            };
          }
        }
      }
    } catch {
      // Ignore reddit error
    }
  }

  // 4. Generic webpage og:image / twitter:image fallback
  try {
    const pageResp = await fetch(url, {
      headers: { 'User-Agent': BROWSER_UA, Accept: 'text/html,application/xhtml+xml' },
      redirect: 'follow',
      signal: AbortSignal.timeout(10000)
    });
    const ct = (pageResp.headers.get('content-type') || '').toLowerCase();
    if (pageResp.ok && ct.includes('text/html')) {
      const html = await pageResp.text();
      const imgMatch =
        html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
        html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i) ||
        html.match(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i);
      const titleMatch =
        html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
        html.match(/<title[^>]*>([^<]+)<\/title>/i);

      if (imgMatch) {
        const imgUrl = decodeHtmlEntities(imgMatch[1]);
        if (imgUrl && imgUrl.startsWith('http')) {
          const title = decodeHtmlEntities(titleMatch?.[1] || host).trim();
          const stem = sanitizeFilename(title, 'imagem');
          return {
            mediaKind: 'image',
            title,
            uploader: host,
            thumbnail: imgUrl,
            items: [
              {
                index: 1,
                type: 'image',
                url: imgUrl,
                thumbUrl: imgUrl,
                width: null,
                height: null,
                filename: `${stem}.jpg`
              }
            ]
          };
        }
      }
    }
  } catch {
    // Ignore HTML fallback error
  }

  return null;
}

/**
 * Converts WebP/AVIF buffers to high-quality JPEG via piped FFmpeg so iOS Photos accepts them natively.
 * @param {Buffer} buffer
 * @returns {Promise<Buffer>}
 */
export function convertWebpBufferToJpeg(buffer) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      FFMPEG_BIN,
      ['-y', '-i', 'pipe:0', '-frames:v', '1', '-q:v', '2', '-f', 'image2', '-vcodec', 'mjpeg', 'pipe:1'],
      { shell: false, windowsHide: true }
    );

    const chunks = [];
    let stderr = '';

    child.stdout.on('data', (d) => chunks.push(d));
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0 && chunks.length > 0) {
        resolve(Buffer.concat(chunks));
      } else {
        reject(new Error(stderr || 'Falha ao converter imagem para JPEG.'));
      }
    });

    child.stdin.write(buffer);
    child.stdin.end();
  });
}

/**
 * Fetches an extracted image or video asset using appropriate domain cookies.
 * @param {string} targetUrl
 * @param {string} cookiesPath
 */
export async function fetchGalleryAsset(targetUrl, cookiesPath) {
  const headers = {
    'User-Agent': BROWSER_UA,
    Accept: '*/*'
  };

  try {
    const u = new URL(targetUrl);
    if (u.hostname.includes('instagram.com') || u.hostname.includes('cdninstagram.com') || u.hostname.includes('fbcdn.net')) {
      headers['Referer'] = 'https://www.instagram.com/';
      const { cookieHeader } = await readCookiesForDomain(cookiesPath, 'instagram.com');
      if (cookieHeader) headers['Cookie'] = cookieHeader;
    }
  } catch {
    // Ignore URL parse
  }

  const resp = await fetch(targetUrl, {
    headers,
    redirect: 'follow',
    signal: AbortSignal.timeout(30000)
  });

  if (!resp.ok) {
    throw new Error(`Falha ao baixar mídia (${resp.status}).`);
  }

  return resp;
}
