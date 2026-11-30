const HISTORY_KEY = 'mediadrop_history_v1';
const PIN_STORAGE_KEY = 'mediadrop_pin_v1';
const MAX_SHARE_PRELOAD_BYTES = 250 * 1024 * 1024; // 250 MB safe browser memory threshold

const els = {
  urlForm: document.getElementById('urlForm'),
  urlInput: document.getElementById('urlInput'),
  btnClearUrl: document.getElementById('btnClearUrl'),
  btnPaste: document.getElementById('btnPaste'),
  btnAnalyze: document.getElementById('btnAnalyze'),
  errorBanner: document.getElementById('errorBanner'),

  mediaCard: document.getElementById('mediaCard'),
  mediaThumb: document.getElementById('mediaThumb'),
  mediaDuration: document.getElementById('mediaDuration'),
  platformBadge: document.getElementById('platformBadge'),
  maxResBadge: document.getElementById('maxResBadge'),
  mediaTitle: document.getElementById('mediaTitle'),
  mediaAuthor: document.getElementById('mediaAuthor'),
  carouselSection: document.getElementById('carouselSection'),
  carouselSelect: document.getElementById('carouselSelect'),

  tabVideo: document.getElementById('tabVideo'),
  tabAudio: document.getElementById('tabAudio'),
  videoOptions: document.getElementById('videoOptions'),
  audioOptions: document.getElementById('audioOptions'),
  videoQuality: document.getElementById('videoQuality'),
  cameraRollToggle: document.getElementById('cameraRollToggle'),
  audioFormat: document.getElementById('audioFormat'),
  audioQuality: document.getElementById('audioQuality'),
  audioBitrateField: document.getElementById('audioBitrateField'),
  btnStartDownload: document.getElementById('btnStartDownload'),

  progressCard: document.getElementById('progressCard'),
  progressPhaseBadge: document.getElementById('progressPhaseBadge'),
  progressMessage: document.getElementById('progressMessage'),
  progressPercent: document.getElementById('progressPercent'),
  progressBar: document.getElementById('progressBar'),
  progressStats: document.getElementById('progressStats'),
  btnCancelJob: document.getElementById('btnCancelJob'),

  resultCard: document.getElementById('resultCard'),
  resultBadges: document.getElementById('resultBadges'),
  resultFilename: document.getElementById('resultFilename'),
  resultPreviewContainer: document.getElementById('resultPreviewContainer'),
  shareHintBanner: document.getElementById('shareHintBanner'),
  btnSaveCameraRoll: document.getElementById('btnSaveCameraRoll'),
  btnSaveCameraRollText: document.getElementById('btnSaveCameraRollText'),
  btnDirectDownload: document.getElementById('btnDirectDownload'),
  btnNewDownload: document.getElementById('btnNewDownload'),

  historyCard: document.getElementById('historyCard'),
  historyList: document.getElementById('historyList'),
  btnClearHistory: document.getElementById('btnClearHistory'),

  btnInstallApp: document.getElementById('btnInstallApp'),
  btnSettingsMenu: document.getElementById('btnSettingsMenu'),
  settingsModal: document.getElementById('settingsModal'),
  btnOpenMobileFromSettings: document.getElementById('btnOpenMobileFromSettings'),
  btnOpenCookiesFromSettings: document.getElementById('btnOpenCookiesFromSettings'),
  settingsCookiesBadge: document.getElementById('settingsCookiesBadge'),

  galleryCard: document.getElementById('galleryCard'),
  galleryPlatformBadge: document.getElementById('galleryPlatformBadge'),
  galleryCountBadge: document.getElementById('galleryCountBadge'),
  galleryTitle: document.getElementById('galleryTitle'),
  galleryAuthor: document.getElementById('galleryAuthor'),
  btnToggleSelectAll: document.getElementById('btnToggleSelectAll'),
  galleryGrid: document.getElementById('galleryGrid'),
  galleryHintBanner: document.getElementById('galleryHintBanner'),
  btnSaveGalleryCameraRoll: document.getElementById('btnSaveGalleryCameraRoll'),
  btnSaveGalleryCameraRollText: document.getElementById('btnSaveGalleryCameraRollText'),
  btnDownloadGallery: document.getElementById('btnDownloadGallery'),
  btnDownloadGalleryText: document.getElementById('btnDownloadGalleryText'),
  btnNewGalleryDownload: document.getElementById('btnNewGalleryDownload'),

  mobileModal: document.getElementById('mobileModal'),
  installGuideSection: document.getElementById('installGuideSection'),
  qrContainer: document.getElementById('qrContainer'),
  lanUrlText: document.getElementById('lanUrlText'),
  shortcutUrlSample: document.getElementById('shortcutUrlSample'),
  btnCopyLanUrl: document.getElementById('btnCopyLanUrl'),

  cookiesModal: document.getElementById('cookiesModal'),
  cookiesDot: document.getElementById('cookiesDot'),
  cookiesStatusBox: document.getElementById('cookiesStatusBox'),
  igSessionInput: document.getElementById('igSessionInput'),
  btnSaveIgSession: document.getElementById('btnSaveIgSession'),
  cookiesFileInput: document.getElementById('cookiesFileInput'),
  cookiesTextarea: document.getElementById('cookiesTextarea'),
  btnCopyCookiesB64: document.getElementById('btnCopyCookiesB64'),
  btnSaveCookies: document.getElementById('btnSaveCookies'),
  btnDeleteCookies: document.getElementById('btnDeleteCookies'),

  pinModal: document.getElementById('pinModal'),
  pinForm: document.getElementById('pinForm'),
  pinInput: document.getElementById('pinInput'),
  pinError: document.getElementById('pinError'),
  btnUnlockPin: document.getElementById('btnUnlockPin')
};

