/* MSKM Background Remover - face finder and face retouch
 * Developed by: Muhammad Shoaib Khan (MSKM)
 * Face landmarks: MediaPipe Face Mesh (Apache-2.0), runs in the browser. Photos are never uploaded.
 * The retouch (glow, fairer skin, smooth skin, blush, lipstick, bright eyes) is MSKM's own code.
 */
(function () {
  'use strict';
  const CFG = window.MSKM_FACE_CFG || { base: 'assets/vendor/facemesh/', manifest: '' };

  // ---- landmark groups (MediaPipe 468/478 point face mesh) ----
  const OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
  const LIPS_OUT = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185];
  const LIPS_IN = [78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 415, 310, 311, 312, 13, 82, 81, 80, 191];
  const EYE_L = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246];
  const EYE_R = [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466];
  const BROW_L = [70, 63, 105, 66, 107, 55, 65, 52, 53, 46];
  const BROW_R = [300, 293, 334, 296, 336, 285, 295, 282, 283, 276];
  const NOSTRILS = [[79, 166, 75, 60, 20, 238, 239, 241, 125, 19, 1, 44], [309, 392, 305, 290, 250, 458, 459, 461, 354, 19, 1, 274]];

  // ---------- loading the face AI ----------
  let fm = null, loading = null, pending = null, chain = Promise.resolve();
  function addScript(src) {
    return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(s); });
  }
  async function sha256(buf) {
    if (!crypto.subtle) return '';
    const h = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(h)).map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  async function fetchParts(list, cacheName, onProgress, done0, total) {
    let cache = null; try { cache = await caches.open(cacheName); } catch (_) {}
    const bufs = []; let done = done0;
    for (const p of list) {
      const url = CFG.base + p.path; let buf = null;
      if (cache) { const r = await cache.match(url); if (r) { buf = await r.arrayBuffer(); if (buf.byteLength !== p.size) buf = null; } }
      for (let tries = 0; !buf && tries < 3; tries++) {
        try {
          const r = await fetch(url, { cache: 'no-cache' }); if (!r.ok) throw new Error('HTTP ' + r.status);
          const b = await r.arrayBuffer();
          if (b.byteLength !== p.size) throw new Error('damaged download');
          if (p.sha256) { const h = await sha256(b); if (h && h !== p.sha256) throw new Error('damaged download'); }
          buf = b; if (cache) { try { await cache.put(url, new Response(b)); } catch (_) {} }
        } catch (e) { if (tries === 2) throw e; }
      }
      bufs.push(buf); done += p.size; onProgress && onProgress(done, total);
    }
    return bufs;
  }
  function load(onProgress) {
    if (fm) return Promise.resolve(fm);
    if (loading) return loading;
    loading = (async () => {
      const urls = {};
      if (CFG.manifest) {
        const man = await (await fetch(CFG.base + CFG.manifest, { cache: 'no-cache' })).json();
        const total = man.files.reduce((a, f) => a + f.parts.reduce((b, p) => b + p.size, 0), 0);
        let done = 0;
        for (const f of man.files) {
          const bufs = await fetchParts(f.parts, 'mskm-face-' + man.version, onProgress, done, total);
          done += f.parts.reduce((b, p) => b + p.size, 0);
          urls[f.name] = URL.createObjectURL(new Blob(bufs, { type: /\.wasm$/.test(f.name) ? 'application/wasm' : 'application/octet-stream' }));
        }
        try { (await caches.keys()).forEach((k) => { if (/^mskm-face-/.test(k) && k !== 'mskm-face-' + man.version) caches.delete(k); }); } catch (_) {}
      }
      await addScript(CFG.base + 'face_mesh.js');
      const map = (f) => {
        const name = f.replace('face_mesh_solution_wasm_bin', 'face_mesh_solution_simd_wasm_bin');
        return urls[name] || CFG.base + name;
      };
      const m = new window.FaceMesh({ locateFile: map });
      m.setOptions({ maxNumFaces: 6, refineLandmarks: true, staticImageMode: true, minDetectionConfidence: 0.5, minTrackingConfidence: 0.5 });
      m.onResults((r) => { const p = pending; pending = null; if (p) p(r); });
      await m.initialize();
      fm = m; return m;
    })();
    loading.catch(() => { loading = null; });
    return loading;
  }
  function run(canvas) {
    const job = chain.then(() => new Promise((res, rej) => {
      pending = res;
      fm.send({ image: canvas }).catch((e) => { pending = null; rej(e); });
    }));
    chain = job.catch(() => {});
    return job;
  }

  // ---------- finding faces ----------
  function boxOf(pts) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < pts.length; i += 2) { const x = pts[i], y = pts[i + 1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    return [x0, y0, x1, y1];
  }
  function iou(a, b) {
    const x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]), x2 = Math.min(a[2], b[2]), y2 = Math.min(a[3], b[3]);
    const i = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
    return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i);
  }
  async function detectIn(img, x, y, w, h) {
    const s = Math.min(1, 1024 / Math.max(w, h));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * s)); c.height = Math.max(1, Math.round(h * s));
    c.getContext('2d').drawImage(img, x, y, w, h, 0, 0, c.width, c.height);
    const r = await run(c);
    return (r.multiFaceLandmarks || []).map((L) => {
      const pts = new Float32Array(L.length * 2);
      for (let i = 0; i < L.length; i++) { pts[i * 2] = x + L[i].x * w; pts[i * 2 + 1] = y + L[i].y * h; }
      return { pts, box: boxOf(pts) };
    });
  }
  function addUnique(list, f) {
    const fw = f.box[2] - f.box[0];
    if (fw < 12) return false;
    const dup = list.find((g) => iou(g.box, f.box) > 0.3);
    if (dup) { if ((f.box[2] - f.box[0]) > (dup.box[2] - dup.box[0])) { dup.pts = f.pts; dup.box = f.box; } return false; }
    list.push(f); return true;
  }
  // whole photo plus overlapping tiles, so small faces in group photos are found too
  async function detect(img, W, H, onProgress) {
    await load(onProgress);
    const faces = [], tiles = [[0, 0, W, H]];
    const S = Math.round(Math.min(W, H) * 0.6), step = Math.round(S * 0.6);
    if (S > 160) {
      for (let y = 0; ; y += step) {
        for (let x = 0; ; x += step) { tiles.push([Math.min(x, W - S), Math.min(y, H - S), S, S]); if (x + S >= W) break; }
        if (y + S >= H) break;
      }
    }
    for (const t of tiles) for (const f of await detectIn(img, t[0], t[1], t[2], t[3])) addUnique(faces, f);
    faces.sort((a, b) => a.box[0] - b.box[0]);
    return faces;
  }
  // a face the first pass missed: look around the spot the person tapped
  async function detectAt(img, W, H, px, py, known) {
    await load();
    const m = Math.min(W, H);
    for (const k of [0.22, 0.35, 0.5, 0.75]) {
      const s = Math.round(m * k), x = Math.max(0, Math.min(W - s, Math.round(px - s / 2))), y = Math.max(0, Math.min(H - s, Math.round(py - s / 2)));
      const found = await detectIn(img, x, y, s, s);
      const hit = found.find((f) => px >= f.box[0] && px <= f.box[2] && py >= f.box[1] && py <= f.box[3]);
      if (hit && !known.some((g) => iou(g.box, hit.box) > 0.3)) return hit;
    }
    return null;
  }

  // ---------- retouch ----------
  function blurPlane(src, w, h, r) {
    if (r < 1) return src;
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
  function gauss(src, w, h, r) { let o = src; for (let k = 0; k < 3; k++) o = blurPlane(o, w, h, Math.max(1, Math.round(r / 1.7))); return o; }
  function hexRGB(h) { const n = parseInt(String(h || '#000').slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);

  // polygon masks rasterised inside the face's working box
  function polyMask(P, idx, rx, ry, w, h, grow) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d', { willReadFrequently: true });
    x.fillStyle = '#fff'; x.strokeStyle = '#fff'; x.lineJoin = 'round';
    const groups = Array.isArray(idx[0]) ? idx : [idx];
    for (const g of groups) {
      x.beginPath();
      g.forEach((k, i) => { const X = P[k * 2] - rx, Y = P[k * 2 + 1] - ry; if (i) x.lineTo(X, Y); else x.moveTo(X, Y); });
      x.closePath(); x.fill();
      if (grow > 0) { x.lineWidth = grow * 2; x.stroke(); }
    }
    const d = x.getImageData(0, 0, w, h).data, m = new Float32Array(w * h);
    for (let i = 0; i < m.length; i++) m[i] = d[i * 4 + 3] / 255;
    return m;
  }
  const pt = (P, k) => [P[k * 2], P[k * 2 + 1]];
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

  /* Retouches the RGB of `img` (ImageData) in place.
     faces: [{pts}] in full-size photo pixels; scale maps them onto img (img may be smaller for the preview).
     o: { glow, fair, smooth, blush, blushColor, lip, lipColor, eyes } each 0..100 */
  function retouch(img, scale, faces, o) {
    const W = img.width, H = img.height, D = img.data;
    const any = ['glow', 'fair', 'smooth', 'blush', 'lip', 'eyes'].some((k) => o[k] > 0);
    if (!any) return;
    for (const f of faces) {
      const P = new Float32Array(f.pts.length); for (let i = 0; i < P.length; i++) P[i] = f.pts[i] * scale;
      const fw = dist(pt(P, 234), pt(P, 454)) || 1, fh = dist(pt(P, 10), pt(P, 152)) || 1;
      const b = boxOf(P), pad = 0.22 * Math.max(fw, fh);
      const rx = Math.max(0, Math.floor(b[0] - pad)), ry = Math.max(0, Math.floor(b[1] - pad * 1.3));
      const rw = Math.min(W, Math.ceil(b[2] + pad)) - rx, rh = Math.min(H, Math.ceil(b[3] + pad)) - ry;
      if (rw < 8 || rh < 8) continue;
      const n = rw * rh;
      // copy the working box
      const R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n), A = new Float32Array(n);
      for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) { const i = y * rw + x, j = ((ry + y) * W + rx + x) * 4; R[i] = D[j]; G[i] = D[j + 1]; B[i] = D[j + 2]; A[i] = D[j + 3]; }
      // masks
      const oval = gauss(polyMask(P, OVAL, rx, ry, rw, rh, 0), rw, rh, fw * 0.035);
      const eyes = polyMask(P, [EYE_L, EYE_R], rx, ry, rw, rh, fw * 0.03);
      const brows = polyMask(P, [BROW_L, BROW_R], rx, ry, rw, rh, fw * 0.025);
      const lipsOut = polyMask(P, LIPS_OUT, rx, ry, rw, rh, 0), lipsIn = polyMask(P, LIPS_IN, rx, ry, rw, rh, 0);
      const nostr = polyMask(P, NOSTRILS, rx, ry, rw, rh, 0);
      const holes0 = new Float32Array(n);
      for (let i = 0; i < n; i++) holes0[i] = Math.min(1, eyes[i] + brows[i] + lipsOut[i] + nostr[i] * 0.6);
      const holes = gauss(holes0, rw, rh, fw * 0.02);
      // skin colour likelihood from samples on the cheeks, forehead and chin
      const samples = [50, 280, 151, 9, 205, 425, 199, 36, 266].map((k) => pt(P, k));
      const sr = Math.max(2, Math.round(fw * 0.03));
      const cbs = [], crs = [], ys = [];
      for (const [sx, sy] of samples) {
        for (let dy = -sr; dy <= sr; dy += Math.max(1, sr >> 1)) for (let dx = -sr; dx <= sr; dx += Math.max(1, sr >> 1)) {
          const x = Math.round(sx - rx + dx), y = Math.round(sy - ry + dy); if (x < 0 || y < 0 || x >= rw || y >= rh) continue;
          const i = y * rw + x, r = R[i], g = G[i], bl = B[i];
          ys.push(0.299 * r + 0.587 * g + 0.114 * bl); cbs.push(-0.1687 * r - 0.3313 * g + 0.5 * bl); crs.push(0.5 * r - 0.4187 * g - 0.0813 * bl);
        }
      }
      const med = (a) => { const s = a.slice().sort((p, q) => p - q); return s[s.length >> 1] || 0; };
      const mY = med(ys), mCb = med(cbs), mCr = med(crs);
      const mad = (a, m) => med(a.map((v) => Math.abs(v - m)));
      const sC = Math.max(7, 2.6 * Math.max(mad(cbs, mCb), mad(crs, mCr)) * 1.48);
      const like = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const r = R[i], g = G[i], bl = B[i], Y = 0.299 * r + 0.587 * g + 0.114 * bl;
        const cb = -0.1687 * r - 0.3313 * g + 0.5 * bl, cr = 0.5 * r - 0.4187 * g - 0.0813 * bl;
        const d2 = ((cb - mCb) ** 2 + (cr - mCr) ** 2) / (2 * sC * sC);
        let l = Math.exp(-d2);
        if (Y < mY * 0.38) l *= Math.max(0, (Y / (mY * 0.38)));
        like[i] = l;
      }
      const likeS = gauss(like, rw, rh, fw * 0.012);
      const skin = new Float32Array(n), face = new Float32Array(n), wide = new Float32Array(n);
      const ovalWide = gauss(polyMask(P, OVAL, rx, ry, rw, rh, fw * 0.12), rw, rh, fw * 0.14);
      for (let i = 0; i < n; i++) {
        const al = A[i] / 255;
        face[i] = oval[i] * (1 - holes[i]) * al;
        skin[i] = face[i] * Math.min(1, likeS[i] * 1.25);
        wide[i] = Math.max(skin[i], ovalWide[i] * (1 - holes[i]) * al * Math.min(1, likeS[i] * 1.25));
      }

      // 1) smooth skin: edge-aware smoothing (guided filter) on the skin only
      if (o.smooth > 0) {
        const s = o.smooth / 100, r = Math.max(2, Math.round(fw * (0.012 + 0.018 * s))), eps = (5 + 16 * s) ** 2;
        for (const C of [R, G, B]) {
          const mI = blurPlane(C, rw, rh, r), II = new Float32Array(n);
          for (let i = 0; i < n; i++) II[i] = C[i] * C[i];
          const mII = blurPlane(II, rw, rh, r), a = new Float32Array(n), bb = new Float32Array(n);
          for (let i = 0; i < n; i++) { const v = mII[i] - mI[i] * mI[i]; a[i] = v / (v + eps); bb[i] = mI[i] - a[i] * mI[i]; }
          const ma = blurPlane(a, rw, rh, r), mb = blurPlane(bb, rw, rh, r);
          for (let i = 0; i < n; i++) { const q = ma[i] * C[i] + mb[i], t = skin[i] * s * 0.9; C[i] = C[i] + (q - C[i]) * t; }
        }
      }
      // 2) fairer skin: lift the tone, a touch less yellow, keep it natural
      if (o.fair > 0) {
        const s = o.fair / 100;
        for (let i = 0; i < n; i++) {
          const t = wide[i] * s; if (t < 0.002) continue;
          const lift = 0.22 * t;
          let r = 255 - (255 - R[i]) * (1 - lift), g = 255 - (255 - G[i]) * (1 - lift), bl = 255 - (255 - B[i]) * (1 - lift * 1.08);
          const Y = 0.299 * r + 0.587 * g + 0.114 * bl, k = 0.12 * t;
          r += (Y - r) * k; g += (Y - g) * k; bl += (Y - bl) * k;
          R[i] = r; G[i] = g; B[i] = bl + 2.5 * t;
        }
      }
      // 3) glow: soft light on forehead, nose, cheekbones and chin plus an even bloom
      if (o.glow > 0) {
        const s = o.glow / 100;
        const spots = [[151, 0.16, 1], [9, 0.08, 0.8], [197, 0.06, 0.9], [4, 0.05, 0.7], [116, 0.11, 0.9], [345, 0.11, 0.9], [200, 0.08, 0.6]];
        const hl = new Float32Array(n);
        for (const [k, sg, wgt] of spots) {
          const [cx, cy] = pt(P, k), sd = sg * fw, x0 = Math.max(0, Math.floor(cx - rx - 3 * sd)), x1 = Math.min(rw - 1, Math.ceil(cx - rx + 3 * sd));
          const y0 = Math.max(0, Math.floor(cy - ry - 3 * sd)), y1 = Math.min(rh - 1, Math.ceil(cy - ry + 3 * sd));
          for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
            const dx = x + rx - cx, dy = y + ry - cy, v = wgt * Math.exp(-(dx * dx + dy * dy) / (2 * sd * sd)), i = y * rw + x;
            if (v > hl[i]) hl[i] = v;
          }
        }
        const Ys = new Float32Array(n);
        for (let i = 0; i < n; i++) Ys[i] = (0.299 * R[i] + 0.587 * G[i] + 0.114 * B[i]) * skin[i];
        const bloom = gauss(Ys, rw, rh, fw * 0.06), sk = gauss(skin, rw, rh, fw * 0.06);
        for (let i = 0; i < n; i++) {
          if (skin[i] < 0.002) continue;
          const bl = sk[i] > 0.01 ? bloom[i] / sk[i] : 0;
          const k = Math.min(0.7, s * skin[i] * (0.26 * hl[i] + 0.09 * (bl / 255)));
          R[i] = 255 - (255 - R[i]) * (1 - k); G[i] = 255 - (255 - G[i]) * (1 - k * 0.97); B[i] = 255 - (255 - B[i]) * (1 - k * 0.92);
        }
      }
      // 4) blush on the cheeks
      if (o.blush > 0) {
        const s = o.blush / 100, C = hexRGB(o.blushColor || '#e2687e');
        const sides = [[33, 61, 234], [263, 291, 454]];
        const wmap = new Float32Array(n);
        for (const [eo, mc, sd] of sides) {
          const E = pt(P, eo), M = pt(P, mc), Sd = pt(P, sd);
          const mid = [(E[0] + M[0]) / 2, (E[1] + M[1]) / 2];
          const cx = mid[0] + (Sd[0] - mid[0]) * 0.22, cy = mid[1] + (Sd[1] - mid[1]) * 0.22 - fh * 0.015;
          const sx = fw * 0.13, sy = fw * 0.09;
          const x0 = Math.max(0, Math.floor(cx - rx - 3 * sx)), x1 = Math.min(rw - 1, Math.ceil(cx - rx + 3 * sx));
          const y0 = Math.max(0, Math.floor(cy - ry - 3 * sy)), y1 = Math.min(rh - 1, Math.ceil(cy - ry + 3 * sy));
          for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
            const dx = (x + rx - cx) / sx, dy = (y + ry - cy) / sy, v = Math.exp(-(dx * dx + dy * dy) / 2), i = y * rw + x;
            if (v > wmap[i]) wmap[i] = v;
          }
        }
        for (let i = 0; i < n; i++) {
          const t = wmap[i] * face[i] * Math.min(1, likeS[i] * 1.5 + 0.2) * s * 0.34; if (t < 0.002) continue;
          const mr = clamp(R[i] * C[0] / 255 * 1.22), mg = clamp(G[i] * C[1] / 255 * 1.22), mb = clamp(B[i] * C[2] / 255 * 1.22);
          const tr = mr * 0.75 + C[0] * 0.25, tg = mg * 0.75 + C[1] * 0.25, tb = mb * 0.75 + C[2] * 0.25;
          R[i] += (tr - R[i]) * t; G[i] += (tg - G[i]) * t; B[i] += (tb - B[i]) * t;
        }
      }
      // 5) lipstick: new colour that keeps the lips' own light and texture
      if (o.lip > 0) {
        const s = o.lip / 100, C = hexRGB(o.lipColor || '#c2185b');
        const lip0 = new Float32Array(n);
        for (let i = 0; i < n; i++) lip0[i] = Math.max(0, lipsOut[i] - lipsIn[i]) * (A[i] / 255);
        const lip = gauss(lip0, rw, rh, Math.max(1, fw * 0.006));
        let ySum = 0, wSum = 0;
        for (let i = 0; i < n; i++) if (lip0[i] > 0.5) { ySum += 0.299 * R[i] + 0.587 * G[i] + 0.114 * B[i]; wSum++; }
        const lipY = wSum ? ySum / wSum : 128, cY = 0.299 * C[0] + 0.587 * C[1] + 0.114 * C[2];
        for (let i = 0; i < n; i++) {
          let t = lip[i] * s; if (t < 0.002) continue;
          const r = R[i], g = G[i], bl = B[i], Y = 0.299 * r + 0.587 * g + 0.114 * bl;
          const mx = Math.max(r, g, bl), sat = mx ? (mx - Math.min(r, g, bl)) / mx : 0;
          if (Y > lipY * 1.12) { const f = Math.min(1, Math.max(0, (sat - 0.16) / 0.2)); t *= 0.04 + 0.96 * f; } // teeth stay white
          const k = (Y + 8) / (lipY + 8);
          const cr = clamp(C[0] * k), cg = clamp(C[1] * k), cb = clamp(C[2] * k);
          const mr = r * C[0] / Math.max(60, cY), mg = g * C[1] / Math.max(60, cY), mb = bl * C[2] / Math.max(60, cY);
          const tr = cr * 0.7 + clamp(mr) * 0.3, tg = cg * 0.7 + clamp(mg) * 0.3, tb = cb * 0.7 + clamp(mb) * 0.3;
          const hi = Math.max(0, (Y - lipY) / 255) * 0.6; // keep the shine
          R[i] += (tr + (255 - tr) * hi - R[i]) * t * 0.85; G[i] += (tg + (255 - tg) * hi - G[i]) * t * 0.85; B[i] += (tb + (255 - tb) * hi - B[i]) * t * 0.85;
        }
      }
      // 6) bright eyes: a little more light and clarity in the eyes
      if (o.eyes > 0) {
        const s = o.eyes / 100, em = gauss(polyMask(P, [EYE_L, EYE_R], rx, ry, rw, rh, 0), rw, rh, Math.max(1, fw * 0.006));
        for (let i = 0; i < n; i++) {
          const t = em[i] * s * (A[i] / 255); if (t < 0.002) continue;
          const k = 0.2 * t;
          R[i] = 255 - (255 - R[i]) * (1 - k); G[i] = 255 - (255 - G[i]) * (1 - k); B[i] = 255 - (255 - B[i]) * (1 - k);
        }
      }
      // write back
      for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
        const i = y * rw + x, j = ((ry + y) * W + rx + x) * 4;
        D[j] = clamp(R[i]); D[j + 1] = clamp(G[i]); D[j + 2] = clamp(B[i]);
      }
    }
  }

  // outline of a face for the on-screen markers
  function ovalPath(f) { return OVAL.map((k) => [f.pts[k * 2], f.pts[k * 2 + 1]]); }

  window.MSKMFace = { load, detect, detectAt, retouch, ovalPath, isLoaded: () => !!fm };
})();
