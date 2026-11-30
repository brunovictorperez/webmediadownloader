import crypto from 'node:crypto';
import express from 'express';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
  GalleryStore,
  convertWebpBufferToJpeg,
  extractInstagramGallery,
  extractOtherImageGallery,
  fetchGalleryAsset
} from './lib/imageExtractor.js';
import { JobStore, safeRemove } from './lib/jobStore.js';
import { checkBinaries, hasCookiesFile, probeUrlInfo, runDownloadJob } from './lib/mediaEngine.js';
import { generateQrSvg, getLocalLanIp } from './lib/network.js';
import { buildContentDisposition, detectPlatform, validateMediaUrl } from './lib/validator.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number.parseInt(process.env.PORT || '3000', 10);
const ACCESS_PIN = (process.env.ACCESS_PIN || '').trim();
const TMP_DIR = path.join(__dirname, 'tmp-downloads');
const DATA_DIR = path.join(__dirname, 'data');
const COOKIES_PATH = path.join(DATA_DIR, 'cookies.txt');
const PUBLIC_DIR = path.join(__dirname, 'public');

const app = express();
const jobStore = new JobStore(TMP_DIR);
const galleryStore = new GalleryStore();

app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));
app.use(express.static(PUBLIC_DIR, { extensions: ['html'] }));

/**
 * Constant-time PIN comparison (only when ACCESS_PIN env var is set).
 * @param {string} candidate
 * @returns {boolean}
 */