const MAX_GALLERY_SHARE_ITEMS = 15;
const MAX_GALLERY_SHARE_BYTES = 150 * 1024 * 1024;

const state = {
  info: null,
  mode: 'video',
  activeJobId: null,
  eventSource: null,
  pollTimer: null,
  preparedShareFile: null,
  galleryItems: [],
  selectedGalleryIndices: new Set(),
  galleryShareFiles: new Map(),
  deferredInstallPrompt: null,
  pendingSharedUrl: null,
  pinProtected: false
};

function getStoredPin() {
  try {
    return localStorage.getItem(PIN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

function setStoredPin(pin) {
  try {
    if (pin) localStorage.setItem(PIN_STORAGE_KEY, pin);
    else localStorage.removeItem(PIN_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

function withPinQuery(url) {
  const pin = getStoredPin();
  if (!pin) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}pin=${encodeURIComponent(pin)}`;
}

async function apiFetch(url, options = {}) {
  const headers = new Headers(options.headers || {});
  const pin = getStoredPin();
  if (pin) {
    headers.set('x-access-pin', pin);
  }
  const resp = await fetch(url, { ...options, headers });
  if (resp.status === 401 && url !== '/api/auth/verify') {
    setStoredPin('');
    openModal(els.pinModal);
    els.pinInput.focus();
  }
  return resp;
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

function showError(msg) {
  if (!msg) {
    els.errorBanner.classList.add('hidden');
    els.errorBanner.innerHTML = '';
    return;
  }
  els.errorBanner.innerHTML = '';
  const textNode = document.createElement('div');
  textNode.textContent = msg;
  els.errorBanner.appendChild(textNode);

  if (msg.toLowerCase().includes('cookies')) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-secondary';
    btn.textContent = 'Configurar Cookies';
    btn.addEventListener('click', openCookiesModal);
    els.errorBanner.appendChild(btn);
  }

  els.errorBanner.classList.remove('hidden');
}

function formatDuration(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(val >= 10 || idx === 0 ? 1 : 2)} ${units[idx]}`;
}

function setMode(mode) {
  state.mode = mode === 'audio' ? 'audio' : 'video';
  const isVideo = state.mode === 'video';
  els.tabVideo.classList.toggle('active', isVideo);
  els.tabVideo.setAttribute('aria-selected', String(isVideo));
  els.tabAudio.classList.toggle('active', !isVideo);
  els.tabAudio.setAttribute('aria-selected', String(!isVideo));
  els.videoOptions.classList.toggle('hidden', !isVideo);
  els.audioOptions.classList.toggle('hidden', isVideo);
}

function updateClearButton() {
  els.btnClearUrl.classList.toggle('hidden', !els.urlInput.value.trim());
}

function setAnalyzing(loading) {
  els.btnAnalyze.disabled = loading;
  els.btnAnalyze.querySelector('.btn-label').textContent = loading ? 'Analisando mídia...' : 'Analisar Link';
}

function closeEventStream() {
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

function loadHistory() {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveHistoryItem(info) {
  const list = loadHistory().filter((item) => item.url !== info.url);
  list.unshift({
    url: info.url,
    title: info.title,
    platformLabel: info.platform?.label || 'Mídia',
    maxHeight: info.maxHeight || null
  });
  localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 8)));
  renderHistory();
}

function renderHistory() {
  const list = loadHistory();
  if (!list.length) {
    els.historyCard.classList.add('hidden');
    return;
  }
  els.historyCard.classList.remove('hidden');
  els.historyList.innerHTML = '';

  for (const item of list) {
    const li = document.createElement('li');
    li.className = 'history-item';

    const titleSpan = document.createElement('span');
    titleSpan.className = 'history-item-title';
    titleSpan.textContent = item.title || item.url;

    const metaSpan = document.createElement('span');
    metaSpan.className = 'history-item-meta';
    metaSpan.textContent = item.maxHeight ? `${item.platformLabel} • ${item.maxHeight}p` : item.platformLabel;

    li.appendChild(titleSpan);
    li.appendChild(metaSpan);
    li.addEventListener('click', () => {
      els.urlInput.value = item.url;
      updateClearButton();
      analyzeUrl(item.url);
    });
    els.historyList.appendChild(li);
  }
}

async function analyzeUrl(urlToCheck) {
  const url = (urlToCheck ?? els.urlInput.value).trim();
  if (!url) {
    showError('Cole um link válido antes de analisar.');
    return;
  }

  showError('');
  closeEventStream();
  els.progressCard.classList.add('hidden');
  els.resultCard.classList.add('hidden');
  els.galleryCard.classList.add('hidden');
  setAnalyzing(true);

  try {
    const resp = await apiFetch('/api/info', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url })
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error || 'Não foi possível analisar este link.');
    }

    state.info = data;
    if (data.hasImages && Array.isArray(data.galleryItems) && data.galleryItems.length > 0) {
      els.mediaCard.classList.add('hidden');
      renderGalleryInfo(data);
    } else {
      els.galleryCard.classList.add('hidden');
      renderMediaInfo(data);
    }
    saveHistoryItem(data);
  } catch (err) {
    els.mediaCard.classList.add('hidden');
    els.galleryCard.classList.add('hidden');
    showError(err.message);
  } finally {
    setAnalyzing(false);
  }
}

function updateGalleryButtonsState() {
  const total = state.galleryItems.length;
  const selected = state.selectedGalleryIndices.size;
  const allSelected = selected === total && total > 0;
  els.btnToggleSelectAll.textContent = allSelected ? 'Desmarcar todas' : 'Selecionar todas';

  els.btnDownloadGallery.disabled = selected === 0;
  els.btnDownloadGalleryText.textContent =
    total === 1
      ? 'Baixar Imagem'
      : selected === 0
        ? 'Selecione pelo menos 1 item'
        : `Baixar ${selected} ${selected === 1 ? 'Item' : 'Itens'}`;

  const readyFiles = [];
  for (const item of state.galleryItems) {
    if (state.selectedGalleryIndices.has(item.index) && state.galleryShareFiles.has(item.index)) {
      readyFiles.push(state.galleryShareFiles.get(item.index));
    }
  }

  if (readyFiles.length > 0 && readyFiles.length === selected) {
    els.btnSaveGalleryCameraRoll.disabled = false;
    els.btnSaveGalleryCameraRollText.textContent =
      selected === 1
        ? 'Salvar Imagem no Rolo da Câmera'
        : `Salvar ${selected} Itens no Rolo da Câmera`;
  } else if (selected === 0) {
    els.btnSaveGalleryCameraRoll.disabled = true;
    els.btnSaveGalleryCameraRollText.textContent = 'Selecione pelo menos 1 item';
  }
}

async function renderGalleryInfo(info) {
  els.galleryCard.classList.remove('hidden');
  els.galleryHintBanner.classList.add('hidden');
  els.galleryHintBanner.innerHTML = '';
  els.btnSaveGalleryCameraRoll.classList.add('hidden');

  const items = info.galleryItems || [];
  state.galleryItems = items;
  state.selectedGalleryIndices = new Set(items.map((i) => i.index));
  state.galleryShareFiles = new Map();

  els.galleryPlatformBadge.textContent = info.platform?.label || 'Mídia';
  els.galleryPlatformBadge.style.borderColor = info.platform?.color || 'rgba(255,255,255,0.2)';

  const photoCount = items.filter((i) => i.type === 'image').length;
  const videoCount = items.filter((i) => i.type === 'video').length;
  const countParts = [];
  if (photoCount > 0) countParts.push(`${photoCount} ${photoCount === 1 ? 'foto' : 'fotos'}`);
  if (videoCount > 0) countParts.push(`${videoCount} ${videoCount === 1 ? 'vídeo' : 'vídeos'}`);
  els.galleryCountBadge.textContent = countParts.join(' • ') || `${items.length} itens`;

  els.galleryTitle.textContent = info.title || 'Postagem';
  els.galleryAuthor.textContent = info.uploader || info.url;

  els.btnToggleSelectAll.classList.toggle('hidden', items.length <= 1);
  els.galleryGrid.classList.toggle('single', items.length === 1);
  els.galleryGrid.innerHTML = '';

  for (const item of items) {
    const card = document.createElement('div');
    card.className = 'gallery-item selected';
    card.dataset.index = String(item.index);

    const mediaBox = document.createElement('div');
    mediaBox.className = 'gallery-item-media';

    const img = document.createElement('img');
    img.src = withPinQuery(item.thumbUrl);
    img.alt = `Item ${item.index}`;
    img.loading = 'lazy';
    mediaBox.appendChild(img);

    if (items.length > 1) {
      const check = document.createElement('span');
      check.className = 'gallery-check';
      check.textContent = '✓';
      mediaBox.appendChild(check);
    }

    const typePill = document.createElement('span');
    typePill.className = 'gallery-type-pill';
    const resText = item.width && item.height ? ` • ${item.width}×${item.height}` : '';
    typePill.textContent = `${item.type === 'video' ? 'VÍDEO' : 'FOTO'}${resText}`;
    mediaBox.appendChild(typePill);

    const footer = document.createElement('div');
    footer.className = 'gallery-item-footer';
    const idxLabel = document.createElement('span');
    idxLabel.textContent = items.length > 1 ? `#${item.index}` : 'Original';

    const dlLink = document.createElement('a');
    dlLink.className = 'gallery-item-dl';
    dlLink.href = withPinQuery(item.fileUrl);
    dlLink.setAttribute('download', item.filename);
    dlLink.textContent = 'Baixar';
    dlLink.addEventListener('click', (e) => e.stopPropagation());

    footer.appendChild(idxLabel);
    footer.appendChild(dlLink);

    card.appendChild(mediaBox);
    card.appendChild(footer);

    if (items.length > 1) {
      card.addEventListener('click', () => {
        if (state.selectedGalleryIndices.has(item.index)) {
          state.selectedGalleryIndices.delete(item.index);
          card.classList.remove('selected');
        } else {
          state.selectedGalleryIndices.add(item.index);
          card.classList.add('selected');
        }
        updateGalleryButtonsState();
      });
    }

    els.galleryGrid.appendChild(card);
  }

  updateGalleryButtonsState();

  const hasWebShare = typeof navigator.share === 'function' && typeof navigator.canShare === 'function';
  if (window.isSecureContext && hasWebShare && items.length <= MAX_GALLERY_SHARE_ITEMS) {
    els.btnSaveGalleryCameraRoll.classList.remove('hidden');
    els.btnSaveGalleryCameraRoll.disabled = true;
    els.btnSaveGalleryCameraRollText.textContent = 'Preparando para Rolo da Câmera...';

    try {
      let totalBytes = 0;
      const loadedEntries = await Promise.all(
        items.map(async (item) => {
          const r = await fetch(withPinQuery(item.fileUrl));
          if (!r.ok) throw new Error('Falha ao preparar item.');
          const blob = await r.blob();
          totalBytes += blob.size;
          const fallbackType = item.type === 'video' ? 'video/mp4' : 'image/jpeg';
          const file = new File([blob], item.filename, { type: blob.type || fallbackType });
          return [item.index, file];
        })
      );

      if (totalBytes <= MAX_GALLERY_SHARE_BYTES) {
        const filesArr = loadedEntries.map(([, f]) => f);
        if (navigator.canShare({ files: filesArr })) {
          for (const [idx, file] of loadedEntries) {
            state.galleryShareFiles.set(idx, file);
          }
          updateGalleryButtonsState();
        } else {
          els.btnSaveGalleryCameraRoll.classList.add('hidden');
        }
      } else {
        els.btnSaveGalleryCameraRoll.classList.add('hidden');
        els.galleryHintBanner.textContent =
          'Carrossel muito grande para compartilhamento único: use "Baixar" abaixo.';
        els.galleryHintBanner.classList.remove('hidden');
      }
    } catch {
      els.btnSaveGalleryCameraRoll.classList.add('hidden');
    }
  } else if (!window.isSecureContext) {
    els.galleryHintBanner.innerHTML =
      'Você está em HTTP local. Use <strong>Baixar</strong> abaixo ou acesse pelo link HTTPS para salvar em 1 toque no Rolo da Câmera.';
    els.galleryHintBanner.classList.remove('hidden');
  }
}

// Synchronous navigator.share call for iOS Safari Camera Roll
function handleSaveGalleryToCameraRollClick() {
  const files = [];
  for (const item of state.galleryItems) {
    if (state.selectedGalleryIndices.has(item.index) && state.galleryShareFiles.has(item.index)) {
      files.push(state.galleryShareFiles.get(item.index));
    }
  }
  if (!files.length) return;
  try {
    navigator
      .share({ files, title: state.info?.title || 'MediaDrop' })
      .catch((err) => {
        if (err && err.name !== 'AbortError') {
          showError(`Não foi possível abrir o menu Compartilhar (${err.message}). Use "Baixar".`);
        }
      });
  } catch (err) {
    showError(`Navegador não permitiu compartilhamento direto (${err.message}). Use "Baixar".`);
  }
}

function handleDownloadGalleryClick() {
  const selected = state.galleryItems.filter((i) => state.selectedGalleryIndices.has(i.index));
  selected.forEach((item, idx) => {
    setTimeout(() => {
      const a = document.createElement('a');
      a.href = withPinQuery(item.fileUrl);
      a.download = item.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }, idx * 250);
  });
}

function renderMediaInfo(info) {
  els.mediaCard.classList.remove('hidden');

  if (info.thumbnail) {
    els.mediaThumb.src = info.thumbnail;
    els.mediaThumb.classList.remove('hidden');
  } else {
    els.mediaThumb.removeAttribute('src');
  }

  const dur = formatDuration(info.duration);
  if (dur) {
    els.mediaDuration.textContent = dur;
    els.mediaDuration.classList.remove('hidden');
  } else {
    els.mediaDuration.classList.add('hidden');
  }

  els.platformBadge.textContent = info.platform?.label || 'Mídia';
  els.platformBadge.style.borderColor = info.platform?.color || 'rgba(255,255,255,0.2)';

  if (info.maxHeight) {
    const fpsText = info.maxFps && info.maxFps > 30 ? ` ${info.maxFps}fps` : '';
    els.maxResBadge.textContent = `Original até ${info.maxHeight}p${fpsText}`;
    els.maxResBadge.classList.remove('hidden');
  } else {
    els.maxResBadge.classList.add('hidden');
  }

  els.mediaTitle.textContent = info.title;
  els.mediaAuthor.textContent = info.uploader || info.url;

  // Carousel items
  if (info.isCarousel && Array.isArray(info.items) && info.items.length > 1) {
    els.carouselSection.classList.remove('hidden');
    els.carouselSelect.innerHTML = '';
    for (const item of info.items) {
      const opt = document.createElement('option');
      opt.value = String(item.index);
      opt.textContent = `#${item.index} — ${item.title}`;
      els.carouselSelect.appendChild(opt);
    }
  } else {
    els.carouselSection.classList.add('hidden');
    els.carouselSelect.innerHTML = '';
  }

  // Quality options
  els.videoQuality.innerHTML = '';
  const bestOpt = document.createElement('option');
  bestOpt.value = 'best';
  bestOpt.textContent = info.maxHeight
    ? `Original (Máxima — ${info.maxHeight}p)`
    : 'Original (Máxima disponível)';
  els.videoQuality.appendChild(bestOpt);

  if (Array.isArray(info.qualities)) {
    for (const h of info.qualities) {
      const opt = document.createElement('option');
      opt.value = String(h);
      const label = h >= 2160 ? `${h}p (4K)` : h >= 1440 ? `${h}p (2K)` : h === 1080 ? '1080p (Full HD)' : `${h}p`;
      opt.textContent = label;
      els.videoQuality.appendChild(opt);
    }
  }

  if (!info.hasVideo) {
    setMode('audio');
  } else {
    setMode('video');
  }
}

async function startDownload() {
  if (!state.info?.url) return;
  showError('');
  closeEventStream();
  state.preparedShareFile = null;

  els.btnStartDownload.disabled = true;
  els.resultCard.classList.add('hidden');
  els.progressCard.classList.remove('hidden');
  updateProgressUI({
    phase: 'queued',
    percent: 0,
    speed: '',
    eta: '',
    message: 'Iniciando tarefa no servidor...'
  });

  const payload = {
    url: state.info.url,
    mode: state.mode,
    quality: els.videoQuality.value,
    cameraRollCompat: els.cameraRollToggle.checked,
    audioFormat: els.audioFormat.value,
    audioQuality: els.audioQuality.value,
    playlistItem: !els.carouselSection.classList.contains('hidden') ? Number(els.carouselSelect.value) : null
  };

  try {
    const resp = await apiFetch('/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error || 'Erro ao iniciar download.');
    }

    state.activeJobId = data.jobId;
    subscribeToJob(data.jobId);
  } catch (err) {
    els.progressCard.classList.add('hidden');
    els.btnStartDownload.disabled = false;
    showError(err.message);
  }
}

function updateProgressUI(job) {
  const pct = Math.round(job.percent || 0);
  const phaseLabel =
    job.phase === 'optimizing'
      ? 'Otimizando FFmpeg'
      : job.phase === 'downloading'
        ? 'Baixando'
        : 'Preparando';

  els.progressPhaseBadge.textContent = phaseLabel;
  els.progressMessage.textContent = job.message || 'Processando...';
  els.progressPercent.textContent = `${pct}%`;
  els.progressBar.style.width = `${pct}%`;

  const statsParts = [];
  if (job.speed) statsParts.push(`Velocidade: ${job.speed}`);
  if (job.eta) statsParts.push(`Restante: ${job.eta}`);
  els.progressStats.textContent = statsParts.join(' • ') || 'Processando mídia...';
}

function subscribeToJob(jobId) {
  const es = new EventSource(withPinQuery(`/api/jobs/${jobId}/events`));
  state.eventSource = es;

  es.addEventListener('progress', (ev) => {
    const job = JSON.parse(ev.data);
    updateProgressUI(job);
  });

  es.addEventListener('done', (ev) => {
    const job = JSON.parse(ev.data);
    closeEventStream();
    els.progressCard.classList.add('hidden');
    els.btnStartDownload.disabled = false;
    renderResult(job);
  });

  es.addEventListener('failed', (ev) => {
    const job = JSON.parse(ev.data);
    closeEventStream();
    els.progressCard.classList.add('hidden');
    els.btnStartDownload.disabled = false;
    showError(job.error || 'Falha durante o download.');
  });

  es.addEventListener('cancelled', () => {
    closeEventStream();
    els.progressCard.classList.add('hidden');
    els.btnStartDownload.disabled = false;
  });

  es.onerror = () => {
    // Fallback to short polling if SSE drops on mobile backgrounding
    if (state.pollTimer || !state.activeJobId) return;
    state.pollTimer = setInterval(async () => {
      try {
        const res = await apiFetch(`/api/jobs/${jobId}`);
        if (!res.ok) return;
        const job = await res.json();
        updateProgressUI(job);
        if (job.status === 'done') {
          closeEventStream();
          els.progressCard.classList.add('hidden');
          els.btnStartDownload.disabled = false;
          renderResult(job);
        } else if (job.status === 'error' || job.status === 'cancelled') {
          closeEventStream();
          els.progressCard.classList.add('hidden');
          els.btnStartDownload.disabled = false;
          if (job.error) showError(job.error);
        }
      } catch {
        // Retry on next tick
      }
    }, 1500);
  };
}

async function cancelActiveJob() {
  if (!state.activeJobId) return;
  try {
    await apiFetch(`/api/jobs/${state.activeJobId}/cancel`, { method: 'POST' });
  } catch {
    // Ignore
  }
  closeEventStream();
  els.progressCard.classList.add('hidden');
  els.btnStartDownload.disabled = false;
}

function addTechBadge(text, isSuccess = false) {
  const span = document.createElement('span');
  span.className = isSuccess ? 'tech-badge success' : 'tech-badge';
  span.textContent = text;
  els.resultBadges.appendChild(span);
}

async function renderResult(job) {
  const result = job.result;
  if (!result) return;

  els.resultCard.classList.remove('hidden');
  els.resultBadges.innerHTML = '';
  els.shareHintBanner.classList.add('hidden');
  els.shareHintBanner.innerHTML = '';
  els.btnSaveCameraRoll.classList.add('hidden');
  state.preparedShareFile = null;

  if (result.width && result.height) {
    addTechBadge(`${result.width}×${result.height}`);
  }
  if (result.vcodec || result.acodec) {
    const codecs = [result.vcodec, result.acodec].filter(Boolean).join(' + ').toUpperCase();
    addTechBadge(codecs);
  }
  addTechBadge(formatBytes(result.sizeBytes));
  if (result.cameraRollReady) {
    addTechBadge('Pronto para Rolo da Câmera', true);
  }

  els.resultFilename.textContent = result.downloadName;

  const fileUrl = withPinQuery(`/api/jobs/${job.id}/file`);
  const inlineUrl = withPinQuery(`/api/jobs/${job.id}/file?inline=1`);

  els.btnDirectDownload.href = fileUrl;
  els.btnDirectDownload.setAttribute('download', result.downloadName);

  // Preview player
  els.resultPreviewContainer.innerHTML = '';
  if (result.mimeType?.startsWith('video/')) {
    const video = document.createElement('video');
    video.controls = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.src = inlineUrl;
    els.resultPreviewContainer.appendChild(video);
  } else {
    const audio = document.createElement('audio');
    audio.controls = true;
    audio.preload = 'metadata';
    audio.src = inlineUrl;
    els.resultPreviewContainer.appendChild(audio);
  }

  // Camera Roll Web Share preparation (preloaded so navigator.share runs synchronously on tap!)
  const hasWebShare = typeof navigator.share === 'function' && typeof navigator.canShare === 'function';
  if (result.cameraRollReady && window.isSecureContext && hasWebShare) {
    if (result.sizeBytes <= MAX_SHARE_PRELOAD_BYTES) {
      els.btnSaveCameraRoll.classList.remove('hidden');
      els.btnSaveCameraRoll.disabled = true;
      els.btnSaveCameraRollText.textContent = 'Preparando para Rolo da Câmera...';

      try {
        const resp = await fetch(fileUrl);
        if (!resp.ok) throw new Error('Falha ao preparar arquivo.');
        const blob = await resp.blob();
        const file = new File([blob], result.downloadName, { type: result.mimeType || 'video/mp4' });
        if (navigator.canShare({ files: [file] })) {
          state.preparedShareFile = file;
          els.btnSaveCameraRoll.disabled = false;
          els.btnSaveCameraRollText.textContent = 'Salvar no Rolo da Câmera';
        } else {
          els.btnSaveCameraRoll.classList.add('hidden');
        }
      } catch {
        els.btnSaveCameraRoll.classList.add('hidden');
      }
    } else {
      els.shareHintBanner.textContent =
        'Arquivo maior que 250 MB: use "Baixar Arquivo" abaixo e salve no Álbum pelo gerenciador de downloads do navegador.';
      els.shareHintBanner.classList.remove('hidden');
    }
  } else if (result.cameraRollReady && !window.isSecureContext) {
    els.shareHintBanner.innerHTML =
      'Você está acessando via HTTP local. Para salvar com 1 toque no Rolo da Câmera do iPhone, toque em <strong>Baixar Arquivo</strong> &rarr; ícone de Downloads do Safari &rarr; Compartilhar &rarr; <em>Salvar Vídeo</em>, ou configure o Atalho do iOS.';
    const btnGuide = document.createElement('button');
    btnGuide.type = 'button';
    btnGuide.className = 'btn btn-secondary';
    btnGuide.textContent = 'Ver Guia Rolo da Câmera';
    btnGuide.addEventListener('click', openMobileModal);
    els.shareHintBanner.appendChild(document.createElement('br'));
    els.shareHintBanner.appendChild(btnGuide);
    els.shareHintBanner.classList.remove('hidden');
  }
}

// IMPORTANT: Must remain synchronous inside the user click handler for iOS Safari Web Share!
function handleSaveToCameraRollClick() {
  if (!state.preparedShareFile) return;
  try {
    navigator
      .share({
        files: [state.preparedShareFile],
        title: state.preparedShareFile.name
      })
      .catch((err) => {
        if (err && err.name !== 'AbortError') {
          showError(`Não foi possível abrir o menu Compartilhar (${err.message}). Use "Baixar Arquivo".`);
        }
      });
  } catch (err) {
    showError(`Navegador não permitiu compartilhamento direto (${err.message}). Use "Baixar Arquivo".`);
  }
}

function openModal(modalEl) {
  modalEl.classList.remove('hidden');
}

function closeModal(modalEl) {
  modalEl.classList.add('hidden');
}

async function openMobileModal(scrollToInstall = false) {
  openModal(els.mobileModal);
  if (scrollToInstall && els.installGuideSection) {
    els.installGuideSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  try {
    const resp = await apiFetch('/api/network');
    const data = await resp.json();
    els.qrContainer.innerHTML = data.qrSvg || 'QR indisponível';
    const target = data.targetUrl || window.location.origin;
    els.lanUrlText.textContent = target;
    const pin = getStoredPin();
    const pinSuffix = pin ? `&pin=${encodeURIComponent(pin)}` : '';
    els.shortcutUrlSample.textContent = `${target}/api/direct?url=[Entrada do Atalho]${pinSuffix}`;

    const qrHint = els.mobileModal.querySelector('.qr-box .hint-text');
    if (qrHint) {
      qrHint.textContent = data.isPublic
        ? 'Web App HTTPS ativo! Escaneie no celular para instalar na tela inicial e salvar com 1 toque no Rolo da Câmera.'
        : 'Conecte seu celular no mesmo Wi-Fi deste PC e leia o QR Code.';
    }
  } catch {
    els.qrContainer.textContent = 'Erro ao gerar QR Code.';
  }
}

async function refreshCookiesStatus() {
  try {
    const resp = await apiFetch('/api/cookies/status');
    if (!resp.ok) return;
    const data = await resp.json();
    els.cookiesDot.classList.toggle('hidden', !data.configured);
    els.btnDeleteCookies.classList.toggle('hidden', !data.configured);
    if (els.settingsCookiesBadge) {
      els.settingsCookiesBadge.textContent = data.configured ? 'Ativo' : 'Desativado';
      els.settingsCookiesBadge.classList.toggle('active', Boolean(data.configured));
    }
    if (data.configured) {
      if (data.source === 'env') {
        els.cookiesStatusBox.textContent = `Cookies ativos via variável COOKIES_TXT_B64 (${formatBytes(data.sizeBytes)}). Persistentes entre reinícios do servidor.`;
      } else {
        els.cookiesStatusBox.textContent = `Cookies ativos nesta sessão (${formatBytes(data.sizeBytes)}). No plano gratuito do Render, salve também na variável COOKIES_TXT_B64 para não perder ao hibernar.`;
      }
    } else {
      els.cookiesStatusBox.textContent = 'Nenhum arquivo cookies.txt configurado. No Render/nuvem, o Instagram costuma exigir cookies.';
    }
  } catch {
    els.cookiesStatusBox.textContent = 'Não foi possível verificar o status dos cookies.';
  }
}

async function openCookiesModal() {
  openModal(els.cookiesModal);
  await refreshCookiesStatus();
}

// Event bindings
els.urlInput.addEventListener('input', updateClearButton);
els.urlInput.addEventListener('paste', () => {
  setTimeout(() => {
    updateClearButton();
    const val = els.urlInput.value.trim();
    if (val.startsWith('http://') || val.startsWith('https://')) {
      analyzeUrl(val);
    }
  }, 50);
});

els.btnClearUrl.addEventListener('click', () => {
  els.urlInput.value = '';
  updateClearButton();
  showError('');
  els.urlInput.focus();
});

els.btnPaste.addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    if (text) {
      els.urlInput.value = text.trim();
      updateClearButton();
      analyzeUrl(text.trim());
    }
  } catch {
    els.urlInput.focus();
    showError('Permissão de área de transferência bloqueada pelo navegador. Cole manualmente com Ctrl+V / toque e segure.');
  }
});

