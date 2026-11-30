import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { detectPlatform, sanitizeFilename } from './validator.js';
import { safeRemove } from './jobStore.js';

const YTDLP_BIN = process.env.YTDLP_BIN || 'yt-dlp';
const FFMPEG_BIN = process.env.FFMPEG_BIN || 'ffmpeg';
const FFPROBE_BIN = process.env.FFPROBE_BIN || 'ffprobe';
const DENO_BIN = process.env.DENO_BIN || 'deno';
const PROXY_URL = (process.env.PROXY_URL || '').trim();

const AUDIO_MIME_MAP = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  opus: 'audio/opus',
  ogg: 'audio/ogg',
  webm: 'audio/webm'
};

/**
 * Runs a short command and captures stdout/stderr.
 * @param {string} bin
 * @param {string[]} args
 * @param {number} [timeoutMs=15000]
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
function runCapture(bin, args, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { shell: false, windowsHide: true });
    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore
      }
      reject(new Error(`Tempo limite excedido ao executar ${bin}.`));
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

/**
 * Checks availability and versions of required local media binaries.
 */
export async function checkBinaries() {
  const queryVersion = async (bin, args) => {
    try {
      const res = await runCapture(bin, args, 8000);
      const firstLine = (res.stdout || res.stderr || '').split(/\r?\n/).find((l) => l.trim());
      return { available: res.code === 0, version: firstLine ? firstLine.trim() : 'unknown' };
    } catch (err) {
      return { available: false, version: null, error: err.message };
    }
  };

  const [ytdlp, ffmpeg, ffprobe, deno] = await Promise.all([
    queryVersion(YTDLP_BIN, ['--version']),
    queryVersion(FFMPEG_BIN, ['-version']),
    queryVersion(FFPROBE_BIN, ['-version']),
    queryVersion(DENO_BIN, ['--version'])
  ]);

  return { ytdlp, ffmpeg, ffprobe, deno };
}

/**
 * Checks whether a cookies file exists and is non-empty.
 * @param {string} cookiesPath
 * @returns {Promise<boolean>}
 */
