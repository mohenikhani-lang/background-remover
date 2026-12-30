/* MSKM Background Remover - AI worker
 * Developed by: Muhammad Shoaib Khan (MSKM)
 * Runs the cut-out model (BiRefNet Lite, MIT) with ONNX Runtime Web, fully offline.
 */
'use strict';
const BASE = new URL('../', self.location.href).href; // .../assets/
// Build settings: the offline zip loads one model file; the web build loads parts listed in a manifest.
const CFG = { runtime: 'vendor/ort/ort.wasm.min.js', model: '', manifest: 'model/manifest.json', gpu: false };
importScripts(BASE + CFG.runtime, BASE + 'js/refine.js');

const MODEL_URL = BASE + CFG.model;
const SIZE = 512;
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];
const WORK_MAX = 2048; // edge refinement resolution (long side)

let session = null, engine = 'none', modelBytes = null;

function post(type, data, transfer) { self.postMessage(Object.assign({ type }, data || {}), transfer || []); }

async function sha256(buf) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', buf));
  return Array.from(h, (b) => b.toString(16).padStart(2, '0')).join('');
}
// Web build: download each part once, check it, keep it in the browser cache for next visits.
async function fetchParts() {
  const man = await (await fetch(BASE + CFG.manifest, { cache: 'no-cache' })).json();
  let cache = null;
  try {
    cache = await caches.open('mskm-bgr-' + man.version);
    for (const k of await caches.keys()) if (k.startsWith('mskm-bgr-') && k !== 'mskm-bgr-' + man.version) caches.delete(k);
  } catch (_) { cache = null; }
  const wasmParts = man.wasmParts || [man.wasm];
  const files = wasmParts.concat(man.parts);
  const total = files.reduce((a, f) => a + f.size, 0);
  let done = 0;
  const bufs = [];
  for (const f of files) {
    const url = BASE + f.path;
    let buf = null, fromCache = false;
    if (cache) {
      try {
        const hit = await cache.match(url);
        if (hit) { buf = await hit.arrayBuffer(); fromCache = true; if (buf.byteLength !== f.size) buf = null; }
      } catch (_) { buf = null; }
    }
    if (!buf) {
      fromCache = false;
      for (let attempt = 0; attempt < 3 && !buf; attempt++) {
        try {
          const res = await fetch(url, { cache: 'no-cache' });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          const reader = res.body.getReader(), out = new Uint8Array(f.size);
          let got = 0;
          for (;;) {
            const { done: end, value } = await reader.read();
            if (end) break;
            if (got + value.length > f.size) throw new Error('file larger than expected');
            out.set(value, got); got += value.length;
            post('progress', { stage: 'model', loaded: done + got, total, cached: false });
          }
          if (got !== f.size) throw new Error('download incomplete');
          if ((await sha256(out)) !== f.sha256) throw new Error('download damaged');
          buf = out.buffer;
          if (cache) { try { await cache.put(url, new Response(buf.slice(0))); } catch (_) {} }
        } catch (e) { if (attempt === 2) throw new Error('Could not download ' + f.path + ' (' + e.message + '). Check the internet and reload.'); }
      }
    }
    done += f.size;
    post('progress', { stage: 'model', loaded: done, total, cached: fromCache });
    bufs.push(buf);
  }
  const join = (list, size) => { const all = new Uint8Array(size); let o = 0; for (const b of list) { all.set(new Uint8Array(b), o); o += b.byteLength; } return all; };
  const nw = wasmParts.length;
  ort.env.wasm.wasmBinary = join(bufs.slice(0, nw), wasmParts.reduce((a, f) => a + f.size, 0)).buffer;
  return join(bufs.slice(nw), man.parts.reduce((a, f) => a + f.size, 0));
}

async function fetchModel() {
  if (modelBytes) return modelBytes;
  if (CFG.manifest) { modelBytes = await fetchParts(); return modelBytes; }
  const res = await fetch(MODEL_URL);
  if (!res.ok) throw new Error('Model file not found (' + res.status + ')');
  const total = +res.headers.get('content-length') || 191877254;
  const reader = res.body.getReader();
  const buf = new Uint8Array(total);
  let got = 0, chunks = [], overflow = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!overflow && got + value.length <= total) buf.set(value, got);
    else { overflow = true; chunks.push(value); }
    got += value.length;
    post('progress', { stage: 'model', loaded: got, total });
  }
  if (overflow) { // content-length was wrong; rebuild
    const all = new Uint8Array(got); all.set(buf.subarray(0, total)); let o = total;
    for (const c of chunks) { all.set(c, o); o += c.length; }
    modelBytes = all;
  } else modelBytes = got === total ? buf : buf.subarray(0, got);
  return modelBytes;
}