els.urlForm.addEventListener('submit', (e) => {
  e.preventDefault();
  analyzeUrl();
});

els.tabVideo.addEventListener('click', () => setMode('video'));
els.tabAudio.addEventListener('click', () => setMode('audio'));

els.audioFormat.addEventListener('change', () => {
  const lossless = els.audioFormat.value === 'wav';
  els.audioBitrateField.classList.toggle('hidden', lossless);
});

els.btnStartDownload.addEventListener('click', startDownload);
els.btnCancelJob.addEventListener('click', cancelActiveJob);
els.btnSaveCameraRoll.addEventListener('click', handleSaveToCameraRollClick);

els.btnNewDownload.addEventListener('click', () => {
  els.resultCard.classList.add('hidden');
  els.mediaCard.classList.add('hidden');
  els.urlInput.value = '';
  updateClearButton();
  els.urlInput.focus();
});

els.btnClearHistory.addEventListener('click', () => {
  localStorage.removeItem(HISTORY_KEY);
  renderHistory();
});

els.btnSettingsMenu.addEventListener('click', () => openModal(els.settingsModal));

els.btnOpenMobileFromSettings.addEventListener('click', () => {
  closeModal(els.settingsModal);
  openMobileModal(false);
});

els.btnOpenCookiesFromSettings.addEventListener('click', () => {
  closeModal(els.settingsModal);
  openCookiesModal();
});