export async function hasCookiesFile(cookiesPath) {
  if (!cookiesPath) return false;
  try {
    const stat = await fs.stat(cookiesPath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

/**
 * Translates common yt-dlp stderr failures into helpful Portuguese messages.
 * @param {string} stderr
 * @returns {string}
 */
function friendlyYtDlpError(stderr) {
  const lower = (stderr || '').toLowerCase();
  if (lower.includes('login required') || lower.includes('cookies') || lower.includes('sign in to confirm')) {
    return 'Este conteúdo exige autenticação/cookies (ex.: Instagram privado ou vídeo com restrição de idade). Importe seu cookies.txt nas configurações.';
  }
  if (lower.includes('private video') || lower.includes('this video is private')) {
    return 'Este vídeo é privado e não pode ser acessado.';
  }
  if (lower.includes('video unavailable') || lower.includes('not available')) {
    return 'Conteúdo indisponível ou removido pela plataforma.';
  }
  if (lower.includes('unsupported url')) {
    return 'Este link não contém uma mídia suportada ou a URL não é reconhecida.';
  }
  if (lower.includes('429') || lower.includes('too many requests')) {
    return 'A plataforma limitou temporariamente as requisições (HTTP 429). Tente novamente em alguns instantes.';
  }
  const lines = (stderr || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('WARNING:'));
  return lines[lines.length - 1] || 'Falha ao processar a mídia com yt-dlp.';
}

/**
 * Probes metadata (title, thumbnail, available resolutions, carousel items) without downloading.
 * @param {string} url
 * @param {string} cookiesPath
 */
export async function probeUrlInfo(url, cookiesPath) {
  const args = [
    '--dump-single-json',
    '--no-warnings',
    '--no-playlist',
    '--skip-download'
  ];

  if (await hasCookiesFile(cookiesPath)) {
    args.push('--cookies', cookiesPath);
  }
  if (PROXY_URL) {
    args.push('--proxy', PROXY_URL);
  }
  args.push('--', url);

  const res = await runCapture(YTDLP_BIN, args, 45000);
  if (res.code !== 0) {
    throw new Error(friendlyYtDlpError(res.stderr));
  }

  let info;
  try {
    info = JSON.parse(res.stdout);
  } catch {
    throw new Error('Não foi possível interpretar os metadados retornados pela plataforma.');
  }

  const platform = detectPlatform(url);
  const isPlaylist = info._type === 'playlist' && Array.isArray(info.entries) && info.entries.length > 0;
  const primary = isPlaylist ? info.entries[0] : info;

  const entries = isPlaylist
    ? info.entries.filter(Boolean).map((entry, idx) => ({
        index: idx + 1,
        title: entry.title || `Item ${idx + 1}`,
        thumbnail: entry.thumbnail || info.thumbnail || null,
        duration: typeof entry.duration === 'number' ? Math.round(entry.duration) : null
      }))
    : [];

  const formatsSource = Array.isArray(primary?.formats) ? primary.formats : [];
  const heightSet = new Set();
  let maxFps = 0;
  let hasVideo = false;

  for (const fmt of formatsSource) {
    if (fmt.vcodec && fmt.vcodec !== 'none') {
      hasVideo = true;
      if (typeof fmt.height === 'number' && fmt.height > 0) {
        heightSet.add(fmt.height);
      }
      if (typeof fmt.fps === 'number' && fmt.fps > maxFps) {
        maxFps = fmt.fps;
      }
    }
  }

  if (!hasVideo && typeof primary?.height === 'number' && primary.height > 0) {
    hasVideo = true;
    heightSet.add(primary.height);
  }
  if (!hasVideo && platform.key !== 'soundcloud') {
    // Some extractors omit formats list in flat mode; allow video mode by default
    hasVideo = primary?.vcodec !== 'none';
  }

  const qualities = Array.from(heightSet).sort((a, b) => b - a);
  const maxHeight = qualities.length > 0 ? qualities[0] : (primary?.height || null);

  return {
    url,
    title: primary?.title || info.title || 'Mídia sem título',
    uploader: primary?.uploader || primary?.channel || info.uploader || info.channel || null,
    duration: typeof primary?.duration === 'number' ? Math.round(primary.duration) : null,
    thumbnail: primary?.thumbnail || info.thumbnail || null,
    platform,
    hasVideo,
    maxHeight,
    maxFps: maxFps > 0 ? Math.round(maxFps) : null,
    qualities,
    isCarousel: isPlaylist && entries.length > 1,
    items: entries
  };
}

/**
 * Inspects a media file's video/audio streams and container metadata using ffprobe.
 * @param {string} filePath
 */
export async function ffprobeFile(filePath) {
  const args = [
    '-v', 'quiet',
    '-print_format', 'json',
    '-show_streams',
    '-show_format',
    filePath
  ];
  const res = await runCapture(FFPROBE_BIN, args, 20000);
  if (res.code !== 0) {
    throw new Error('ffprobe não conseguiu inspecionar o arquivo baixado.');
  }

  const parsed = JSON.parse(res.stdout);
  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const videoStream = streams.find((s) => s.codec_type === 'video') || null;
  const audioStream = streams.find((s) => s.codec_type === 'audio') || null;
  const format = parsed.format || {};

  return {
    vcodec: videoStream ? (videoStream.codec_name || '').toLowerCase() : null,
    pixFmt: videoStream ? (videoStream.pix_fmt || '').toLowerCase() : null,
    width: videoStream?.width ? Number(videoStream.width) : null,
    height: videoStream?.height ? Number(videoStream.height) : null,
    acodec: audioStream ? (audioStream.codec_name || '').toLowerCase() : null,
    duration: format.duration ? Number(format.duration) : null,
    sizeBytes: format.size ? Number(format.size) : null
  };
}

/**
 * Spawns yt-dlp with progress parsing and attaches childProcess to job for cancellation.
 */
function runYtDlpProcess(job, args, jobStore, baseMessage) {
  return new Promise((resolve, reject) => {
    const child = spawn(YTDLP_BIN, args, { shell: false, windowsHide: true });
    job.childProcess = child;

    let stdoutBuffer = '';
    let stderrText = '';

    const handleLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      if (trimmed.startsWith('MDPROG|')) {
        const parts = trimmed.split('|');
        const pctRaw = (parts[1] || '').replace('%', '').trim();
        const speed = (parts[2] || '').trim();
        const eta = (parts[3] || '').trim();
        const pct = Number.parseFloat(pctRaw);
        const validPct = Number.isFinite(pct) ? Math.min(100, Math.max(0, pct)) : job.percent;

        jobStore.updateJob(job.id, {
          status: 'downloading',
          phase: 'downloading',
          percent: validPct,
          speed: speed && speed !== 'NA' ? speed : '',
          eta: eta && eta !== 'NA' ? eta : '',
          message: baseMessage
        });
        jobStore.emitEvent(job.id, 'progress', jobStore.serializeJob(job));
      }
    };

    child.stdout.on('data', (chunk) => {
      stdoutBuffer += chunk.toString('utf8');
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() || '';
      for (const line of lines) handleLine(line);
    });

    child.stderr.on('data', (chunk) => {
      stderrText += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      job.childProcess = null;
      reject(err);
    });

    child.on('close', (code) => {
      job.childProcess = null;
      if (stdoutBuffer) handleLine(stdoutBuffer);
      if (job.cancelled) {
        reject(new Error('Download cancelado.'));
        return;
      }
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(friendlyYtDlpError(stderrText)));
      }
    });
  });
}