function matchesAccessPin(candidate) {
  if (!ACCESS_PIN) return true;
  if (typeof candidate !== 'string' || !candidate) return false;
  const expectedBuf = Buffer.from(ACCESS_PIN, 'utf8');
  const providedBuf = Buffer.from(candidate.trim(), 'utf8');
  if (expectedBuf.length !== providedBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Checks whether the request includes a valid access PIN when ACCESS_PIN is configured.
 * @param {import('express').Request} req
 * @returns {boolean}
 */
function isAuthorized(req) {
  if (!ACCESS_PIN) return true;
  const headerPin = req.get('x-access-pin');
  const queryPin = typeof req.query.pin === 'string' ? req.query.pin : '';
  return matchesAccessPin(headerPin || queryPin);
}

function requireAuth(req, res, next) {
  if (isAuthorized(req)) {
    next();
    return;
  }
  res.status(401).json({ error: 'PIN de acesso inválido ou ausente.' });
}

/**
 * Determines whether the incoming Host header is a public domain (e.g. Render/Railway/Tunnel)
 * rather than localhost or a local LAN IP.
 * @param {string} hostHeader
 * @returns {boolean}
 */
function isPublicHost(hostHeader) {
  if (!hostHeader) return false;
  const hostname = hostHeader.replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.local')) return false;
  if (net.isIPv4(hostname)) {
    const [a, b] = hostname.split('.').map(Number);
    if (a === 127 || a === 10 || a === 0) return false;
    if (a === 192 && b === 168) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 169 && b === 254) return false;
  }
  if (net.isIPv6(hostname)) {
    if (hostname === '::1' || hostname.startsWith('fe80:') || hostname.startsWith('fc') || hostname.startsWith('fd')) {
      return false;
    }
  }
  return true;
}

app.get('/api/auth/status', (req, res) => {
  res.json({
    protected: Boolean(ACCESS_PIN),
    authenticated: isAuthorized(req)
  });
});

app.post('/api/auth/verify', (req, res) => {
  if (!ACCESS_PIN) {
    res.json({ ok: true, protected: false });
    return;
  }
  const pin = typeof req.body?.pin === 'string' ? req.body.pin : '';
  if (!matchesAccessPin(pin)) {
    res.status(401).json({ error: 'PIN incorreto.' });
    return;
  }
  res.json({ ok: true, protected: true });
});

let cachedBinaries = null;
checkBinaries().then((b) => { cachedBinaries = b; }).catch(() => {});

app.get('/api/health', async (_req, res) => {
  try {
    res.json({
      ok: cachedBinaries
        ? Boolean(cachedBinaries.ytdlp.available && cachedBinaries.ffmpeg.available && cachedBinaries.ffprobe.available)
        : true,
      binaries: cachedBinaries,
      cookiesConfigured: await hasCookiesFile(COOKIES_PATH)
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/network', requireAuth, async (req, res) => {
  try {
    const host = req.get('host') || `localhost:${PORT}`;
    const publicAccess = isPublicHost(host);
    const lanIp = getLocalLanIp();
    const localUrl = `http://localhost:${PORT}`;
    const lanUrl = lanIp ? `http://${lanIp}:${PORT}` : null;
    const targetUrl = publicAccess
      ? `${req.protocol}://${host}`
      : lanUrl || `${req.protocol}://${host}`;
    const qrSvg = await generateQrSvg(targetUrl);

    res.json({
      port: PORT,
      isPublic: publicAccess,
      lanIp,
      localUrl,
      lanUrl,
      targetUrl,
      qrSvg
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

function serializeGalleryResponse(validUrl, platform, gallery) {
  const galleryId = galleryStore.createGallery(gallery.items);
  return {
    mediaKind: gallery.mediaKind,
    galleryId,
    url: validUrl,
    title: gallery.title,
    uploader: gallery.uploader,
    duration: null,
    thumbnail: `/api/gallery/${galleryId}/item/1/thumb`,
    platform,
    hasVideo: false,
    hasImages: true,
    maxHeight: null,
    maxFps: null,
    qualities: [],
    isCarousel: gallery.items.length > 1,
    galleryItems: gallery.items.map((item) => ({
      index: item.index,
      type: item.type,
      width: item.width,
      height: item.height,
      filename: item.filename,
      thumbUrl: `/api/gallery/${galleryId}/item/${item.index}/thumb`,
      fileUrl: `/api/gallery/${galleryId}/item/${item.index}/file`
    }))
  };
}

app.post('/api/info', requireAuth, async (req, res) => {
  try {
    const validUrl = validateMediaUrl(req.body?.url);
    const platform = detectPlatform(validUrl);
    const parsedUrl = new URL(validUrl);
    const isIgPost = platform.key === 'instagram' && /\/(?:[^/]+\/)?p\//.test(parsedUrl.pathname);

    if (isIgPost) {
      const igGallery = await extractInstagramGallery(validUrl, COOKIES_PATH);
      if (igGallery && igGallery.items.some((i) => i.type === 'image')) {
        res.json(serializeGalleryResponse(validUrl, platform, igGallery));
        return;
      }
    }

    // Check direct image URLs quickly before invoking yt-dlp
    if (/\.(jpe?g|png|webp|gif|avif)(\?|$)/i.test(parsedUrl.pathname)) {
      const directImg = await extractOtherImageGallery(validUrl);
      if (directImg && directImg.items.some((i) => i.type === 'image')) {
        res.json(serializeGalleryResponse(validUrl, platform, directImg));
        return;
      }
    }

    try {
      const info = await probeUrlInfo(validUrl, COOKIES_PATH);
      res.json(info);
    } catch (ytErr) {
      // Fallback for photo-only posts (X/Twitter, Reddit galleries, Instagram posts, Pinterest, direct images)
      if (platform.key === 'instagram') {
        const igFallback = await extractInstagramGallery(validUrl, COOKIES_PATH);
        if (igFallback && igFallback.items.length > 0) {
          res.json(serializeGalleryResponse(validUrl, platform, igFallback));
          return;
        }
      }
      const otherGallery = await extractOtherImageGallery(validUrl);
      if (otherGallery && otherGallery.items.length > 0) {
        res.json(serializeGalleryResponse(validUrl, platform, otherGallery));
        return;
      }
      throw ytErr;
    }
  } catch (err) {
    const isValidation =
      err.message.includes('URL') ||
      err.message.includes('link') ||
      err.message.includes('HTTP') ||
      err.message.includes('privados') ||
      err.message.includes('locais') ||
      err.message.includes('domínio');
    res.status(isValidation ? 400 : 422).json({ error: err.message });
  }
});

app.get('/api/gallery/:galleryId/item/:index/thumb', requireAuth, async (req, res) => {
  const item = galleryStore.getItem(req.params.galleryId, req.params.index);
  if (!item) {
    res.status(404).json({ error: 'Item de galeria não encontrado ou expirado.' });
    return;
  }

  try {
    const assetResp = await fetchGalleryAsset(item.thumbUrl || item.url, COOKIES_PATH);
    const contentType = assetResp.headers.get('content-type') || 'image/jpeg';
    const buf = Buffer.from(await assetResp.arrayBuffer());
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Cache-Control', 'private, max-age=600');
    res.send(buf);
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
});

app.get('/api/gallery/:galleryId/item/:index/file', requireAuth, async (req, res) => {
  const item = galleryStore.getItem(req.params.galleryId, req.params.index);
  if (!item) {
    res.status(404).json({ error: 'Item de galeria não encontrado ou expirado.' });
    return;
  }

  try {
    const inline = req.query.inline === '1' || req.query.inline === 'true';
    const assetResp = await fetchGalleryAsset(item.url, COOKIES_PATH);
    const rawMime = (assetResp.headers.get('content-type') || '').toLowerCase();

    if (item.type === 'image') {
      let buf = Buffer.from(await assetResp.arrayBuffer());
      let finalMime = rawMime.split(';')[0].trim() || 'image/jpeg';
      let filename = item.filename || `imagem_${item.index}.jpg`;

      if (finalMime === 'image/webp' || finalMime === 'image/avif') {
        buf = await convertWebpBufferToJpeg(buf);
        finalMime = 'image/jpeg';
        filename = filename.replace(/\.[^.]+$/, '') + '.jpg';
      } else if (finalMime === 'image/png') {
        filename = filename.replace(/\.[^.]+$/, '') + '.png';
      } else if (finalMime === 'image/gif') {
        filename = filename.replace(/\.[^.]+$/, '') + '.gif';
      } else {
        finalMime = 'image/jpeg';
        filename = filename.replace(/\.[^.]+$/, '') + '.jpg';
      }

      res.setHeader('Content-Type', finalMime);
      res.setHeader('Content-Disposition', buildContentDisposition(filename, inline));
      res.setHeader('Cache-Control', 'no-store');
      res.send(buf);
      return;
    }

    // Video slide inside a mixed carousel
    const filename = item.filename || `video_${item.index}.mp4`;
    res.setHeader('Content-Type', rawMime.startsWith('video/') ? rawMime.split(';')[0] : 'video/mp4');
    res.setHeader('Content-Disposition', buildContentDisposition(filename, inline));
    res.setHeader('Cache-Control', 'no-store');

    if (assetResp.body) {
      Readable.fromWeb(assetResp.body).pipe(res);
    } else {
      const buf = Buffer.from(await assetResp.arrayBuffer());
      res.send(buf);
    }
  } catch (err) {
    if (!res.headersSent) {
      res.status(502).json({ error: err.message });
    }
  }
});

app.post('/api/jobs', requireAuth, async (req, res) => {
  try {
    const validUrl = validateMediaUrl(req.body?.url);
    const mode = req.body?.mode === 'audio' ? 'audio' : 'video';
    const quality = req.body?.quality ? String(req.body.quality) : 'best';
    const cameraRollCompat = req.body?.cameraRollCompat !== false;
    const audioFormat = req.body?.audioFormat ? String(req.body.audioFormat) : 'mp3';
    const audioQuality = req.body?.audioQuality ? String(req.body.audioQuality) : '320';
    const playlistItem = req.body?.playlistItem ? Number(req.body.playlistItem) : null;

    const job = await jobStore.createJob();
    res.status(202).json({
      jobId: job.id,
      job: jobStore.serializeJob(job)
    });

    // Fire and forget in background; client receives live updates via SSE or polling
    runDownloadJob(
      job,
      { url: validUrl, mode, quality, cameraRollCompat, audioFormat, audioQuality, playlistItem },
      COOKIES_PATH,
      jobStore
    ).catch(() => {
      // Errors are captured inside runDownloadJob and stored on job
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/jobs/:id', requireAuth, (req, res) => {
  const job = jobStore.getJob(req.params.id);
  if (!job) {
    res.status(404).json({ error: 'Tarefa não encontrada ou expirada.' });
    return;
  }
  res.json(jobStore.serializeJob(job));
});

app.get('/api/jobs/:id/events', requireAuth, (req, res) => {
  const job = jobStore.getJob(req.params.id);
  if (!job) {
    res.status(404).json({ error: 'Tarefa não encontrada ou expirada.' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const sendSse = (event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  // Send immediate snapshot so clients connecting late get current state
  const snapshot = jobStore.serializeJob(job);
  const initialEvent =
    job.status === 'done'
      ? 'done'
      : job.status === 'error'
        ? 'failed'
        : job.status === 'cancelled'
          ? 'cancelled'
          : 'progress';
  sendSse(initialEvent, snapshot);

  if (job.status === 'done' || job.status === 'error' || job.status === 'cancelled') {
    res.end();
    return;
  }

  const onEvent = ({ event, data }) => {
    sendSse(event, data);
    if (event === 'done' || event === 'failed' || event === 'cancelled') {
      cleanup();
      res.end();
    }
  };

  const heartbeat = setInterval(() => {
    res.write(': keepalive\n\n');
  }, 15000);

  const cleanup = () => {
    clearInterval(heartbeat);
    job.emitter.off('sse', onEvent);
  };

  job.emitter.on('sse', onEvent);
  req.on('close', cleanup);
});

app.post('/api/jobs/:id/cancel', requireAuth, async (req, res) => {
  const job = await jobStore.cancelJob(req.params.id);
  if (!job) {
    res.status(404).json({ error: 'Tarefa não encontrada.' });
    return;
  }
  res.json(jobStore.serializeJob(job));
});

app.get('/api/jobs/:id/file', requireAuth, async (req, res) => {
  const job = jobStore.getJob(req.params.id);
  if (!job || job.status !== 'done' || !job.result?.filePath) {
    res.status(404).json({ error: 'Arquivo não disponível ou tarefa ainda em andamento.' });
    return;
  }

  try {
    await fs.access(job.result.filePath);
  } catch {
    res.status(404).json({ error: 'O arquivo temporário expirou. Baixe novamente.' });
    return;
  }

  const inline = req.query.inline === '1' || req.query.inline === 'true';
  res.setHeader('Content-Type', job.result.mimeType || 'application/octet-stream');
  res.setHeader('Content-Disposition', buildContentDisposition(job.result.downloadName, inline));
  res.setHeader('Cache-Control', 'no-store');

  res.sendFile(job.result.filePath, (err) => {
    if (err && !res.headersSent) {
      res.status(500).json({ error: 'Falha ao enviar o arquivo.' });
    }
  });
});

/**
 * Direct synchronous download endpoint for iOS Shortcuts ("Atalhos") or curl/automation.
 * Example: GET /api/direct?url=https://...&mode=video
 */
app.get('/api/direct', requireAuth, async (req, res) => {
  let job = null;
  try {
    const validUrl = validateMediaUrl(String(req.query.url || ''));
    const mode = req.query.mode === 'audio' ? 'audio' : 'video';
    const quality = req.query.quality ? String(req.query.quality) : 'best';
    const cameraRollCompat = req.query.cameraRollCompat !== 'false';
    const audioFormat = req.query.audioFormat ? String(req.query.audioFormat) : 'mp3';
    const audioQuality = req.query.audioQuality ? String(req.query.audioQuality) : '320';
    const playlistItem = req.query.playlistItem ? Number(req.query.playlistItem) : null;

    job = await jobStore.createJob();

    req.on('close', () => {
      if (!res.writableEnded && job && job.status !== 'done') {
        jobStore.cancelJob(job.id).catch(() => {});
      }
    });

    await runDownloadJob(
      job,
      { url: validUrl, mode, quality, cameraRollCompat, audioFormat, audioQuality, playlistItem },
      COOKIES_PATH,
      jobStore
    );

    if (job.status !== 'done' || !job.result?.filePath) {
      res.status(500).json({ error: job.error || 'Falha ao processar a mídia.' });
      return;
    }

    res.setHeader('Content-Type', job.result.mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', buildContentDisposition(job.result.downloadName, false));
    res.setHeader('Cache-Control', 'no-store');

    res.sendFile(job.result.filePath, async () => {
      // Remove direct job temp files after transfer completes
      if (job) {
        await safeRemove(job.dir);
        jobStore.jobs.delete(job.id);
      }
    });
  } catch (err) {
    if (job) {
      await safeRemove(job.dir);
      jobStore.jobs.delete(job.id);
    }
    if (!res.headersSent) {
      res.status(400).json({ error: err.message });
    }
  }
});

let cookiesSource = 'none'; // 'env' | 'upload' | 'none'

/**
 * Formats an Instagram sessionid value into a valid Netscape HTTP Cookie line.
 * @param {string} sessionId
 * @returns {string}
 */
function buildInstagramSessionCookieLine(sessionId) {
  const clean = String(sessionId || '')
    .replace(/[\r\n\t]+/g, '')
    .trim()
    .replace(/^["']+|["']+$/g, '');
  if (!clean) return '';
  return `.instagram.com\tTRUE\t/\tTRUE\t2147483647\tsessionid\t${clean}`;
}

async function hydrateCookiesFromEnv() {
  const b64 = (process.env.COOKIES_TXT_B64 || '').trim();
  const raw = (process.env.COOKIES_TXT || '').trim();
  const igSessionId = (process.env.IG_SESSION_ID || '').trim();

  let baseContent = '';
  if (b64) {
    baseContent = Buffer.from(b64, 'base64').toString('utf8').trim();
  } else if (raw) {
    baseContent = raw.replace(/\\n/g, '\n').trim();
  }

  const igLine = igSessionId ? buildInstagramSessionCookieLine(igSessionId) : '';
  if (igLine) {
    if (!baseContent) {
      baseContent = `# Netscape HTTP Cookie File\n${igLine}`;
    } else if (!baseContent.includes('\tsessionid\t')) {
      baseContent = `${baseContent}\n${igLine}`;
    }
  }

  if (baseContent) {
    await fs.writeFile(COOKIES_PATH, baseContent + '\n', 'utf8');
    cookiesSource = 'env';
    return;
  }

  cookiesSource = (await hasCookiesFile(COOKIES_PATH)) ? 'upload' : 'none';
}

app.get('/api/cookies/status', requireAuth, async (_req, res) => {
  const configured = await hasCookiesFile(COOKIES_PATH);
  let sizeBytes = 0;
  if (configured) {
    const stat = await fs.stat(COOKIES_PATH);
    sizeBytes = stat.size;
  } else {
    cookiesSource = 'none';
  }
  res.json({ configured, sizeBytes, source: cookiesSource });
});

app.post('/api/cookies', requireAuth, async (req, res) => {
  try {
    const igSessionId = typeof req.body?.igSessionId === 'string' ? req.body.igSessionId.trim() : '';
    let content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';

    if (igSessionId) {
      const igLine = buildInstagramSessionCookieLine(igSessionId);
      if (!igLine) {
        res.status(400).json({ error: 'Informe um sessionid válido do Instagram.' });
        return;
      }
      content = `# Netscape HTTP Cookie File\n${igLine}`;
    }

    if (!content) {
      res.status(400).json({ error: 'Cole o sessionid do Instagram ou o arquivo cookies.txt.' });
      return;
    }
    if (content.length > 1_500_000) {
      res.status(400).json({ error: 'Arquivo cookies.txt muito grande.' });
      return;
    }
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(COOKIES_PATH, content + '\n', 'utf8');
    cookiesSource = 'upload';
    res.json({
      ok: true,
      configured: true,
      source: cookiesSource,
      sizeBytes: Buffer.byteLength(content + '\n', 'utf8')
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/cookies', requireAuth, async (_req, res) => {
  await safeRemove(COOKIES_PATH);
  cookiesSource = 'none';
  res.json({ ok: true, configured: false, source: cookiesSource });
});

async function startServer() {
  await jobStore.init();
  await fs.mkdir(DATA_DIR, { recursive: true });
  await hydrateCookiesFromEnv();

  app.listen(PORT, '0.0.0.0', () => {
    const lanIp = getLocalLanIp();
    console.log('');
    console.log('  MediaDrop rodando!');
    console.log(`  Local:   http://localhost:${PORT}`);
    if (lanIp) {
      console.log(`  Celular: http://${lanIp}:${PORT}`);
    }
    console.log('');
  });
}

startServer().catch((err) => {
  console.error('Falha ao iniciar servidor MediaDrop:', err);
  process.exit(1);
});