els.btnToggleSelectAll.addEventListener('click', () => {
  const allSelected = state.selectedGalleryIndices.size === state.galleryItems.length;
  if (allSelected) {
    state.selectedGalleryIndices.clear();
  } else {
    state.selectedGalleryIndices = new Set(state.galleryItems.map((i) => i.index));
  }
  els.galleryGrid.querySelectorAll('.gallery-item').forEach((card) => {
    const idx = Number(card.dataset.index);
    card.classList.toggle('selected', state.selectedGalleryIndices.has(idx));
  });
  updateGalleryButtonsState();
});

els.btnSaveGalleryCameraRoll.addEventListener('click', handleSaveGalleryToCameraRollClick);
els.btnDownloadGallery.addEventListener('click', handleDownloadGalleryClick);
els.btnNewGalleryDownload.addEventListener('click', () => {
  els.galleryCard.classList.add('hidden');
  els.urlInput.value = '';
  updateClearButton();
  els.urlInput.focus();
});

function isIosSafariNotStandalone() {
  const ua = window.navigator.userAgent || '';
  const isIos = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  return isIos && !isStandalone;
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  state.deferredInstallPrompt = e;
  els.btnInstallApp.classList.remove('hidden');
});

window.addEventListener('appinstalled', () => {
  state.deferredInstallPrompt = null;
  els.btnInstallApp.classList.add('hidden');
});