/**
 * Spawns FFmpeg with optional `-progress pipe:1` parsing.
 */
function runFfmpegProcess(job, args, durationSec, jobStore, message) {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG_BIN, args, { shell: false, windowsHide: true });
    job.childProcess = child;

    let stdoutBuffer = '';
    let stderrText = '';

    const handleProgressLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      if (trimmed.startsWith('out_time_us=') || trimmed.startsWith('out_time_ms=')) {
        const val = Number.parseInt(trimmed.split('=')[1], 10);
        if (Number.isFinite(val) && durationSec && durationSec > 0) {
          const secondsDone = val / 1_000_000;
          const pct = Math.min(99, Math.max(0, Math.round((secondsDone / durationSec) * 100)));
          jobStore.updateJob(job.id, {
            status: 'processing',
            phase: 'optimizing',
            percent: pct,
            speed: '',
            eta: '',
            message
          });
          jobStore.emitEvent(job.id, 'progress', jobStore.serializeJob(job));
        }
      }
    };

    child.stdout.on('data', (chunk) => {
      stdoutBuffer += chunk.toString('utf8');
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() || '';
      for (const line of lines) handleProgressLine(line);
    });

    child.stderr.on('data', (chunk) => {
      stderrText += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      job.childProcess = null;
      reject(err);
    });

    child.on('close', (code) => {
      job.childProcess = null;
      if (stdoutBuffer) handleProgressLine(stdoutBuffer);
      if (job.cancelled) {
        reject(new Error('Download cancelado.'));
        return;
      }
      if (code === 0) {
        resolve();
      } else {
        const lines = stderrText.split(/\r?\n/).filter((l) => l.trim());
        reject(new Error(lines[lines.length - 1] || 'Erro ao otimizar vídeo com FFmpeg.'));
      }
    });
  });
}

/**
 * Finds the downloaded media file and optional `.info.json` inside job.dir.
 */
async function findDownloadedArtifacts(jobDir) {
  const entries = await fs.readdir(jobDir, { withFileTypes: true });
  let mediaFile = null;
  let infoJsonFile = null;

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const name = entry.name;
    if (name.endsWith('.info.json')) {
      infoJsonFile = path.join(jobDir, name);
    } else if (name.startsWith('media.') && !name.endsWith('.part') && !name.endsWith('.ytdl')) {
      mediaFile = path.join(jobDir, name);
    }
  }

  // Fallback: pick any non-metadata file if yt-dlp named it unexpectedly
  if (!mediaFile) {
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const name = entry.name;
      if (!name.endsWith('.json') && !name.endsWith('.part') && !name.endsWith('.ytdl') && !name.endsWith('.webp') && !name.endsWith('.jpg') && !name.endsWith('.png')) {
        mediaFile = path.join(jobDir, name);
        break;
      }
    }
  }

  let title = null;
  if (infoJsonFile) {
    try {
      const raw = await fs.readFile(infoJsonFile, 'utf8');
      const parsed = JSON.parse(raw);
      title = parsed.title || null;
    } catch {
      // Ignore info json parse errors
    }
  }

  return { mediaFile, title };
}

