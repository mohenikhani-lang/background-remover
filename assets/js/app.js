/* MSKM Background Remover - main app
 * Developed by: Muhammad Shoaib Khan (MSKM)
 * 100% offline. No external libraries except the bundled ONNX Runtime (in the worker).
 */
(function () {
  'use strict';
  if (window.MSKM_BLOCKED) return;
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const MAX_PIXELS = 25e6;
  const COLORS = ['#ffffff', '#000000', '#f1f5f9', '#9ca3af', '#ef4444', '#f97316', '#facc15', '#22c55e',
    '#14b8a6', '#0ea5e9', '#2563eb', '#1e3a8a', '#7c3aed', '#ec4899', '#a16207', '#fde68a'];
  const GRADS = [
    ['#8b5cf6', '#22d3ee'], ['#f97316', '#ec4899'], ['#22c55e', '#0ea5e9'], ['#fde68a', '#f472b6'],
    ['#0f172a', '#334155'], ['#e0f2fe', '#ffffff'], ['#fef3c7', '#fca5a5'], ['#1e3a8a', '#0ea5e9']];

  // ---------- state ----------
  const S = {
    items: [], cur: null, nextId: 1, busy: false, ready: false, engine: '',
    view: 'result', tab: 'bg', zoom: { scale: 1, ox: 0, oy: 0, fit: true },
    cmp: 0.5, brushMode: 'erase', brushSize: 40, brushSoft: 50, ghost: true,
    fmt: 'png', size: 0, quality: 92, bgImage: null, bgImageURL: '',
    settings: Object.assign({ engine: 'cpu', edges: true, clean: true }, safeJSON(localStorage.getItem('mskm-bgr-settings'))),
  };
  function safeJSON(s) { try { return JSON.parse(s) || {}; } catch (_) { return {}; } }
  function saveSettings() { try { localStorage.setItem('mskm-bgr-settings', JSON.stringify(S.settings)); } catch (_) {} }
  const FACE_OPTS = [['glow', 'Glow', 40], ['fair', 'Fairer skin (glowing white)', 30], ['smooth', 'Smooth skin', 45], ['blush', 'Cheek blush (rosy cheeks)', 35], ['lip', 'Lipstick', 60], ['eyes', 'Bright eyes', 35]];
  const BLUSH_COLORS = ['#e2687e', '#f08a8a', '#f4a582', '#d4607a', '#c2417a', '#e88fb0', '#c9776a', '#ff7f7f'];
  const LIP_COLORS = ['#c2185b', '#d32f2f', '#8e1b3a', '#e57373', '#ad5a5a', '#f06292', '#ff7043', '#6a1b4d'];
  const PREVIEW_MAX = 1800;
  function defaultFace() { const f = { blushColor: BLUSH_COLORS[0], lipColor: LIP_COLORS[0] }; FACE_OPTS.forEach(([k, , d]) => { f[k] = { on: false, v: d }; }); return f; }
  const defaultLook = () => ({ bg: { type: 'none', color: '#ffffff', grad: 0, blur: 12, scene: 0 }, shadow: { on: false, str: 45 }, crop: { on: false, margin: 6, rect: null, ratio: 'free' }, flip: false,
    fx: MSKMLooks.defaults(), face: defaultFace(), outline: { on: false, w: 10, color: '#ffffff' } });

  // ---------- elements ----------
  const view = $('#view'), stage = $('#stage'), ctx = view.getContext('2d');
  const toastEl = $('#toast');
  let toastT = 0;
  function toast(msg, bad) {
    toastEl.textContent = msg; toastEl.className = 'toast show' + (bad ? ' bad' : '');
    clearTimeout(toastT); toastT = setTimeout(() => { toastEl.className = 'toast'; }, 3200);
  }

  if (S.settings.engine !== 'gpu' || window.MSKM_WEB) S.settings.engine = 'cpu';
  if (window.MSKM_WEB) {
    const f = $('#engineField'); if (f) f.hidden = true;
    let embedded = false; try { embedded = window.top !== window.self; } catch (_) { embedded = true; }
    const b = $('#btnFull');
    if (b) b.hidden = true;
  }

  // ---------- AI worker ----------
  let worker = null, gpuTimer = 0;
  const GPU_LIMIT = (window.__GPU_LIMIT || 120000); // if the graphics card hangs, fall back to the processor
  function gpuWatch(on) {
    clearTimeout(gpuTimer);
    if (on && S.settings.engine === 'gpu') gpuTimer = setTimeout(gpuFallback, GPU_LIMIT);
  }
  function gpuFallback() {
    if (worker) worker.terminate();
    S.settings.engine = 'cpu'; saveSettings();
    S.ready = false; S.busy = false;
    S.items.forEach((x) => { if (x.status === 'working') x.status = 'queued'; });
    renderQueue();
    toast('The graphics card was too slow, so the AI switched to the processor.', true);
    startWorker();
  }
  function setEngine(text, cls) { $('#engineText').textContent = text; $('#engine').className = 'engine ' + (cls || ''); }
  function startWorker() {
    if (location.protocol === 'file:') {
      $('#fileWarn').hidden = false; setEngine('Start with the .bat file', 'error'); return;
    }
    try { worker = new Worker('assets/js/worker.js'); } catch (e) { setEngine('AI could not start', 'error'); return; }
    worker.onmessage = onWorker;
    worker.onerror = (e) => { setEngine('AI error', 'error'); toast('The AI engine stopped: ' + (e.message || 'unknown error'), true); };
    worker.postMessage({ type: 'init', prefer: S.settings.engine });
  }
  function onWorker(e) {
    const m = e.data;
    if (m.type === 'progress') {
      if (m.stage === 'model') {
        const p = Math.round(m.loaded / m.total * 100);
        const mb = (v) => Math.round(v / 1048576);
        const web = window.MSKM_WEB && m.cached === false;
        setEngine(web ? 'Downloading AI ' + mb(m.loaded) + ' / ' + mb(m.total) + ' MB' : 'Loading AI ' + p + '%');
        if (S.cur && S.cur.status === 'queued') busyText(web ? 'First visit: downloading the AI, ' + mb(m.loaded) + ' of ' + mb(m.total) + ' MB…' : 'Loading the AI ' + p + '%…', Math.round(p * 0.9));
      } else if (m.stage === 'init') {
        gpuWatch(m.engine === 'webgpu');
        setEngine('Preparing AI (' + (m.engine === 'webgpu' ? 'graphics card' : 'processor') + ')…');
        if (S.cur && S.cur.status === 'queued') busyText('Preparing the AI…', 92);
      }
      else if (m.stage === 'ai') busyText('Finding the subject…', 45);
      else if (m.stage === 'edges') busyText('Cleaning the edges…', 80);
    } else if (m.type === 'ready') {
      gpuWatch(false);
      S.ready = true; S.engine = m.engine;
      const label = m.engine === 'webgpu' ? 'AI ready · graphics card' : 'AI ready · processor' + (m.threads > 1 ? ' (' + m.threads + ' threads)' : '');
      setEngine(label, 'ready');
      $('#engineInfo').textContent = 'Engine in use: ' + (m.engine === 'webgpu' ? 'WebGPU (graphics card)' : 'WebAssembly (processor), ' + m.threads + ' thread(s)') + (m.isolated || window.MSKM_WEB ? '' : ' · tip: start with the .bat file for full speed');
      pump();
    } else if (m.type === 'done') {
      gpuWatch(false);
      const it = S.items.find((x) => x.id === m.id);
      S.busy = false;
      if (it && !it.removed) finishItem(it, m);
      pump();
    } else if (m.type === 'error') {
      gpuWatch(false);
      if (m.during === 'init') {
        setEngine('AI could not start', 'error');
        toast('AI engine failed to start: ' + m.message, true);
        return;
      }
      const it = S.items.find((x) => x.id === m.id);
      S.busy = false;
      if (it) { it.status = 'error'; it.err = m.message; renderQueue(); if (it === S.cur) { showBusy(false); toast('Could not process ' + it.name + ': ' + m.message, true); } }
      pump();
    }
  }

  // ---------- adding images ----------
  async function addFiles(files) {
    const list = Array.from(files || []).filter((f) => f && (/^image\//.test(f.type) || /\.(jpe?g|png|webp|bmp|gif|avif)$/i.test(f.name || '')));
    if (!list.length) { toast('Please choose image files (JPG, PNG, WEBP…)', true); return; }
    let first = null;
    for (const f of list) {
      const it = { id: S.nextId++, name: (f.name || 'pasted-image.png'), file: f, status: 'queued', look: defaultLook(), undo: [], redo: [] };
      S.items.push(it);
      if (!first) first = it;
    }
    showWorkspace(true);
    if (!worker) { setEngine('Starting AI…'); startWorker(); }
    renderQueue();
    if (!S.cur || S.cur.status === 'error') select(first);
    for (const it of S.items) if (it.status === 'queued' && !it.bitmap) await decode(it);
    pump();
  }
  async function decode(it) {
    try {
      let bmp = await createImageBitmap(it.file, { imageOrientation: 'from-image' });
      let w = bmp.width, h = bmp.height;
      if (w * h > MAX_PIXELS) {
        const s = Math.sqrt(MAX_PIXELS / (w * h));
        const nb = await createImageBitmap(bmp, { resizeWidth: Math.round(w * s), resizeHeight: Math.round(h * s), resizeQuality: 'high' });
        bmp.close(); bmp = nb; it.downscaled = true;
      }
      it.bitmap = bmp; it.w = bmp.width; it.h = bmp.height;
      it.file = null;
      renderQueue();
      if (it === S.cur) { fitView(); draw(); }
    } catch (e) {
      it.status = 'error'; it.err = 'This file could not be opened (unsupported or damaged image).';
      renderQueue();
      if (it === S.cur) toast(it.err, true);
    }
  }
  function cloneLook(l) { return JSON.parse(JSON.stringify(l)); }

  function pump() {
    if (S.busy || !S.ready || !worker) return;
    const it = S.items.find((x) => x.status === 'queued' && x.bitmap && !x.removed);
    if (!it) { updateButtons(); return; }
    S.busy = true; it.status = 'working'; renderQueue();
    if (it === S.cur) showBusy(true, 'Removing background…', 15);
    createImageBitmap(it.bitmap).then((copy) => {
      if (S.engine === 'webgpu') gpuWatch(true);
      worker.postMessage({ type: 'segment', id: it.id, bitmap: copy, opts: { edges: S.settings.edges, decontaminate: S.settings.clean } }, [copy]);
    }).catch((e) => { S.busy = false; it.status = 'error'; it.err = String(e); renderQueue(); pump(); });
  }

  function finishItem(it, m) {
    it.status = 'done';
    const id = new ImageData(m.rgba, m.w, m.h);
    const c = document.createElement('canvas'); c.width = m.w; c.height = m.h;
    c.getContext('2d').putImageData(id, 0, 0);
    it.cut = c; it.rgba = id; it.alpha = extractAlpha(id.data); it.undo = []; it.redo = []; it.blurCache = null; it.bbox = null;
    it.stats = { aiMs: m.aiMs, edgeMs: m.edgeMs, engine: m.engine };
    if (it !== S.cur) releaseEdit(it);
    renderQueue();
    if (it === S.cur) { showBusy(false); draw(); updatePanel(); }
    updateButtons();
  }
  function extractAlpha(d) { const a = new Uint8Array(d.length >> 2); for (let i = 0, j = 3; i < a.length; i++, j += 4) a[i] = d[j]; return a; }

  // editing buffers are rebuilt on demand to keep memory low with many photos
  function ensureEdit(it) {
    if (it.alpha && it.rgba) return;
    const w = it.w, h = it.h;
    const cc = it.cut.getContext('2d', { willReadFrequently: true });
    const cut = cc.getImageData(0, 0, w, h);
    const t = document.createElement('canvas'); t.width = w; t.height = h;
    const tc = t.getContext('2d'); tc.drawImage(it.bitmap, 0, 0);
    const orig = tc.getImageData(0, 0, w, h).data, d = cut.data;
    for (let j = 0; j < d.length; j += 4) if (d[j + 3] === 0) { d[j] = orig[j]; d[j + 1] = orig[j + 1]; d[j + 2] = orig[j + 2]; }
    it.rgba = cut; it.alpha = extractAlpha(d);
  }
  function releaseEdit(it) { it.rgba = null; it.alpha = null; it.cov = null; it.layer = null; it.shape = null; }

  // ---------- queue UI ----------
  function renderQueue() {
    const list = $('#queueList');
    for (const it of S.items) {
      if (it.removed) continue;
      if (!it.el) {
        it.el = document.createElement('div'); it.el.className = 'thumb'; it.el.title = it.name;
        it.el.innerHTML = '<canvas width="96" height="96"></canvas><span class="st"></span><button class="x" title="Remove" aria-label="Remove photo">×</button>';
        it.el.addEventListener('click', (e) => { if (e.target.classList.contains('x')) removeItem(it); else select(it); });
        list.appendChild(it.el);
      }
      it.el.classList.toggle('on', it === S.cur);
      const st = it.el.querySelector('.st');
      const map = { queued: ['Waiting', 'wait'], working: ['Working', 'work'], done: ['', ''], error: ['Error', 'err'] };
      const [txt, cls] = map[it.status] || ['', ''];
      st.textContent = txt; st.className = 'st ' + cls; st.hidden = !txt;
      const key = it.status + (it.cut ? 1 : 0) + (it.bitmap ? 1 : 0) + (it.editVer || 0);
      if (it.thumbKey !== key && it.bitmap) { it.thumbKey = key; drawThumb(it); }
    }
  }
  function drawThumb(it) {
    const c = it.el.querySelector('canvas'), x = c.getContext('2d');
    x.clearRect(0, 0, 96, 96);
    const s = Math.max(96 / it.w, 96 / it.h), w = it.w * s, h = it.h * s;
    if (it.cut) { checker(x, 0, 0, 96, 96, 8); x.drawImage(it.cut, (96 - w) / 2, (96 - h) / 2, w, h); }
    else { x.globalAlpha = 0.55; x.drawImage(it.bitmap, (96 - w) / 2, (96 - h) / 2, w, h); x.globalAlpha = 1; }
  }
  function removeItem(it) {
    it.removed = true; it.el && it.el.remove();
    if (it.bitmap) it.bitmap.close();
    it.cut = it.rgba = it.alpha = it.bitmap = null;
    const idx = S.items.indexOf(it); S.items.splice(idx, 1);
    if (S.cur === it) select(S.items[Math.min(idx, S.items.length - 1)] || null);
    if (!S.items.length) showWorkspace(false);
    updateButtons();
  }
  function select(it) {
    const prev = S.cur;
    if (prev && prev !== it && prev.status === 'done') releaseEdit(prev);
    S.cur = it;
    renderQueue();
    if (!it) return;
    showBusy(it.status === 'working' || it.status === 'queued', it.status === 'queued' ? (S.ready ? 'Waiting in line…' : 'Loading the AI…') : 'Removing background…', it.status === 'queued' ? 5 : 30);
    if (it.status === 'error') toast(it.err || 'This photo could not be processed', true);
    fitView(); updatePanel(); draw();
  }
  function showWorkspace(on) {
    $('#workspace').hidden = !on; $('#welcome').hidden = on;
    $('#app').classList.toggle('is-empty', !on);
    if (on) requestAnimationFrame(resizeCanvas);
  }
  function showBusy(on, text, pct) { $('#busy').hidden = !on; if (on) busyText(text, pct); }
  function busyText(t, pct) { if (t) $('#busyText').textContent = t; if (pct != null) $('#busyBar').style.width = pct + '%'; }

  // ---------- view / zoom ----------
  let dpr = 1, cw = 0, ch = 0;
  function resizeCanvas() {
    const r = stage.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    cw = Math.max(1, r.width); ch = Math.max(1, r.height);
    view.width = Math.round(cw * dpr); view.height = Math.round(ch * dpr);
    if (S.zoom.fit) fitView();
    draw();
  }
  new ResizeObserver(resizeCanvas).observe(stage);
  function fitView() {
    const it = S.cur; if (!it || !it.w) return;
    const pad = 24, s = Math.min((cw - pad * 2) / it.w, (ch - pad * 2) / it.h);
    S.zoom = { scale: s, ox: (cw - it.w * s) / 2, oy: (ch - it.h * s) / 2, fit: true };
    updateZoomText();
  }
  function zoomAt(f, px, py) {
    const z = S.zoom, ns = Math.min(40, Math.max(0.02, z.scale * f));
    px = px == null ? cw / 2 : px; py = py == null ? ch / 2 : py;
    z.ox = px - (px - z.ox) * (ns / z.scale); z.oy = py - (py - z.oy) * (ns / z.scale);
    z.scale = ns; z.fit = false; updateZoomText(); draw();
  }
  function updateZoomText() { $('#zoomFit').textContent = S.zoom.fit ? 'Fit' : Math.round(S.zoom.scale * 100) + '%'; }

  // ---------- drawing ----------
  let rafId = 0;
  function draw() { if (!rafId) rafId = requestAnimationFrame(() => { rafId = 0; paint(); }); }
  function checker(x, X, Y, W, H, sz) {
    x.save(); x.beginPath(); x.rect(X, Y, W, H); x.clip();
    x.fillStyle = '#ffffff'; x.fillRect(X, Y, W, H); x.fillStyle = '#d5dae6';
    for (let yy = 0, r = 0; yy < H; yy += sz, r++) for (let xx = (r % 2) * sz; xx < W; xx += sz * 2) x.fillRect(X + xx, Y + yy, sz, sz);
    x.restore();
  }
  // Blurred background with the subject removed (so no "ghost" of the person shows behind them)
  function blurCanvas(it, amt) {
    if (it.blurCache && it.blurCache.amt === amt && it.blurCache.ver === (it.editVer || 0)) return it.blurCache.c;
    const long = 480, s = Math.min(1, long / Math.max(it.w, it.h));
    const w = Math.max(1, Math.round(it.w * s)), h = Math.max(1, Math.round(it.h * s)), n = w * h;
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(it.bitmap, 0, 0, w, h);
    const img = x.getImageData(0, 0, w, h), d = img.data;
    x.clearRect(0, 0, w, h); x.drawImage(it.cut, 0, 0, w, h);
    const cut = x.getImageData(0, 0, w, h).data;
    const wt = new Float32Array(n);
    for (let i = 0; i < n; i++) { const a = cut[i * 4 + 3] / 255; wt[i] = (1 - a) * (1 - a); }
    const r = Math.max(1, Math.round(amt * long / 480 / 1.6)), R = Math.max(r * 2, Math.round(Math.max(w, h) / 5));
    const blur = (arr, rad) => { let o = arr; for (let k = 0; k < 3; k++) o = blurPlane(o, w, h, rad); return o; };
    const dR = blur(wt, r), dB = blur(wt, R);
    for (let ch = 0; ch < 3; ch++) {
      const plane = new Float32Array(n), plain = new Float32Array(n);
      for (let i = 0; i < n; i++) { plain[i] = d[i * 4 + ch]; plane[i] = plain[i] * wt[i]; }
      const nR = blur(plane, r), nB = blur(plane, R), pB = blur(plain, r);
      for (let i = 0; i < n; i++) {
        const t = Math.min(1, dR[i] / 0.25);
        const far = dB[i] > 0.02 ? nB[i] / dB[i] : pB[i];
        const near = dR[i] > 1e-4 ? nR[i] / dR[i] : far;
        d[i * 4 + ch] = t * near + (1 - t) * far;
      }
    }
    x.putImageData(img, 0, 0);
    it.blurCache = { amt, c, ver: it.editVer || 0 };
    return c;
  }
  function blurPlane(src, w, h, r) {
    const tmp = new Float32Array(w * h), out = new Float32Array(w * h), inv = 1 / (2 * r + 1);
    for (let y = 0; y < h; y++) {
      const row = y * w; let acc = 0;
      for (let k = -r; k <= r; k++) acc += src[row + Math.min(w - 1, Math.max(0, k))];
      for (let x = 0; x < w; x++) { tmp[row + x] = acc * inv; acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)]; }
    }
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let k = -r; k <= r; k++) acc += tmp[Math.min(h - 1, Math.max(0, k)) * w + x];
      for (let y = 0; y < h; y++) { out[y * w + x] = acc * inv; acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x]; }
    }
    return out;
  }
  function coverDraw(x, img, iw, ih, X, Y, W, H) {
    const s = Math.max(W / iw, H / ih), w = iw * s, h = ih * s;
    x.drawImage(img, X + (W - w) / 2, Y + (H - h) / 2, w, h);
  }
  // Paints the background into rect (X,Y,W,H); image rect (ix,iy,iw,ih) is where the photo sits.
  function paintBackground(x, it, X, Y, W, H, ix, iy, iw, ih, forExport) {
    const bg = it.look.bg;
    x.save(); x.beginPath(); x.rect(X, Y, W, H); x.clip();
    if (bg.type === 'color') { x.fillStyle = bg.color; x.fillRect(X, Y, W, H); }
    else if (bg.type === 'grad') {
      const g = GRADS[bg.grad] || GRADS[0], gr = x.createLinearGradient(X, Y, X + W, Y + H);
      gr.addColorStop(0, g[0]); gr.addColorStop(1, g[1]); x.fillStyle = gr; x.fillRect(X, Y, W, H);
    } else if (bg.type === 'scene') {
      MSKMLooks.drawScene(bg.scene, x, X, Y, W, H);
    } else if (bg.type === 'image' && S.bgImage) {
      coverDraw(x, S.bgImage, S.bgImage.width, S.bgImage.height, X, Y, W, H);
    } else if (bg.type === 'blur') {
      x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
      if (it.look.flip) { x.translate(ix + iw, iy); x.scale(-1, 1); x.drawImage(blurCanvas(it, bg.blur), 0, 0, iw, ih); }
      else x.drawImage(blurCanvas(it, bg.blur), ix, iy, iw, ih);
    } else if (!forExport) checker(x, X, Y, W, H, 10);
    x.restore();
  }
  // the cut-out with face retouch and colour effects applied (a smaller copy for the screen, full size for downloads)
  function faceOpts(it) { const f = it.look.face, o = { blushColor: f.blushColor, lipColor: f.lipColor }; FACE_OPTS.forEach(([k]) => { o[k] = f[k] && f[k].on ? f[k].v : 0; }); return o; }
  function chosenFaces(it) { return (it.faces || []).filter((f) => !f.off); }
  function styledCut(it, forExport) {
    const fo = faceOpts(it), faces = chosenFaces(it);
    const faceOn = faces.length > 0 && FACE_OPTS.some(([k]) => fo[k] > 0), fxOn = MSKMLooks.active(it.look.fx);
    if (!faceOn && !fxOn) return it.cut;
    const s = forExport ? 1 : Math.min(1, PREVIEW_MAX / Math.max(it.w, it.h));
    const key = JSON.stringify([fo, faceOn ? faces.map((f) => f.box) : 0, it.look.fx, it.editVer || 0, s]);
    if (!forExport && it.layer && it.layer.key === key) return it.layer.c;
    const w = Math.max(1, Math.round(it.w * s)), h = Math.max(1, Math.round(it.h * s));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d', { willReadFrequently: true });
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high'; x.drawImage(it.cut, 0, 0, w, h);
    const id = x.getImageData(0, 0, w, h);
    if (faceOn) MSKMFace.retouch(id, s, faces, fo);
    if (fxOn) MSKMLooks.applyFx(id, it.look.fx);
    x.putImageData(id, 0, 0);
    if (!forExport) it.layer = { key, c };
    return c;
  }
  // adds the sticker outline around the subject
  function shapeFor(it, forExport) {
    const src = styledCut(it, forExport), o = it.look.outline;
    if (!o.on) return src;
    const key = [src.width, src.height, o.w, o.color, it.layer && it.layer.key, it.editVer || 0].join('|');
    if (!forExport && it.shape && it.shape.key === key && it.shape.src === src) return it.shape.c;
    const w = src.width, h = src.height, r = Math.max(1, o.w / 1000 * Math.max(w, h));
    const sil = document.createElement('canvas'); sil.width = w; sil.height = h;
    const sx = sil.getContext('2d'); sx.drawImage(src, 0, 0); sx.globalCompositeOperation = 'source-in'; sx.fillStyle = o.color; sx.fillRect(0, 0, w, h);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d');
    const steps = Math.min(48, Math.max(16, Math.round(r * 2)));
    for (const k of [1, 0.6, 0.3]) for (let i = 0; i < steps; i++) { const a = i / steps * Math.PI * 2; x.drawImage(sil, Math.cos(a) * r * k, Math.sin(a) * r * k); }
    x.drawImage(src, 0, 0);
    if (!forExport) it.shape = { key, c, src };
    return c;
  }
  function paintCut(x, it, ix, iy, iw, ih, forExport) {
    const src = shapeFor(it, forExport);
    x.save();
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    if (it.look.shadow.on) {
      const st = it.look.shadow.str / 100;
      x.shadowColor = 'rgba(0,0,0,' + (0.12 + 0.5 * st).toFixed(3) + ')';
      x.shadowBlur = Math.max(2, 0.02 * Math.max(iw, ih) * (0.5 + st));
      x.shadowOffsetX = 0.006 * iw * (0.5 + st); x.shadowOffsetY = 0.02 * ih * (0.5 + st);
    }
    if (it.look.flip) { x.translate(ix + iw, iy); x.scale(-1, 1); x.drawImage(src, 0, 0, iw, ih); }
    else x.drawImage(src, ix, iy, iw, ih);
    x.restore();
  }
  function paintOriginal(x, it, ix, iy, iw, ih) {
    x.save(); x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    if (it.look.flip) { x.translate(ix + iw, iy); x.scale(-1, 1); x.drawImage(it.bitmap, 0, 0, iw, ih); }
    else x.drawImage(it.bitmap, ix, iy, iw, ih);
    x.restore();
  }

  let hover = null; // brush cursor position (css px)
  function paint() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, view.width, view.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const it = S.cur;
    stage.classList.toggle('brush', S.tab === 'brush' && it && it.status === 'done' && S.view === 'result');
    stage.classList.toggle('compare', S.view === 'compare');
    if (!it || !it.bitmap) return;
    const z = S.zoom, ix = z.ox, iy = z.oy, iw = it.w * z.scale, ih = it.h * z.scale;
    if (it.status !== 'done' || S.view === 'original') {
      paintOriginal(ctx, it, ix, iy, iw, ih);
      return;
    }
    paintBackground(ctx, it, ix, iy, iw, ih, ix, iy, iw, ih, false);
    if (S.tab === 'brush' && S.ghost) { ctx.globalAlpha = 0.28; paintOriginal(ctx, it, ix, iy, iw, ih); ctx.globalAlpha = 1; }
    paintCut(ctx, it, ix, iy, iw, ih);
    const fxv = it.look.fx.vignette;
    if (fxv && fxv.on) { const vb = viewCropBox(it) || { x: ix, y: iy, w: iw, h: ih }; ctx.save(); ctx.beginPath(); ctx.rect(vb.x, vb.y, vb.w, vb.h); ctx.clip(); MSKMLooks.vignette(ctx, vb.x, vb.y, vb.w, vb.h, fxv.v); ctx.restore(); }
    // crop preview (box in screen pixels)
    const cr = viewCropBox(it);
    if (cr) {
      ctx.save(); ctx.fillStyle = 'rgba(11,16,32,.6)';
      ctx.beginPath(); ctx.rect(ix, iy, iw, ih); ctx.rect(cr.x, cr.y, cr.w, cr.h); ctx.fill('evenodd');
      ctx.strokeStyle = '#22d3ee'; ctx.lineWidth = 1.5;
      if (S.tab !== 'crop') ctx.setLineDash([6, 4]);
      ctx.strokeRect(cr.x, cr.y, cr.w, cr.h);
      if (S.tab === 'crop' && !it.look.crop.on) {
        ctx.setLineDash([]); ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.lineWidth = 1;
        for (let k = 1; k < 3; k++) { ctx.beginPath(); ctx.moveTo(cr.x + cr.w * k / 3, cr.y); ctx.lineTo(cr.x + cr.w * k / 3, cr.y + cr.h); ctx.moveTo(cr.x, cr.y + cr.h * k / 3); ctx.lineTo(cr.x + cr.w, cr.y + cr.h * k / 3); ctx.stroke(); }
        ctx.fillStyle = '#fff'; ctx.strokeStyle = '#0b1020'; ctx.lineWidth = 1.5;
        for (const [hx, hy] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0], [0.5, 1], [0, 0.5], [1, 0.5]]) {
          const px = cr.x + cr.w * hx, py = cr.y + cr.h * hy, sz = (hx === 0.5 || hy === 0.5) ? 7 : 10;
          ctx.beginPath(); ctx.rect(px - sz / 2, py - sz / 2, sz, sz); ctx.fill(); ctx.stroke();
        }
      }
      ctx.restore();
    }
    // face markers
    if (S.tab === 'face' && it.faces && it.faces.length && S.view === 'result') {
      ctx.save(); ctx.lineWidth = 2;
      it.faces.forEach((f, i) => {
        const path = MSKMFace.ovalPath(f);
        ctx.beginPath();
        path.forEach(([px, py], k) => { const X = ix + (it.look.flip ? it.w - px : px) * z.scale, Y = iy + py * z.scale; if (k) ctx.lineTo(X, Y); else ctx.moveTo(X, Y); });
        ctx.closePath();
        ctx.setLineDash(f.off ? [5, 5] : []); ctx.strokeStyle = f.off ? 'rgba(255,255,255,.55)' : '#22d3ee'; ctx.stroke();
        const top = path[0], tx = ix + (it.look.flip ? it.w - top[0] : top[0]) * z.scale, ty = iy + top[1] * z.scale - 14;
        ctx.setLineDash([]); ctx.fillStyle = f.off ? 'rgba(11,16,32,.7)' : '#22d3ee'; ctx.beginPath(); ctx.arc(tx, ty, 10, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = f.off ? '#fff' : '#0b1020'; ctx.font = '700 11px Segoe UI, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(f.off ? '×' : String(i + 1), tx, ty + 0.5);
      });
      ctx.restore();
    }
    if (S.view === 'compare') {
      const sx = ix + iw * S.cmp;
      ctx.save(); ctx.beginPath(); ctx.rect(ix, iy, Math.max(0, sx - ix), ih); ctx.clip();
      paintOriginal(ctx, it, ix, iy, iw, ih); ctx.restore();
      ctx.save();
      ctx.fillStyle = '#fff'; ctx.fillRect(sx - 1.5, Math.max(0, iy), 3, Math.min(ch, ih));
      const hy = Math.min(Math.max(iy + ih / 2, 30), ch - 30);
      ctx.beginPath(); ctx.arc(sx, hy, 17, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.shadowColor = 'rgba(0,0,0,.4)'; ctx.shadowBlur = 8; ctx.fill();
      ctx.shadowBlur = 0; ctx.strokeStyle = '#0b1020'; ctx.lineWidth = 2.2; ctx.beginPath();
      ctx.moveTo(sx - 5, hy - 5); ctx.lineTo(sx - 10, hy); ctx.lineTo(sx - 5, hy + 5); ctx.moveTo(sx + 5, hy - 5); ctx.lineTo(sx + 10, hy); ctx.lineTo(sx + 5, hy + 5); ctx.stroke();
      ctx.font = '600 12px Segoe UI, sans-serif'; ctx.fillStyle = 'rgba(11,16,32,.75)';
      const lab = (t, x0) => { const w = ctx.measureText(t).width + 14; ctx.fillRect(x0, Math.max(iy, 0) + 10, w, 22); ctx.fillStyle = '#fff'; ctx.fillText(t, x0 + 7, Math.max(iy, 0) + 25); ctx.fillStyle = 'rgba(11,16,32,.75)'; };
      if (sx - ix > 80) lab('Before', ix + 10);
      if (ix + iw - sx > 80) lab('After', ix + iw - 62);
      ctx.restore();
    }
    if (hover && S.tab === 'brush' && S.view === 'result') {
      ctx.save(); ctx.beginPath(); ctx.arc(hover.x, hover.y, S.brushSize / 2, 0, Math.PI * 2);
      ctx.strokeStyle = '#000'; ctx.lineWidth = 3; ctx.stroke();
      ctx.strokeStyle = S.brushMode === 'erase' ? '#f87171' : '#34d399'; ctx.lineWidth = 1.5; ctx.stroke();
      const inner = S.brushSize / 2 * (1 - S.brushSoft / 100 * 0.9);
      if (S.brushSoft > 3) { ctx.setLineDash([3, 3]); ctx.strokeStyle = 'rgba(255,255,255,.8)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(hover.x, hover.y, inner, 0, Math.PI * 2); ctx.stroke(); }
      ctx.restore();
    }
  }

  // ---------- subject box & export ----------
  function subjectBox(it) {
    if (it.bbox && it.bbox.ver === (it.editVer || 0)) return it.bbox;
    // measure on a small copy for speed
    const s = Math.min(1, 800 / Math.max(it.w, it.h)), w = Math.max(1, Math.round(it.w * s)), h = Math.max(1, Math.round(it.h * s));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(it.cut, 0, 0, w, h);
    const d = x.getImageData(0, 0, w, h).data;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) for (let xx = 0; xx < w; xx++) if (d[(y * w + xx) * 4 + 3] > 20) { if (xx < x0) x0 = xx; if (xx > x1) x1 = xx; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    it.bbox = x1 < 0 ? { ver: it.editVer || 0, empty: true } : { ver: it.editVer || 0, x: x0 / s, y: y0 / s, w: (x1 - x0 + 1) / s, h: (y1 - y0 + 1) / s };
    return it.bbox;
  }
  function cropRect(it) {
    const b = subjectBox(it); if (b.empty) return null;
    const m = it.look.crop.margin / 100 * Math.max(b.w, b.h);
    const x = Math.max(0, Math.floor(b.x - m)), y = Math.max(0, Math.floor(b.y - m));
    const x2 = Math.min(it.w, Math.ceil(b.x + b.w + m)), y2 = Math.min(it.h, Math.ceil(b.y + b.h + m));
    return { x, y, w: x2 - x, h: y2 - y };
  }
  // the crop box in "as shown" photo pixels (after flip); null when there is no crop
  function shownCrop(it) {
    const c = it.look.crop;
    if (c.on) { const r = cropRect(it); if (!r) return null; return it.look.flip ? { x: it.w - r.x - r.w, y: r.y, w: r.w, h: r.h } : r; }
    return c.rect;
  }
  function viewCropBox(it) {
    let r = shownCrop(it);
    if (!r && S.tab === 'crop') r = { x: 0, y: 0, w: it.w, h: it.h };
    if (!r) return null;
    const z = S.zoom; return { x: z.ox + r.x * z.scale, y: z.oy + r.y * z.scale, w: r.w * z.scale, h: r.h * z.scale };
  }
  function outputSize(it) {
    let r = { x: 0, y: 0, w: it.w, h: it.h };
    const sc = shownCrop(it); if (sc) r = sc;
    let s = 1; if (S.size && Math.max(r.w, r.h) > S.size) s = S.size / Math.max(r.w, r.h);
    return { r, s, W: Math.max(1, Math.round(r.w * s)), H: Math.max(1, Math.round(r.h * s)) };
  }
  function renderExport(it, fmt) {
    const { r, s, W, H } = outputSize(it);
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d');
    const ix = -r.x * s, iy = -r.y * s, iw = it.w * s, ih = it.h * s;
    const opaque = fmt === 'jpg';
    if (opaque && it.look.bg.type === 'none') { x.fillStyle = '#ffffff'; x.fillRect(0, 0, W, H); }
    paintBackground(x, it, 0, 0, W, H, ix, iy, iw, ih, true);
    paintCut(x, it, ix, iy, iw, ih, true);
    const v = it.look.fx.vignette; if (v && v.on) MSKMLooks.vignette(x, 0, 0, W, H, v.v);
    return c;
  }
  function toBlob(c, fmt) {
    const type = fmt === 'jpg' ? 'image/jpeg' : fmt === 'webp' ? 'image/webp' : 'image/png';
    return new Promise((res, rej) => c.toBlob((b) => b ? res(b) : rej(new Error('Export failed')), type, S.quality / 100));
  }
  function outName(it, fmt) { return it.name.replace(/\.[^.]+$/, '') + '-mskm.' + (fmt === 'jpg' ? 'jpg' : fmt); }
  function saveLater(blob, name, t0) {
    if (Date.now() - t0 < 3000) { saveBlob(blob, name); return; }
    const d = $('#readyDlg');
    $('#readyText').textContent = name + ' is ready (' + (blob.size / 1048576).toFixed(1) + ' MB).';
    $('#readySave').onclick = () => { saveBlob(blob, name); d.close(); };
    d.showModal();
  }
  function saveBlob(blob, name) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  async function downloadCurrent() {
    const it = S.cur; if (!it || it.status !== 'done') return;
    const btn = $('#btnDownload'); btn.disabled = true;
    const t0 = Date.now();
    try { const blob = await toBlob(renderExport(it, S.fmt), S.fmt); saveLater(blob, outName(it, S.fmt), t0); }
    catch (e) { toast('Could not save: ' + e.message, true); }
    btn.disabled = false;
  }
  async function downloadAll() {
    const done = S.items.filter((x) => x.status === 'done');
    if (!done.length) return;
    if (done.length === 1) { const p = S.cur; S.cur = done[0]; await downloadCurrent(); S.cur = p; return; }
    toast('Preparing ZIP of ' + done.length + ' photos…');
    const t0 = Date.now();
    try {
      const files = [];
      for (const it of done) {
        const b = await toBlob(renderExport(it, S.fmt), S.fmt);
        files.push({ name: outName(it, S.fmt), data: new Uint8Array(await b.arrayBuffer()) });
      }
      saveLater(MSKMZip.makeZip(files), 'MSKM-background-removed-' + new Date().toISOString().slice(0, 10) + '.zip', t0);
    } catch (e) { toast('ZIP failed: ' + e.message, true); }
  }

  // ---------- touch-up brush ----------
  let stroke = null;
  function imgPoint(px, py) {
    const z = S.zoom, it = S.cur;
    let x = (px - z.ox) / z.scale; const y = (py - z.oy) / z.scale;
    if (it && it.look.flip) x = it.w - x;
    return { x, y };
  }
  function strokeStart(px, py) {
    const it = S.cur; ensureEdit(it);
    if (!it.cov || it.cov.length !== it.alpha.length) it.cov = new Uint8Array(it.alpha.length);
    stroke = { base: it.alpha.slice(), x0: it.w, y0: it.h, x1: -1, y1: -1, last: null };
    strokeTo(px, py);
  }
  function strokeTo(px, py) {
    const it = S.cur, p = imgPoint(px, py), r = S.brushSize / 2 / S.zoom.scale;
    const pts = [];
    if (stroke.last) {
      const dx = p.x - stroke.last.x, dy = p.y - stroke.last.y, dist = Math.hypot(dx, dy), step = Math.max(0.5, r * 0.25);
      const n = Math.ceil(dist / step);
      for (let i = 1; i <= n; i++) pts.push({ x: stroke.last.x + dx * i / n, y: stroke.last.y + dy * i / n });
    } else pts.push(p);
    stroke.last = p;
    let bx0 = it.w, by0 = it.h, bx1 = -1, by1 = -1;
    const hard = 1 - (S.brushSoft / 100) * 0.9, erase = S.brushMode === 'erase';
    const cov = it.cov, A = it.alpha, base = stroke.base, D = it.rgba.data, W = it.w;
    for (const q of pts) {
      const x0 = Math.max(0, Math.floor(q.x - r)), x1 = Math.min(it.w - 1, Math.ceil(q.x + r));
      const y0 = Math.max(0, Math.floor(q.y - r)), y1 = Math.min(it.h - 1, Math.ceil(q.y + r));
      if (x1 < x0 || y1 < y0) continue;
      for (let y = y0; y <= y1; y++) {
        const dy = (y + 0.5 - q.y) / r, row = y * W;
        for (let x = x0; x <= x1; x++) {
          const dx = (x + 0.5 - q.x) / r, d = Math.sqrt(dx * dx + dy * dy);
          if (d >= 1) continue;
          let f = d <= hard ? 1 : 1 - (d - hard) / (1 - hard);
          f = f * f * (3 - 2 * f);
          const c = (f * 255) | 0, i = row + x;
          if (c <= cov[i]) continue;
          cov[i] = c;
          const b = base[i];
          const v = erase ? (b * (255 - c) / 255) : (b + (255 - b) * c / 255);
          A[i] = v; D[i * 4 + 3] = v;
        }
      }
      if (x0 < bx0) bx0 = x0; if (y0 < by0) by0 = y0; if (x1 > bx1) bx1 = x1; if (y1 > by1) by1 = y1;
    }
    if (bx1 < 0) return;
    it.cut.getContext('2d').putImageData(it.rgba, 0, 0, bx0, by0, bx1 - bx0 + 1, by1 - by0 + 1);
    stroke.x0 = Math.min(stroke.x0, bx0); stroke.y0 = Math.min(stroke.y0, by0);
    stroke.x1 = Math.max(stroke.x1, bx1); stroke.y1 = Math.max(stroke.y1, by1);
    draw();
  }
  function strokeEnd() {
    const it = S.cur, s = stroke; stroke = null;
    if (!it || !s || s.x1 < 0) return;
    const x = s.x0, y = s.y0, w = s.x1 - s.x0 + 1, h = s.y1 - s.y0 + 1, W = it.w;
    const before = new Uint8Array(w * h), after = new Uint8Array(w * h);
    for (let yy = 0; yy < h; yy++) {
      const o = (y + yy) * W + x;
      before.set(s.base.subarray(o, o + w), yy * w); after.set(it.alpha.subarray(o, o + w), yy * w);
      it.cov.fill(0, o, o + w);
    }
    it.undo.push({ x, y, w, h, before, after }); if (it.undo.length > 40) it.undo.shift();
    it.redo = []; bumpEdit(it);
  }
  function applyPatch(it, p, which) {
    ensureEdit(it);
    const src = p[which], W = it.w, D = it.rgba.data;
    for (let yy = 0; yy < p.h; yy++) for (let xx = 0; xx < p.w; xx++) {
      const i = (p.y + yy) * W + p.x + xx, v = src[yy * p.w + xx];
      it.alpha[i] = v; D[i * 4 + 3] = v;
    }
    it.cut.getContext('2d').putImageData(it.rgba, 0, 0, p.x, p.y, p.w, p.h);
  }
  function undo() { const it = S.cur; if (!it || !it.undo.length) return; const p = it.undo.pop(); applyPatch(it, p, 'before'); it.redo.push(p); bumpEdit(it); }
  function redo() { const it = S.cur; if (!it || !it.redo.length) return; const p = it.redo.pop(); applyPatch(it, p, 'after'); it.undo.push(p); bumpEdit(it); }
  function resetEdits() { const it = S.cur; if (!it) return; while (it.undo.length) { const p = it.undo.pop(); applyPatch(it, p, 'before'); } it.redo = []; bumpEdit(it); }
  function bumpEdit(it) { it.editVer = (it.editVer || 0) + 1; renderQueue(); updatePanel(); draw(); }

  // ---------- pointer handling ----------
  const pointers = new Map(); let gesture = null, spaceDown = false;
  function local(e) { const r = view.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
  function canBrush() { const it = S.cur; return S.tab === 'brush' && S.view === 'result' && it && it.status === 'done'; }
  view.addEventListener('pointerdown', (e) => {
    view.setPointerCapture(e.pointerId);
    const p = local(e); pointers.set(e.pointerId, p);
    if (pointers.size === 2) {
      if (stroke) { strokeEnd(); undo(); S.cur.redo = []; updatePanel(); }
      const [a, b] = Array.from(pointers.values());
      gesture = { type: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
      return;
    }
    if (pointers.size > 2) return;
    if (S.view === 'compare' && S.cur && S.cur.status === 'done' && !spaceDown && e.button === 0) { gesture = { type: 'cmp' }; setCmp(p.x); return; }
    if (S.tab === 'crop' && S.cur && S.cur.bitmap && !spaceDown && e.button === 0) { const g = cropHit(p); if (g) { gesture = g; return; } }
    if (S.tab === 'face' && S.cur && !spaceDown && e.button === 0) { gesture = { type: 'pan', x: p.x, y: p.y, tap: { x: p.x, y: p.y } }; return; }
    if (canBrush() && !spaceDown && e.button === 0) { gesture = { type: 'brush' }; strokeStart(p.x, p.y); return; }
    gesture = { type: 'pan', x: p.x, y: p.y };
  });
  view.addEventListener('pointermove', (e) => {
    const p = local(e);
    if (e.pointerType !== 'touch') { hover = p; if (S.tab === 'brush') draw(); }
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, p);
    if (!gesture) return;
    if (gesture.type === 'brush') strokeTo(p.x, p.y);
    else if (gesture.type === 'cmp') setCmp(p.x);
    else if (gesture.type === 'crop') cropDrag(p);
    else if (gesture.type === 'pan') { if (gesture.tap && Math.hypot(p.x - gesture.tap.x, p.y - gesture.tap.y) > 6) gesture.tap = null; S.zoom.ox += p.x - gesture.x; S.zoom.oy += p.y - gesture.y; gesture.x = p.x; gesture.y = p.y; S.zoom.fit = false; updateZoomText(); draw(); }
    else if (gesture.type === 'pinch' && pointers.size >= 2) {
      const [a, b] = Array.from(pointers.values());
      const d = Math.hypot(a.x - b.x, a.y - b.y), cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
      S.zoom.ox += cx - gesture.cx; S.zoom.oy += cy - gesture.cy;
      zoomAt(d / (gesture.d || d), cx, cy);
      gesture.d = d; gesture.cx = cx; gesture.cy = cy;
    }
  });
  const up = (e) => {
    pointers.delete(e.pointerId);
    if (gesture && gesture.type === 'brush') strokeEnd();
    if (gesture && gesture.type === 'pan' && gesture.tap && pointers.size === 0) faceTap(gesture.tap);
    if (gesture && gesture.type === 'crop') { updatePanel(); }
    if (pointers.size === 0) gesture = null;
    else if (gesture && gesture.type === 'pinch' && pointers.size === 1) { const p = Array.from(pointers.values())[0]; gesture = { type: 'pan', x: p.x, y: p.y }; }
  };
  view.addEventListener('pointerup', up); view.addEventListener('pointercancel', up);
  view.addEventListener('pointerleave', () => { hover = null; draw(); });
  view.addEventListener('wheel', (e) => { e.preventDefault(); const p = local(e); zoomAt(Math.exp(-e.deltaY * 0.0015), p.x, p.y); }, { passive: false });
  view.addEventListener('dblclick', () => { fitView(); draw(); });
  function setCmp(px) { const z = S.zoom, it = S.cur; S.cmp = Math.min(1, Math.max(0, (px - z.ox) / (it.w * z.scale))); draw(); }

  // ---------- crop box ----------
  const RATIOS = { '1:1': 1, '4:5': 4 / 5, '3:4': 3 / 4, '9:16': 9 / 16, '16:9': 16 / 9, '3:2': 3 / 2, '35:45': 35 / 45 };
  function ratioOf(it) { const r = it.look.crop.ratio; return r === 'orig' ? it.w / it.h : RATIOS[r] || 0; }
  function shownPoint(p) { const z = S.zoom; return { x: (p.x - z.ox) / z.scale, y: (p.y - z.oy) / z.scale }; }
  function cropHit(p) {
    const it = S.cur, b = viewCropBox(it); if (!b) return null;
    const near = 16, fixed = ratioOf(it) > 0;
    const L = Math.abs(p.x - b.x) < near, R = Math.abs(p.x - (b.x + b.w)) < near, T = Math.abs(p.y - b.y) < near, B = Math.abs(p.y - (b.y + b.h)) < near;
    const inX = p.x > b.x - near && p.x < b.x + b.w + near, inY = p.y > b.y - near && p.y < b.y + b.h + near;
    let mode = '';
    if ((L || R) && (T || B)) mode = (T ? 't' : 'b') + (L ? 'l' : 'r');
    else if (!fixed && (L || R) && inY) mode = L ? 'l' : 'r';
    else if (!fixed && (T || B) && inX) mode = T ? 't' : 'b';
    else if (p.x > b.x && p.x < b.x + b.w && p.y > b.y && p.y < b.y + b.h) mode = 'move';
    else return null;
    const start = shownCrop(it) || { x: 0, y: 0, w: it.w, h: it.h };
    if (it.look.crop.on) { it.look.crop.on = false; }
    return { type: 'crop', mode, start: Object.assign({}, start), p0: shownPoint(p) };
  }
  function cropDrag(p) {
    const it = S.cur, g = gesture, q = shownPoint(p), dx = q.x - g.p0.x, dy = q.y - g.p0.y, s = g.start, min = Math.max(16, Math.min(it.w, it.h) * 0.03);
    let x0 = s.x, y0 = s.y, x1 = s.x + s.w, y1 = s.y + s.h;
    if (g.mode === 'move') { const nx = Math.min(it.w - s.w, Math.max(0, s.x + dx)), ny = Math.min(it.h - s.h, Math.max(0, s.y + dy)); x0 = nx; y0 = ny; x1 = nx + s.w; y1 = ny + s.h; }
    else {
      if (g.mode.includes('l')) x0 = Math.min(x1 - min, Math.max(0, s.x + dx));
      if (g.mode.includes('r')) x1 = Math.max(x0 + min, Math.min(it.w, s.x + s.w + dx));
      if (g.mode.includes('t')) y0 = Math.min(y1 - min, Math.max(0, s.y + dy));
      if (g.mode.includes('b')) y1 = Math.max(y0 + min, Math.min(it.h, s.y + s.h + dy));
      const ar = ratioOf(it);
      if (ar > 0 && g.mode.length === 2) {
        // keep the shape: follow the larger change, anchored at the opposite corner
        let w = x1 - x0, h = y1 - y0;
        if (w / h > ar) w = h * ar; else h = w / ar;
        const maxW = g.mode.includes('l') ? (s.x + s.w) : (it.w - s.x), maxH = g.mode.includes('t') ? (s.y + s.h) : (it.h - s.y);
        if (w > maxW) { w = maxW; h = w / ar; } if (h > maxH) { h = maxH; w = h * ar; }
        if (g.mode.includes('l')) x0 = s.x + s.w - w; else x1 = x0 + w;
        if (g.mode.includes('t')) y0 = s.y + s.h - h; else y1 = y0 + h;
      }
    }
    it.look.crop.rect = { x: Math.round(x0), y: Math.round(y0), w: Math.round(x1 - x0), h: Math.round(y1 - y0) };
    draw();
  }
  function setRatio(r) {
    const it = S.cur; if (!it || !it.w) return;
    it.look.crop.ratio = r; it.look.crop.on = false;
    const ar = ratioOf(it);
    if (ar > 0) {
      const cur = it.look.crop.rect || { x: 0, y: 0, w: it.w, h: it.h };
      let w = cur.w, h = cur.h; if (w / h > ar) w = h * ar; else h = w / ar;
      if (w < it.w * 0.3 && h < it.h * 0.3) { w = it.w; h = w / ar; if (h > it.h) { h = it.h; w = h * ar; } }
      const cx = cur.x + cur.w / 2, cy = cur.y + cur.h / 2;
      const x = Math.min(it.w - w, Math.max(0, cx - w / 2)), y = Math.min(it.h - h, Math.max(0, cy - h / 2));
      it.look.crop.rect = { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
    }
    updatePanel(); draw();
  }

  // ---------- faces ----------
  function faceStatus(t) { $('#faceStatus').textContent = t; }
  async function findFaces(it, again) {
    if (!it || !it.bitmap || it.faceBusy) return;
    if (it.faces && !again) return;
    it.faceBusy = true;
    faceStatus(MSKMFace.isLoaded() ? 'Looking for faces…' : (window.MSKM_WEB ? 'Loading the face AI (about 10 MB, only the first time)…' : 'Loading the face AI…'));
    try {
      const prog = (d, t) => { if (S.cur === it && t) faceStatus('Loading the face AI: ' + Math.round(d / 1048576) + ' of ' + Math.round(t / 1048576) + ' MB…'); };
      const found = await MSKMFace.detect(it.bitmap, it.w, it.h, prog);
      if (S.cur === it) faceStatus('Looking for faces…');
      it.faces = found; it.layer = null;
    } catch (e) {
      it.faces = null;
      if (S.cur === it) faceStatus('The face AI could not start: ' + (e.message || e));
      it.faceBusy = false; return;
    }
    it.faceBusy = false;
    if (S.cur === it) { updateFaceStatus(); updatePanel(); draw(); }
  }
  function updateFaceStatus() {
    const it = S.cur; if (!it) return;
    if (it.faceBusy) return;
    if (!it.faces) { faceStatus('The AI finds the lips, cheeks, forehead and nose by itself.'); return; }
    const n = it.faces.length, on = chosenFaces(it).length;
    if (!n) faceStatus('No face found. Tap on a face in the photo to look there.');
    else faceStatus(n + (n === 1 ? ' face found' : ' faces found') + (on === n ? '' : ', ' + on + ' chosen') + '. Tap a face to choose it or leave it out.');
  }
  async function faceTap(tp) {
    const it = S.cur; if (!it || !it.bitmap || S.tab !== 'face' || S.view !== 'result') return;
    if (!it.faces) { await findFaces(it); }
    const q = imgPoint(tp.x, tp.y); if (q.x < 0 || q.y < 0 || q.x > it.w || q.y > it.h) return;
    const hit = (it.faces || []).find((f) => q.x >= f.box[0] && q.x <= f.box[2] && q.y >= f.box[1] && q.y <= f.box[3]);
    if (hit) { hit.off = !hit.off; it.layer = null; updateFaceStatus(); draw(); return; }
    if (it.faceBusy) return;
    it.faceBusy = true; faceStatus('Looking for a face where you tapped…');
    let f = null;
    try { f = await MSKMFace.detectAt(it.bitmap, it.w, it.h, q.x, q.y, it.faces || []); } catch (_) {}
    it.faceBusy = false;
    if (f) { it.faces = (it.faces || []).concat([f]); it.layer = null; updateFaceStatus(); draw(); }
    else { updateFaceStatus(); toast('No face found at that spot. Try tapping the middle of the face.'); }
  }
  function buildFaceRows() {
    const box = $('#faceRows');
    FACE_OPTS.forEach(([k, label, def]) => {
      const d = document.createElement('div'); d.className = 'fx-row'; d.dataset.face = k;
      d.innerHTML = '<label class="check"><input type="checkbox"> ' + label + '</label><div class="row"><label>Strength <output>' + def + '</output></label><input type="range" min="0" max="100" value="' + def + '"></div>';
      const cb = d.querySelector('input[type=checkbox]'), rg = d.querySelector('input[type=range]');
      cb.addEventListener('change', () => { const it = S.cur; if (!it) return; it.look.face[k].on = cb.checked; afterFace(it); });
      rg.addEventListener('input', () => { const it = S.cur; if (!it) return; it.look.face[k].v = +rg.value; it.look.face[k].on = true; afterFace(it); });
      box.appendChild(d);
    });
    const mk = (id, list, key) => {
      const el = $(id);
      list.forEach((c) => { const b = document.createElement('button'); b.className = 'sw'; b.style.background = c; b.dataset.color = c; b.title = c; el.appendChild(b); });
      el.addEventListener('click', (e) => { const c = e.target.dataset.color; const it = S.cur; if (!c || !it) return; it.look.face[key] = c; const o = key === 'lipColor' ? 'lip' : 'blush'; it.look.face[o].on = true; afterFace(it); });
    };
    mk('#blushColors', BLUSH_COLORS, 'blushColor'); mk('#lipColors', LIP_COLORS, 'lipColor');
    $('#lipCustom').addEventListener('input', (e) => { const it = S.cur; if (!it) return; it.look.face.lipColor = e.target.value; it.look.face.lip.on = true; afterFace(it); });
    $('#btnAutoBeauty').addEventListener('click', () => {
      const it = S.cur; if (!it) return;
      const f = it.look.face;
      Object.assign(f.glow, { on: true, v: 35 }); Object.assign(f.fair, { on: true, v: 25 }); Object.assign(f.smooth, { on: true, v: 45 });
      Object.assign(f.blush, { on: true, v: 25 }); Object.assign(f.eyes, { on: true, v: 30 });
      afterFace(it);
    });
    $('#faceReset').addEventListener('click', () => { const it = S.cur; if (!it) return; it.look.face = defaultFace(); afterFace(it); });
    $('#faceFind').addEventListener('click', () => { const it = S.cur; if (!it) return; it.faces = null; findFaces(it, true); });
  }
  function afterFace(it) {
    if (!it.faces) findFaces(it);
    else if (!chosenFaces(it).length) toast('No face is chosen. Tap a face in the photo first.', true);
    updatePanel(); draw();
  }
  function buildFxRows() {
    const box = $('#fxRows');
    MSKMLooks.EFFECTS.forEach((e) => {
      const d = document.createElement('div'); d.className = 'fx-row'; d.dataset.fx = e.id;
      const min = e.both ? -100 : 0;
      d.innerHTML = '<label class="check"><input type="checkbox"> ' + e.label + '</label><div class="row"><label>' + (e.both ? 'Less ← → More' : 'Strength') + ' <output>' + e.def + '</output></label><input type="range" min="' + min + '" max="100" value="' + e.def + '"></div>';
      const cb = d.querySelector('input[type=checkbox]'), rg = d.querySelector('input[type=range]');
      cb.addEventListener('change', () => { const it = S.cur; if (!it) return; it.look.fx[e.id].on = cb.checked; updatePanel(); draw(); });
      rg.addEventListener('input', () => { const it = S.cur; if (!it) return; it.look.fx[e.id].v = +rg.value; it.look.fx[e.id].on = true; updatePanel(); draw(); });
      box.appendChild(d);
    });
  }

  // ---------- panel ----------
  function buildSwatches() {
    const sw = $('#swatches');
    COLORS.forEach((c) => { const b = document.createElement('button'); b.className = 'sw'; b.style.background = c; b.dataset.color = c; b.title = c; sw.appendChild(b); });
    sw.addEventListener('click', (e) => { const c = e.target.dataset.color; if (c) setBg({ type: 'color', color: c }); });
    const gr = $('#gradients');
    GRADS.forEach((g, i) => { const b = document.createElement('button'); b.className = 'sw'; b.style.background = 'linear-gradient(135deg,' + g[0] + ',' + g[1] + ')'; b.dataset.grad = i; gr.appendChild(b); });
    gr.addEventListener('click', (e) => { const g = e.target.dataset.grad; if (g != null) setBg({ type: 'grad', grad: +g }); });
    const sc = $('#scenes');
    MSKMLooks.SCENES.forEach((scn, i) => {
      const c = document.createElement('canvas'); c.width = 120; c.height = 90;
      MSKMLooks.drawScene(i, c.getContext('2d'), 0, 0, 120, 90);
      const b = document.createElement('button'); b.className = 'scene'; b.dataset.scene = i; b.title = scn.name;
      b.style.backgroundImage = 'url(' + c.toDataURL('image/jpeg', 0.85) + ')'; b.innerHTML = '<span>' + scn.name + '</span>';
      sc.appendChild(b);
    });
    sc.addEventListener('click', (e) => { const b = e.target.closest('.scene'); if (b) setBg({ type: 'scene', scene: +b.dataset.scene }); });
  }
  function setBg(patch) {
    const it = S.cur; if (!it) return;
    if (patch.type === 'image' && !S.bgImage) { $('#bgInput').click(); return; }
    Object.assign(it.look.bg, patch); updatePanel(); draw();
  }
  function updatePanel() {
    const it = S.cur, done = it && it.status === 'done';
    const bg = it ? it.look.bg : defaultLook().bg;
    $$('#bgModes .bg-tile').forEach((b) => b.classList.toggle('on', b.dataset.bg === bg.type));
    $$('#swatches .sw').forEach((b) => b.classList.toggle('on', bg.type === 'color' && b.dataset.color === bg.color));
    $$('#gradients .sw').forEach((b) => b.classList.toggle('on', bg.type === 'grad' && +b.dataset.grad === bg.grad));
    $$('#scenes .scene').forEach((b) => b.classList.toggle('on', bg.type === 'scene' && +b.dataset.scene === bg.scene));
    $('#blurRow').hidden = bg.type !== 'blur'; $('#blurAmt').value = bg.blur;
    $('#picRow').hidden = bg.type !== 'image';
    if (bg.type === 'color' && !COLORS.includes(bg.color)) $('#customColor').value = bg.color;
    if (it) {
      $('#shadowOn').checked = it.look.shadow.on; $('#shadowStr').value = it.look.shadow.str;
      $('#cropOn').checked = it.look.crop.on; $('#cropMargin').value = it.look.crop.margin; $('#cropMarginOut').textContent = it.look.crop.margin + '%';
      $('#flipOn').checked = !!it.look.flip;
      const L = it.look;
      $$('#fxRows .fx-row').forEach((d) => { const f = L.fx[d.dataset.fx]; d.querySelector('input[type=checkbox]').checked = f.on; d.querySelector('input[type=range]').value = f.v; d.querySelector('output').textContent = f.v; d.classList.toggle('on', f.on); });
      $$('#faceRows .fx-row').forEach((d) => { const f = L.face[d.dataset.face]; d.querySelector('input[type=checkbox]').checked = f.on; d.querySelector('input[type=range]').value = f.v; d.querySelector('output').textContent = f.v; d.classList.toggle('on', f.on); });
      $$('#blushColors .sw').forEach((b) => b.classList.toggle('on', b.dataset.color === L.face.blushColor));
      $$('#lipColors .sw').forEach((b) => b.classList.toggle('on', b.dataset.color === L.face.lipColor));
      if (!LIP_COLORS.includes(L.face.lipColor)) $('#lipCustom').value = L.face.lipColor;
      $('#outlineOn').checked = L.outline.on; $('#outlineW').value = L.outline.w; $('#outlineColor').value = L.outline.color;
      $('#shadowOn').closest('.fx-row').classList.toggle('on', L.shadow.on); $('#outlineOn').closest('.fx-row').classList.toggle('on', L.outline.on); $('#flipOn').closest('.fx-row').classList.toggle('on', !!L.flip);
      $$('#ratios button').forEach((b) => b.classList.toggle('on', !L.crop.on && b.dataset.r === L.crop.ratio));
      updateFaceStatus();
    }
    $('#undo').disabled = !(done && it.undo.length); $('#redo').disabled = !(done && it.redo.length); $('#resetEdits').disabled = !(done && it.undo.length);
    $('#btnDownload').disabled = !done;
    if (done) { const o = outputSize(it); $('#outSize').textContent = 'Output: ' + o.W + ' × ' + o.H + ' px' + (it.downscaled ? ' (photo was larger than 25 MP and was reduced)' : ''); }
    else $('#outSize').textContent = it && it.status === 'error' ? 'This photo could not be processed.' : 'The download is ready once the background is removed.';
    $('#qualRow').hidden = S.fmt === 'png';
    $('#fmtHint').textContent = S.fmt === 'png' ? 'PNG keeps the background transparent (best quality).' : S.fmt === 'jpg' ? 'JPG has no transparency; a transparent background becomes white.' : 'WEBP keeps transparency with smaller files.';
    updateButtons();
  }
  function updateButtons() {
    const n = S.items.filter((x) => x.status === 'done').length;
    $('#btnZip').disabled = n === 0; $('#btnZip2').disabled = n < 2;
    $('#btnZip').title = n ? 'Download ' + n + ' finished photo(s)' : 'Nothing finished yet';
  }
  function setTab(t) {
    S.tab = t;
    stage.classList.toggle('face-mode', t === 'face'); stage.classList.toggle('crop-mode', t === 'crop');
    if ((t === 'face' || t === 'crop') && S.view !== 'result') setView('result');
    if (t === 'face' && S.cur && S.cur.bitmap) findFaces(S.cur);
    $$('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
    $$('.tab-body').forEach((b) => { b.hidden = b.dataset.body !== t; });
    if (t === 'brush' && S.view !== 'result') setView('result');
    if (t === 'brush' && S.cur && S.cur.status === 'done') ensureEdit(S.cur);
    updatePanel(); draw();
  }
  function setView(v) { S.view = v; $$('#viewSeg button').forEach((b) => b.classList.toggle('on', b.dataset.view === v)); draw(); }

  // ---------- wiring ----------
  function wire() {
    const fileInput = $('#fileInput');
    ['#btnAdd', '#btnChoose', '#queueAdd'].forEach((s) => $(s).addEventListener('click', () => fileInput.click()));
    $('#dropCard').addEventListener('click', (e) => { if (e.target === $('#dropCard') || e.target.closest('.hero-art')) fileInput.click(); });
    $('#dropCard').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
    fileInput.addEventListener('change', () => { addFiles(fileInput.files); fileInput.value = ''; });
    // drag & drop
    let dragDepth = 0;
    window.addEventListener('dragenter', (e) => { if (hasFiles(e)) { dragDepth++; $('#dropOverlay').hidden = false; } });
    window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('#dropOverlay').hidden = true; });
    window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
    window.addEventListener('drop', (e) => { e.preventDefault(); dragDepth = 0; $('#dropOverlay').hidden = true; if (e.dataTransfer && e.dataTransfer.files.length) addFiles(e.dataTransfer.files); });
    function hasFiles(e) { return e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files'); }
    // paste
    window.addEventListener('paste', (e) => {
      const items = Array.from((e.clipboardData && e.clipboardData.items) || []);
      const files = items.filter((i) => i.kind === 'file' && /^image\//.test(i.type)).map((i) => i.getAsFile()).filter(Boolean);
      if (files.length) { e.preventDefault(); addFiles(files); }
    });
    $('#brandHome').addEventListener('click', (e) => e.preventDefault());
    // background
    $('#bgModes').addEventListener('click', (e) => { const b = e.target.closest('.bg-tile'); if (b) setBg({ type: b.dataset.bg }); });
    $('#blurAmt').addEventListener('input', (e) => { if (S.cur) { S.cur.look.bg.blur = +e.target.value; draw(); } });
    $('#btnBgPick').addEventListener('click', () => $('#bgInput').click());
    $('#bgInput').addEventListener('change', async (e) => {
      const f = e.target.files[0]; e.target.value = ''; if (!f) return;
      try {
        const b = await createImageBitmap(f, { imageOrientation: 'from-image' });
        if (S.bgImage) S.bgImage.close();
        S.bgImage = b;
        if (S.bgImageURL) URL.revokeObjectURL(S.bgImageURL);
        S.bgImageURL = URL.createObjectURL(f);
        const tile = $('#bgModes .pic'); tile.classList.add('has'); tile.style.backgroundImage = 'url("' + S.bgImageURL + '")';
        setBg({ type: 'image' });
      } catch (_) { toast('That picture could not be opened', true); }
    });
    $('#customColor').addEventListener('input', (e) => setBg({ type: 'color', color: e.target.value }));
    $('#applyAll').addEventListener('click', () => {
      const it = S.cur; if (!it) return;
      S.items.forEach((x) => { if (x !== it) { x.look = cloneLook(it.look); x.blurCache = null; x.layer = null; x.shape = null; if (x.w !== it.w || x.h !== it.h) x.look.crop.rect = null; } });
      renderQueue(); toast('Background and effects copied to all ' + S.items.length + ' photos');
    });
    // effects
    $('#shadowOn').addEventListener('change', (e) => { if (S.cur) { S.cur.look.shadow.on = e.target.checked; draw(); } });
    $('#shadowStr').addEventListener('input', (e) => { if (S.cur) { S.cur.look.shadow.str = +e.target.value; if (!S.cur.look.shadow.on) { S.cur.look.shadow.on = true; $('#shadowOn').checked = true; } draw(); } });
    $('#cropOn').addEventListener('change', (e) => { if (S.cur) { S.cur.look.crop.on = e.target.checked; if (e.target.checked) S.cur.look.crop.rect = null; updatePanel(); draw(); } });
    $('#cropMargin').addEventListener('input', (e) => { if (S.cur) { S.cur.look.crop.margin = +e.target.value; S.cur.look.crop.on = true; S.cur.look.crop.rect = null; updatePanel(); draw(); } });
    $('#flipOn').addEventListener('change', (e) => { if (S.cur) { S.cur.look.flip = e.target.checked; updatePanel(); draw(); } });
    $('#outlineOn').addEventListener('change', (e) => { if (S.cur) { S.cur.look.outline.on = e.target.checked; updatePanel(); draw(); } });
    $('#outlineW').addEventListener('input', (e) => { if (S.cur) { S.cur.look.outline.w = +e.target.value; S.cur.look.outline.on = true; updatePanel(); draw(); } });
    $('#outlineColor').addEventListener('input', (e) => { if (S.cur) { S.cur.look.outline.color = e.target.value; S.cur.look.outline.on = true; updatePanel(); draw(); } });
    $('#fxReset').addEventListener('click', () => { const it = S.cur; if (!it) return; it.look.fx = MSKMLooks.defaults(); it.look.shadow.on = false; it.look.outline.on = false; updatePanel(); draw(); });
    $('#ratios').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setRatio(b.dataset.r); });
    $('#cropReset').addEventListener('click', () => { const it = S.cur; if (!it) return; it.look.crop.rect = null; it.look.crop.on = false; it.look.crop.ratio = 'free'; updatePanel(); draw(); });
    // brush
    $('#brushMode').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setBrushMode(b.dataset.mode); });
    $('#brushSize').addEventListener('input', (e) => { S.brushSize = +e.target.value; $('#brushSizeOut').textContent = S.brushSize; draw(); });
    $('#brushSoft').addEventListener('input', (e) => { S.brushSoft = +e.target.value; $('#brushSoftOut').textContent = S.brushSoft + '%'; draw(); });
    $('#ghost').addEventListener('change', (e) => { S.ghost = e.target.checked; draw(); });
    $('#undo').addEventListener('click', undo); $('#redo').addEventListener('click', redo);
    $('#resetEdits').addEventListener('click', resetEdits);
    // download
    $('#fmtSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; S.fmt = b.dataset.fmt; $$('#fmtSeg button').forEach((x) => x.classList.toggle('on', x === b)); updatePanel(); });
    $('#sizeSel').addEventListener('change', (e) => { S.size = +e.target.value; updatePanel(); });
    $('#quality').addEventListener('input', (e) => { S.quality = +e.target.value; $('#qualityOut').textContent = S.quality; });
    $('#btnDownload').addEventListener('click', downloadCurrent);
    $('#btnZip').addEventListener('click', downloadAll); $('#btnZip2').addEventListener('click', downloadAll);
    // tabs & view
    $('#tabs').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setTab(b.dataset.tab); });
    $('#viewSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { setView(b.dataset.view); if (b.dataset.view !== 'result' && S.tab === 'brush') setTab('bg'); } });
    $('#zoomIn').addEventListener('click', () => zoomAt(1.25)); $('#zoomOut').addEventListener('click', () => zoomAt(0.8));
    $('#zoomFit').addEventListener('click', () => { fitView(); draw(); });
    // dialogs
    $('#btnHelp').addEventListener('click', () => $('#helpDlg').showModal());
    $('#btnSettings').addEventListener('click', () => {
      $('#setEngine').value = S.settings.engine; $('#setEdges').checked = S.settings.edges; $('#setClean').checked = S.settings.clean;
      $('#reprocess').disabled = !(S.cur && (S.cur.status === 'done' || S.cur.status === 'error'));
      $('#settingsDlg').showModal();
    });
    $('#setEngine').addEventListener('change', (e) => {
      S.settings.engine = e.target.value; saveSettings();
      if (worker) { S.ready = false; setEngine('Switching AI engine…'); worker.postMessage({ type: 'init', prefer: S.settings.engine }); }
    });
    $('#setEdges').addEventListener('change', (e) => { S.settings.edges = e.target.checked; saveSettings(); });
    $('#setClean').addEventListener('change', (e) => { S.settings.clean = e.target.checked; saveSettings(); });
    $('#reprocess').addEventListener('click', () => {
      const it = S.cur; if (!it || !it.bitmap) return;
      releaseEdit(it); it.cut = null; it.status = 'queued'; it.undo = []; it.redo = []; it.editVer = (it.editVer || 0) + 1;
      $('#settingsDlg').close(); renderQueue(); select(it); pump();
    });
    // keyboard
    window.addEventListener('keydown', (e) => {
      if (e.target.closest && e.target.closest('input, select, textarea, dialog[open]')) return;
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
      else if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); redo(); }
      else if (e.ctrlKey || e.metaKey || e.altKey) return;
      else if (k === ' ') { spaceDown = true; e.preventDefault(); }
      else if (k === 'e') { setTab('brush'); setBrushMode('erase'); }
      else if (k === 'r') { setTab('brush'); setBrushMode('restore'); }
      else if (k === '[') { setSize(S.brushSize - 6); }
      else if (k === ']') { setSize(S.brushSize + 6); }
      else if (k === '0') { fitView(); draw(); }
      else if (k === 'arrowright' || k === 'arrowleft') {
        const i = S.items.indexOf(S.cur), n = S.items.length; if (n > 1) select(S.items[(i + (k === 'arrowright' ? 1 : n - 1)) % n]);
      }
    });
    window.addEventListener('keyup', (e) => { if (e.key === ' ') spaceDown = false; });
    window.addEventListener('beforeunload', (e) => { if (S.items.some((x) => x.status === 'done' && x.undo.length)) { e.preventDefault(); e.returnValue = ''; } });
  }
  function setBrushMode(m) { S.brushMode = m; $$('#brushMode button').forEach((b) => b.classList.toggle('on', b.dataset.mode === m)); draw(); }
  function setSize(v) { S.brushSize = Math.max(4, Math.min(200, v)); $('#brushSize').value = S.brushSize; $('#brushSizeOut').textContent = S.brushSize; draw(); }

  buildSwatches(); buildFaceRows(); buildFxRows(); wire(); updatePanel();
  // Web version: the AI (about 112 MB the first time) only downloads once someone adds a photo
  if (window.MSKM_WEB) setEngine('AI loads when you add a photo', 'ready'); else startWorker();
  // for automated self-tests
  window.MSKM = { S, addFiles, renderExport, toBlob, select, setTab, setView, setBg, downloadAll, strokeStart, strokeTo, strokeEnd, undo, redo, findFaces, faceTap, setRatio, updatePanel, draw };
})();