els.btnInstallApp.addEventListener('click', async () => {
  closeModal(els.settingsModal);
  if (state.deferredInstallPrompt) {
    state.deferredInstallPrompt.prompt();
    const choice = await state.deferredInstallPrompt.userChoice;
    if (choice?.outcome === 'accepted') {
      els.btnInstallApp.classList.add('hidden');
    }
    state.deferredInstallPrompt = null;
    return;
  }
  openMobileModal(true);
});

if (isIosSafariNotStandalone()) {
  els.btnInstallApp.classList.remove('hidden');
}

document.querySelectorAll('[data-close-modal]').forEach((el) => {
  el.addEventListener('click', () => {
    const id = el.getAttribute('data-close-modal');
    const modal = document.getElementById(id);
    if (modal) closeModal(modal);
  });
});

els.btnCopyLanUrl.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(els.lanUrlText.textContent);
    els.btnCopyLanUrl.textContent = 'Copiado!';
    setTimeout(() => {
      els.btnCopyLanUrl.textContent = 'Copiar';
    }, 1800);
  } catch {
    // Ignore
  }
});

els.cookiesFileInput.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  els.cookiesTextarea.value = await file.text();
});

function encodeUtf8Base64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

els.btnCopyCookiesB64.addEventListener('click', async () => {
  const content = els.cookiesTextarea.value.trim();
  if (!content) {
    els.cookiesStatusBox.textContent = 'Cole ou selecione o cookies.txt antes de copiar em Base64.';
    return;
  }
  try {
    const b64 = encodeUtf8Base64(content + '\n');
    await navigator.clipboard.writeText(b64);
    els.btnCopyCookiesB64.textContent = 'Base64 copiado!';
    setTimeout(() => {
      els.btnCopyCookiesB64.textContent = 'Copiar Base64 p/ Render';
    }, 2200);
  } catch {
    els.cookiesStatusBox.textContent = 'Não foi possível copiar automaticamente para a área de transferência.';
  }
});