/**
 * Executes a full download (and optional Camera Roll FFmpeg optimization) job.
 * @param {any} job
 * @param {object} options
 * @param {string} cookiesPath
 * @param {import('./jobStore.js').JobStore} jobStore
 */
export async function runDownloadJob(job, options, cookiesPath, jobStore) {
  const {
    url,
    mode = 'video',
    quality = 'best',
    cameraRollCompat = true,
    audioFormat = 'mp3',
    audioQuality = '320',
    playlistItem = null
  } = options;

  const useCookies = await hasCookiesFile(cookiesPath);
  const outputTemplate = path.join(job.dir, 'media.%(ext)s');

  const commonArgs = [
    '--no-warnings',
    '--newline',
    '--progress-template', 'download:MDPROG|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s',
    '--write-info-json',
    '-o', outputTemplate
  ];

  if (playlistItem && Number.isInteger(Number(playlistItem)) && Number(playlistItem) > 0) {
    commonArgs.push('--playlist-items', String(Number(playlistItem)));
  } else {
    commonArgs.push('--no-playlist');
  }

  if (useCookies) {
    commonArgs.push('--cookies', cookiesPath);
  }
  if (PROXY_URL) {
    commonArgs.push('--proxy', PROXY_URL);
  }

  jobStore.updateJob(job.id, {
    status: 'downloading',
    phase: 'downloading',
    percent: 0,
    message: mode === 'audio' ? 'Baixando faixa de áudio...' : 'Baixando mídia na qualidade selecionada...'
  });
  jobStore.emitEvent(job.id, 'progress', jobStore.serializeJob(job));

  try {
    if (mode === 'audio') {
      const allowedAudioFormats = new Set(['mp3', 'm4a', 'wav', 'opus']);
      const fmt = allowedAudioFormats.has(audioFormat) ? audioFormat : 'mp3';
      const allowedQualities = new Set(['320', '256', '192', '128', '0']);
      const qVal = allowedQualities.has(String(audioQuality)) ? String(audioQuality) : '320';
      const ytAudioQ = qVal === '0' ? '0' : `${qVal}K`;

      const buildAudioArgs = (embedThumb) => {
        const a = [
          ...commonArgs,
          '-f', 'bestaudio/best',
          '-x',
          '--audio-format', fmt,
          '--audio-quality', ytAudioQ,
          '--add-metadata'
        ];
        if (embedThumb && (fmt === 'mp3' || fmt === 'm4a')) {
          a.push('--embed-thumbnail');
        }
        a.push('--', url);
        return a;
      };

      try {
        await runYtDlpProcess(job, buildAudioArgs(true), jobStore, 'Baixando e convertendo áudio...');
      } catch (err) {
        if (job.cancelled) throw err;
        // Retry once without --embed-thumbnail if thumbnail embedding caused an error
        if (fmt === 'mp3' || fmt === 'm4a') {
          await runYtDlpProcess(job, buildAudioArgs(false), jobStore, 'Baixando e convertendo áudio...');
        } else {
          throw err;
        }
      }

      if (job.cancelled) return;

      const { mediaFile, title } = await findDownloadedArtifacts(job.dir);
      if (!mediaFile) {
        throw new Error('Arquivo de áudio não encontrado após o download.');
      }

      const probe = await ffprobeFile(mediaFile);
      const stat = await fs.stat(mediaFile);
      const ext = path.extname(mediaFile).replace('.', '').toLowerCase() || fmt;
      const cleanStem = sanitizeFilename(title, 'audio');
      const downloadName = `${cleanStem}.${ext}`;

      const result = {
        filePath: mediaFile,
        downloadName,
        mimeType: AUDIO_MIME_MAP[ext] || 'application/octet-stream',
        sizeBytes: stat.size,
        width: null,
        height: null,
        vcodec: null,
        acodec: probe.acodec || ext,
        duration: probe.duration ? Math.round(probe.duration) : null,
        cameraRollReady: false
      };

      jobStore.updateJob(job.id, {
        status: 'done',
        phase: 'done',
        percent: 100,
        speed: '',
        eta: '',
        message: 'Áudio pronto para baixar!',
        result
      });
      jobStore.emitEvent(job.id, 'done', jobStore.serializeJob(job));
      return;
    }

    // Video mode
    const numericHeight = quality !== 'best' ? Number.parseInt(String(quality), 10) : null;
    const hasExplicitHeight = Boolean(numericHeight && Number.isFinite(numericHeight) && numericHeight > 0);

    let formatSelector;
    if (cameraRollCompat) {
      if (hasExplicitHeight) {
        const q = numericHeight;
        if (q >= 1440) {
          formatSelector =
            `bestvideo[height=${q}][vcodec^=avc1]+bestaudio[acodec^=mp4a]/` +
            `bestvideo[height=${q}][vcodec^=hvc1]+bestaudio[acodec^=mp4a]/` +
            `bestvideo[height=${q}][vcodec^=hev1]+bestaudio[acodec^=mp4a]/` +
            `bestvideo[height=${q}][vcodec^=avc1]+bestaudio/` +
            `bestvideo[height=${q}][vcodec^=hvc1]+bestaudio/` +
            `bestvideo[height<=${q}]+bestaudio/best[height<=${q}]/best`;
        } else {
          formatSelector =
            `bestvideo[height<=${q}][vcodec^=avc1]+bestaudio[acodec^=mp4a]/` +
            `bestvideo[height<=${q}][vcodec^=hvc1]+bestaudio[acodec^=mp4a]/` +
            `bestvideo[height<=${q}][vcodec^=avc1]+bestaudio/` +
            `best[height<=${q}][ext=mp4]/` +
            `bestvideo[height<=${q}]+bestaudio/best[height<=${q}]/best`;
        }
      } else {
        formatSelector =
          'bestvideo[vcodec^=avc1]+bestaudio[acodec^=mp4a]/' +
          'bestvideo[vcodec^=hvc1]+bestaudio[acodec^=mp4a]/' +
          'bestvideo[vcodec^=hev1]+bestaudio[acodec^=mp4a]/' +
          'bestvideo[vcodec^=avc1]+bestaudio/' +
          'bestvideo[vcodec^=hvc1]+bestaudio/' +
          'best[ext=mp4]/bestvideo+bestaudio/best';
      }
    } else {
      formatSelector = hasExplicitHeight
        ? `bestvideo[height<=${numericHeight}]+bestaudio/best[height<=${numericHeight}]/best`
        : 'bestvideo+bestaudio/best';
    }

    const videoArgs = [...commonArgs, '-f', formatSelector];
    if (cameraRollCompat) {
      videoArgs.push('-S', 'res,fps,vcodec:h264,acodec:aac,ext:mp4:m4a');
    }
    videoArgs.push('--merge-output-format', 'mp4', '--', url);

    await runYtDlpProcess(job, videoArgs, jobStore, 'Baixando vídeo...');
    if (job.cancelled) return;

    const { mediaFile, title } = await findDownloadedArtifacts(job.dir);
    if (!mediaFile) {
      throw new Error('Arquivo de vídeo não encontrado após o download.');
    }

    let finalPath = mediaFile;
    let probe = await ffprobeFile(mediaFile);
    let cameraRollReady = false;

    const isYuv420p = !probe.pixFmt || probe.pixFmt === 'yuv420p' || probe.pixFmt === 'yuvj420p';
    const isH264 = probe.vcodec === 'h264';
    const isHevc = probe.vcodec === 'hevc' || probe.vcodec === 'h265';
    const isNativeVideoCompat = (isH264 && isYuv420p) || (isHevc && (isYuv420p || probe.pixFmt === 'yuv420p10le'));
    const isAacOrNone = !probe.acodec || probe.acodec === 'aac';

    if (cameraRollCompat) {
      const optimizedPath = path.join(job.dir, 'final.mp4');

      if (isNativeVideoCompat && isAacOrNone) {
        jobStore.updateJob(job.id, {
          status: 'processing',
          phase: 'optimizing',
          percent: 50,
          speed: '',
          eta: '',
          message: 'Finalizando contêiner MP4 (sem perda de qualidade)...'
        });
        jobStore.emitEvent(job.id, 'progress', jobStore.serializeJob(job));

        const remuxArgs = ['-y', '-i', mediaFile, '-c', 'copy'];
        if (isHevc) remuxArgs.push('-tag:v', 'hvc1');
        remuxArgs.push('-movflags', '+faststart', optimizedPath);

        await runFfmpegProcess(job, remuxArgs, probe.duration, jobStore, 'Finalizando MP4...');
        cameraRollReady = true;
      } else if (isNativeVideoCompat) {
        jobStore.updateJob(job.id, {
          status: 'processing',
          phase: 'optimizing',
          percent: 30,
          speed: '',
          eta: '',
          message: 'Convertendo faixa de áudio para AAC (vídeo intacto)...'
        });
        jobStore.emitEvent(job.id, 'progress', jobStore.serializeJob(job));

        const audioFixArgs = ['-y', '-i', mediaFile, '-c:v', 'copy'];
        if (isHevc) audioFixArgs.push('-tag:v', 'hvc1');
        audioFixArgs.push(
          '-c:a', 'aac',
          '-b:a', '192k',
          '-movflags', '+faststart',
          '-progress', 'pipe:1',
          '-nostats',
          optimizedPath
        );

        await runFfmpegProcess(job, audioFixArgs, probe.duration, jobStore, 'Convertendo áudio para AAC...');
        cameraRollReady = true;
      } else {
        jobStore.updateJob(job.id, {
          status: 'processing',
          phase: 'optimizing',
          percent: 5,
          speed: '',
          eta: '',
          message: 'Otimizando vídeo para H.264 + AAC na resolução original (Rolo da Câmera)...'
        });
        jobStore.emitEvent(job.id, 'progress', jobStore.serializeJob(job));

        const transcodeArgs = [
          '-y',
          '-i', mediaFile,
          '-c:v', 'libx264',
          '-preset', 'ultrafast',
          '-crf', '21',
          '-threads', '2',
          '-pix_fmt', 'yuv420p',
          '-c:a', 'aac',
          '-b:a', '192k',
          '-movflags', '+faststart',
          '-progress', 'pipe:1',
          '-nostats',
          optimizedPath
        ];

        await runFfmpegProcess(
          job,
          transcodeArgs,
          probe.duration,
          jobStore,
          'Otimizando vídeo H.264 na resolução original...'
        );
        cameraRollReady = true;
      }

      if (job.cancelled) return;

      finalPath = optimizedPath;
      probe = await ffprobeFile(finalPath);
      if (mediaFile !== finalPath) {
        await safeRemove(mediaFile);
      }
    } else {
      cameraRollReady = (isH264 || isHevc) && isYuv420p && isAacOrNone;
    }

    const stat = await fs.stat(finalPath);
    const cleanStem = sanitizeFilename(title, 'video');
    const resSuffix = probe.height ? `_${probe.height}p` : '';
    const ext = path.extname(finalPath).replace('.', '').toLowerCase() || 'mp4';
    const downloadName = `${cleanStem}${resSuffix}.${ext}`;

    const result = {
      filePath: finalPath,
      downloadName,
      mimeType: ext === 'mp4' ? 'video/mp4' : 'application/octet-stream',
      sizeBytes: stat.size,
      width: probe.width,
      height: probe.height,
      vcodec: probe.vcodec,
      acodec: probe.acodec,
      duration: probe.duration ? Math.round(probe.duration) : null,
      cameraRollReady
    };

    jobStore.updateJob(job.id, {
      status: 'done',
      phase: 'done',
      percent: 100,
      speed: '',
      eta: '',
      message: 'Pronto para salvar!',
      result
    });
    jobStore.emitEvent(job.id, 'done', jobStore.serializeJob(job));
  } catch (err) {
    if (job.cancelled) return;
    jobStore.updateJob(job.id, {
      status: 'error',
      phase: 'error',
      speed: '',
      eta: '',
      message: err.message || 'Erro inesperado durante o download.',
      error: err.message || 'Erro inesperado durante o download.'
    });
    jobStore.emitEvent(job.id, 'failed', jobStore.serializeJob(job));
    await safeRemove(job.dir);
  }
}