async function makeSession(prefer) {
  const bytes = await fetchModel();
  ort.env.wasm.wasmPaths = BASE + 'vendor/ort/';
  const cores = self.navigator.hardwareConcurrency || 4;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, Math.min(8, cores)) : 1;
  ort.env.logLevel = 'error';
  const order = prefer === 'gpu' && CFG.gpu ? ['webgpu', 'wasm'] : ['wasm'];
  let lastErr = null;
  for (const ep of order) {
    if (ep === 'webgpu') {
      if (!self.navigator.gpu) continue;
      try { const ad = await self.navigator.gpu.requestAdapter(); if (!ad) continue; } catch (e) { continue; }
    }
    try {
      post('progress', { stage: 'init', engine: ep });
      const s = await ort.InferenceSession.create(bytes, { executionProviders: [ep], graphOptimizationLevel: 'all' });
      // sanity run: GPU drivers sometimes return garbage; fall back if so
      const test = await runModel(s, new Float32Array(3 * SIZE * SIZE).fill(0.1));
      let bad = false;
      for (let i = 0; i < test.length; i += 997) if (!Number.isFinite(test[i])) { bad = true; break; }
      if (bad) throw new Error('engine returned invalid numbers');
      session = s; engine = ep;
      return;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('No AI engine available in this browser');
}

async function runModel(s, chw) {
  const input = new ort.Tensor('float32', chw, [1, 3, SIZE, SIZE]);
  const feeds = {}; feeds[s.inputNames[0]] = input;
  const out = await s.run(feeds);
  const t = out[s.outputNames[s.outputNames.length - 1]];
  const data = t.data instanceof Float32Array ? t.data : Float32Array.from(t.data);
  return data;
}

function pixels(bitmap, w, h) {
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h).data;
}

async function segment(msg) {
  const { id, bitmap, opts } = msg;
  const W = bitmap.width, H = bitmap.height;
  const t0 = performance.now();
  // model input
  const small = pixels(bitmap, SIZE, SIZE);
  const chw = new Float32Array(3 * SIZE * SIZE), plane = SIZE * SIZE;
  for (let i = 0, j = 0; i < plane; i++, j += 4) {
    chw[i] = (small[j] / 255 - MEAN[0]) / STD[0];
    chw[plane + i] = (small[j + 1] / 255 - MEAN[1]) / STD[1];
    chw[2 * plane + i] = (small[j + 2] / 255 - MEAN[2]) / STD[2];
  }
  post('progress', { stage: 'ai', id });
  const logits = await runModel(session, chw);
  const prob = new Float32Array(plane);
  for (let i = 0; i < plane; i++) prob[i] = 1 / (1 + Math.exp(-logits[i]));
  const t1 = performance.now();
  post('progress', { stage: 'edges', id });
  const s = Math.min(1, WORK_MAX / Math.max(W, H));
  const w = Math.max(1, Math.round(W * s)), h = Math.max(1, Math.round(H * s));
  const full = pixels(bitmap, W, H);
  const work = s === 1 ? full : pixels(bitmap, w, h);
  bitmap.close && bitmap.close();
  const rgba = MSKMRefine.refine(full, W, H, work, w, h, prob, SIZE, SIZE, opts || {});
  const t2 = performance.now();
  post('done', { id, w: W, h: H, rgba, engine, aiMs: Math.round(t1 - t0), edgeMs: Math.round(t2 - t1) }, [rgba.buffer]);
}

let chain = Promise.resolve();
self.onmessage = (e) => {
  const msg = e.data;
  chain = chain.then(async () => {
    try {
      if (msg.type === 'init') {
        const want = msg.prefer === 'gpu' && CFG.gpu ? 'gpu' : 'cpu';
        if (!session || (want === 'cpu' && engine !== 'wasm') || (want === 'gpu' && engine !== 'webgpu')) {
          if (session) { try { await session.release(); } catch (_) {} session = null; }
          await makeSession(want);
        }
        post('ready', { engine, threads: ort.env.wasm.numThreads, isolated: self.crossOriginIsolated });
      } else if (msg.type === 'segment') {
        if (!session) await makeSession('cpu');
        await segment(msg);
      }
    } catch (err) {
      post('error', { id: msg.id, message: String((err && err.message) || err), during: msg.type });
    }
  });
};