els.btnSaveIgSession.addEventListener('click', async () => {
  const igSessionId = els.igSessionInput.value.trim();
  if (!igSessionId) return;
  els.btnSaveIgSession.disabled = true;
  try {
    const resp = await apiFetch('/api/cookies', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ igSessionId })
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || 'Erro ao salvar SessionID.');
    els.igSessionInput.value = '';
    await refreshCookiesStatus();
  } catch (err) {
    els.cookiesStatusBox.textContent = err.message;
  } finally {
    els.btnSaveIgSession.disabled = false;
  }
});

els.btnSaveCookies.addEventListener('click', async () => {
  const content = els.cookiesTextarea.value.trim();
  if (!content) return;
  els.btnSaveCookies.disabled = true;
  try {
    const resp = await apiFetch('/api/cookies', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content })
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || 'Erro ao salvar cookies.');
    els.cookiesTextarea.value = '';
    await refreshCookiesStatus();
  } catch (err) {
    els.cookiesStatusBox.textContent = err.message;
  } finally {
    els.btnSaveCookies.disabled = false;
  }
});

els.btnDeleteCookies.addEventListener('click', async () => {
  await apiFetch('/api/cookies', { method: 'DELETE' });
  els.cookiesTextarea.value = '';
  await refreshCookiesStatus();
});

function extractSharedUrlFromQuery() {
  if (!window.location.search) return null;
  const params = new URLSearchParams(window.location.search);
  const candidates = [params.get('url'), params.get('text'), params.get('title')].filter(Boolean);
  for (const raw of candidates) {
    const match = raw.match(/https?:\/\/[^\s]+/i);
    if (match) {
      return match[0];
    }
  }
  return null;
}

els.pinForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const pin = els.pinInput.value.trim();
  if (!pin) return;
  els.pinError.classList.add('hidden');
  els.btnUnlockPin.disabled = true;

  try {
    const resp = await fetch('/api/auth/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin })
    });
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error || 'PIN incorreto.');
    }
    setStoredPin(pin);
    els.pinInput.value = '';
    closeModal(els.pinModal);
    await refreshCookiesStatus();
    if (state.pendingSharedUrl) {
      const url = state.pendingSharedUrl;
      state.pendingSharedUrl = null;
      els.urlInput.value = url;
      updateClearButton();
      analyzeUrl(url);
    }
  } catch (err) {
    els.pinError.textContent = err.message;
    els.pinError.classList.remove('hidden');
  } finally {
    els.btnUnlockPin.disabled = false;
  }
});

async function bootApp() {
  renderHistory();

  const sharedUrl = extractSharedUrlFromQuery();
  if (sharedUrl) {
    state.pendingSharedUrl = sharedUrl;
    els.urlInput.value = sharedUrl;
    updateClearButton();
    window.history.replaceState({}, '', '/');
  }

  try {
    const authRes = await apiFetch('/api/auth/status');
    const authData = await authRes.json();
    state.pinProtected = Boolean(authData.protected);
    if (authData.protected && !authData.authenticated) {
      openModal(els.pinModal);
      els.pinInput.focus();
      return;
    }
  } catch {
    // Continue if auth check is unavailable
  }

  await refreshCookiesStatus();

  if (state.pendingSharedUrl) {
    const url = state.pendingSharedUrl;
    state.pendingSharedUrl = null;
    analyzeUrl(url);
  }
}

bootApp();
