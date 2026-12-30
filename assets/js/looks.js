/* MSKM Background Remover - photo effects and designed backgrounds
 * Developed by: Muhammad Shoaib Khan (MSKM)
 * Everything is drawn by code, so backgrounds stay sharp at any size and work offline.
 */
(function () {
  'use strict';
  const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);

  // ---------- effects (each one separate, with its own strength) ----------
  // ids, labels, default strength, and whether the slider goes both ways (-100..100)
  const EFFECTS = [
    { id: 'bright', label: 'Brightness', def: 25, both: true },
    { id: 'contrast', label: 'Contrast', def: 25, both: true },
    { id: 'sat', label: 'Colour boost', def: 30, both: true },
    { id: 'warm', label: 'Warmth', def: 30, both: true },
    { id: 'sharp', label: 'Sharpen', def: 40 },
    { id: 'glow', label: 'Soft glow (dreamy)', def: 35 },
    { id: 'bw', label: 'Black & white', def: 100 },
    { id: 'sepia', label: 'Sepia (old photo)', def: 70 },
    { id: 'fade', label: 'Fade (matte)', def: 35 },
    { id: 'vignette', label: 'Dark corners (vignette)', def: 40 },
  ];
  function defaults() { const o = {}; EFFECTS.forEach((e) => { o[e.id] = { on: false, v: e.def }; }); return o; }
  function active(fx) { return !!fx && EFFECTS.some((e) => e.id !== 'vignette' && fx[e.id] && fx[e.id].on && fx[e.id].v !== 0); }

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

  // applies the colour effects to ImageData in place (alpha untouched)
  function applyFx(img, fx) {
    const W = img.width, H = img.height, D = img.data, n = W * H;
    const g = (id) => (fx[id] && fx[id].on ? fx[id].v / 100 : 0);
    const br = g('bright'), co = g('contrast'), sa = g('sat'), wa = g('warm'), sh = g('sharp'), gl = g('glow'), bw = g('bw'), se = g('sepia'), fa = g('fade');
    // sharpen and glow need the neighbours, so work out the blurred light first
    let lum = null, blurS = null, blurG = null;
    if (sh > 0 || gl > 0) {
      lum = new Float32Array(n);
      for (let i = 0, j = 0; i < n; i++, j += 4) lum[i] = 0.299 * D[j] + 0.587 * D[j + 1] + 0.114 * D[j + 2];
      const big = Math.max(W, H);
      if (sh > 0) { const r = Math.max(1, Math.round(big / 1400)); blurS = blurPlane(blurPlane(lum, W, H, r), W, H, r); }
      if (gl > 0) {
        const r = Math.max(2, Math.round(big / 120)), hi = new Float32Array(n);
        for (let i = 0; i < n; i++) { const v = lum[i]; hi[i] = v > 110 ? (v - 110) * 1.75 : 0; }
        blurG = blurPlane(blurPlane(blurPlane(hi, W, H, r), W, H, r), W, H, r);
      }
    }
    // tone curve as a lookup table: brightness, contrast, fade
    const lut = new Float32Array(256);
    for (let v = 0; v < 256; v++) {
      let x = v / 255;
      if (br > 0) x = 1 - Math.pow(1 - x, 1 + br * 0.9); else if (br < 0) x = Math.pow(x, 1 - br * 0.9);
      if (co !== 0) { const k = co > 0 ? 1 + co * 0.9 : 1 + co * 0.6; x = (x - 0.5) * k + 0.5; }
      if (fa > 0) x = 0.08 * fa + x * (1 - 0.16 * fa);
      lut[v] = Math.min(1, Math.max(0, x)) * 255;
    }
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      if (D[j + 3] === 0) continue;
      let r = D[j], gg = D[j + 1], b = D[j + 2];
      if (sh > 0) { const d = (lum[i] - blurS[i]) * sh * 1.6; r += d; gg += d; b += d; }
      r = lut[clamp(r) | 0]; gg = lut[clamp(gg) | 0]; b = lut[clamp(b) | 0];
      if (wa !== 0) { r += wa * 22; gg += wa * 6; b -= wa * 24; }
      if (sa !== 0) { const Y = 0.299 * r + 0.587 * gg + 0.114 * b, k = 1 + sa * (sa > 0 ? 0.8 : 1); r = Y + (r - Y) * k; gg = Y + (gg - Y) * k; b = Y + (b - Y) * k; }
      if (fa > 0) { const Y = 0.299 * r + 0.587 * gg + 0.114 * b; r += (Y - r) * 0.25 * fa; gg += (Y - gg) * 0.25 * fa; b += (Y - b) * 0.25 * fa; }
      if (se > 0) {
        const sr = 0.393 * r + 0.769 * gg + 0.189 * b, sg = 0.349 * r + 0.686 * gg + 0.168 * b, sb = 0.272 * r + 0.534 * gg + 0.131 * b;
        r += (sr - r) * se; gg += (sg - gg) * se; b += (sb - b) * se;
      }
      if (bw > 0) { const Y = 0.299 * r + 0.587 * gg + 0.114 * b; r += (Y - r) * bw; gg += (Y - gg) * bw; b += (Y - b) * bw; }
      if (gl > 0) { const k = Math.min(1, blurG[i] / 255) * gl * 0.75; r = 255 - (255 - r) * (1 - k); gg = 255 - (255 - gg) * (1 - k); b = 255 - (255 - b) * (1 - k * 0.94); }
      D[j] = clamp(r); D[j + 1] = clamp(gg); D[j + 2] = clamp(b);
    }
  }
  // dark corners over the finished picture (keeps transparency)
  function vignette(x, X, Y, W, H, v) {
    if (!(v > 0)) return;
    x.save(); x.globalCompositeOperation = 'source-atop';
    const cx = X + W / 2, cy = Y + H / 2;
    const g = x.createRadialGradient(cx, cy, Math.min(W, H) * 0.28, cx, cy, Math.hypot(W, H) / 2);
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,' + (0.75 * v / 100).toFixed(3) + ')');
    x.fillStyle = g; x.fillRect(X, Y, W, H); x.restore();
  }

  // ---------- designed backgrounds ----------
  function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
  function lin(x, X, Y, W, H, stops, angle) {
    const a = (angle || 90) * Math.PI / 180, cx = X + W / 2, cy = Y + H / 2, L = (Math.abs(W * Math.cos(a)) + Math.abs(H * Math.sin(a))) / 2;
    const g = x.createLinearGradient(cx - Math.cos(a) * L, cy - Math.sin(a) * L, cx + Math.cos(a) * L, cy + Math.sin(a) * L);
    stops.forEach((s, i) => g.addColorStop(typeof s === 'string' ? i / (stops.length - 1) : s[0], typeof s === 'string' ? s : s[1]));
    x.fillStyle = g; x.fillRect(X, Y, W, H);
  }
  function blob(x, cx, cy, r, color, alpha) {
    const g = x.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, color.replace(')', ',' + alpha + ')').replace('rgb(', 'rgba(')); g.addColorStop(1, color.replace(')', ',0)').replace('rgb(', 'rgba('));
    x.fillStyle = g; x.fillRect(cx - r, cy - r, r * 2, r * 2);
  }
  function studio(x, X, Y, W, H, center, edge, floor) {
    x.fillStyle = edge; x.fillRect(X, Y, W, H);
    const g = x.createRadialGradient(X + W * 0.5, Y + H * 0.42, 0, X + W * 0.5, Y + H * 0.42, Math.hypot(W, H) * 0.62);
    g.addColorStop(0, center); g.addColorStop(1, edge); x.fillStyle = g; x.fillRect(X, Y, W, H);
    if (floor) { const f = x.createLinearGradient(0, Y + H * 0.7, 0, Y + H); f.addColorStop(0, 'rgba(0,0,0,0)'); f.addColorStop(1, floor); x.fillStyle = f; x.fillRect(X, Y + H * 0.7, W, H * 0.3); }
  }
  function bokeh(x, X, Y, W, H, base, colors, seed, n) {
    lin(x, X, Y, W, H, base, 100);
    const R = rng(seed), m = Math.max(W, H);
    for (let i = 0; i < n; i++) {
      const r = m * (0.02 + R() * 0.07), cx = X + R() * W, cy = Y + R() * H, c = colors[(R() * colors.length) | 0], a = 0.18 + R() * 0.4;
      const g = x.createRadialGradient(cx, cy, r * 0.55, cx, cy, r);
      g.addColorStop(0, c + Math.round(a * 255).toString(16).padStart(2, '0')); g.addColorStop(0.85, c + Math.round(a * 200).toString(16).padStart(2, '0')); g.addColorStop(1, c + '00');
      x.fillStyle = g; x.beginPath(); x.arc(cx, cy, r, 0, Math.PI * 2); x.fill();
    }
  }
  function mesh(x, X, Y, W, H, base, spots) {
    x.fillStyle = base; x.fillRect(X, Y, W, H);
    const m = Math.max(W, H);
    spots.forEach(([fx, fy, fr, c, a]) => blob(x, X + fx * W, Y + fy * H, fr * m, c, a));
  }
  const SCENES = [
    { name: 'Studio grey', draw: (x, X, Y, W, H) => studio(x, X, Y, W, H, '#c9ccd3', '#55595f', 'rgba(0,0,0,.18)') },
    { name: 'Studio white', draw: (x, X, Y, W, H) => studio(x, X, Y, W, H, '#ffffff', '#d9dce3', 'rgba(0,0,0,.06)') },
    { name: 'Studio navy', draw: (x, X, Y, W, H) => studio(x, X, Y, W, H, '#3a5a9c', '#0d1630', 'rgba(0,0,0,.25)') },
    { name: 'Warm beige', draw: (x, X, Y, W, H) => studio(x, X, Y, W, H, '#f3e3cf', '#b99c7c', 'rgba(60,30,0,.12)') },
    { name: 'Sunset', draw: (x, X, Y, W, H) => { lin(x, X, Y, W, H, ['#2b1055', '#7b2f8e', '#e2557c', '#fda75b', '#ffd88a'], 90); blob(x, X + W * 0.5, Y + H * 0.82, Math.max(W, H) * 0.28, 'rgb(255,230,160)', 0.85); } },
    { name: 'Ocean', draw: (x, X, Y, W, H) => { lin(x, X, Y, W, H, ['#a7e6ff', '#3fb3e6', '#0b6aa8', '#053b66'], 90); blob(x, X + W * 0.3, Y + H * 0.15, Math.max(W, H) * 0.35, 'rgb(255,255,255)', 0.45); } },
    { name: 'Sky', draw: (x, X, Y, W, H) => { lin(x, X, Y, W, H, ['#5ea8ef', '#a9d4fb', '#e8f4ff'], 90); const R = rng(7), m = Math.max(W, H); for (let i = 0; i < 22; i++) { const cx = X + R() * W, cy = Y + H * (0.1 + R() * 0.55); for (let k = 0; k < 5; k++) blob(x, cx + (R() - 0.5) * m * 0.12, cy + (R() - 0.5) * m * 0.03, m * (0.04 + R() * 0.05), 'rgb(255,255,255)', 0.5); } } },
    { name: 'Aurora', draw: (x, X, Y, W, H) => mesh(x, X, Y, W, H, '#07121f', [[0.2, 0.35, 0.45, 'rgb(34,211,155)', 0.55], [0.7, 0.25, 0.45, 'rgb(139,92,246)', 0.5], [0.55, 0.7, 0.5, 'rgb(14,165,233)', 0.35]]) },
    { name: 'Gold lights', draw: (x, X, Y, W, H) => bokeh(x, X, Y, W, H, ['#2a1606', '#4a2a0a', '#1a0d03'], ['#ffd27a', '#ffb347', '#fff1c1'], 11, 70) },
    { name: 'City lights', draw: (x, X, Y, W, H) => bokeh(x, X, Y, W, H, ['#0c1033', '#25124a', '#08091f'], ['#ff6fb5', '#6fd3ff', '#b78bff', '#fff1a8'], 23, 80) },
    { name: 'Pastel dream', draw: (x, X, Y, W, H) => mesh(x, X, Y, W, H, '#fdf2f8', [[0.15, 0.2, 0.55, 'rgb(251,182,206)', 0.9], [0.85, 0.25, 0.5, 'rgb(186,230,253)', 0.9], [0.5, 0.9, 0.55, 'rgb(254,240,138)', 0.8], [0.9, 0.85, 0.4, 'rgb(221,214,254)', 0.85]]) },
    { name: 'Mint fresh', draw: (x, X, Y, W, H) => mesh(x, X, Y, W, H, '#ecfdf5', [[0.2, 0.25, 0.55, 'rgb(110,231,183)', 0.7], [0.85, 0.75, 0.55, 'rgb(125,211,252)', 0.6], [0.8, 0.15, 0.35, 'rgb(253,230,138)', 0.6]]) },
    { name: 'Peach', draw: (x, X, Y, W, H) => mesh(x, X, Y, W, H, '#fff1e6', [[0.25, 0.3, 0.6, 'rgb(253,186,140)', 0.85], [0.8, 0.7, 0.55, 'rgb(251,146,170)', 0.6]]) },
    { name: 'Royal purple', draw: (x, X, Y, W, H) => studio(x, X, Y, W, H, '#8b46c9', '#22083d', 'rgba(0,0,0,.25)') },
    { name: 'Rose gold', draw: (x, X, Y, W, H) => { lin(x, X, Y, W, H, ['#f7d9cf', '#e8b4a6', '#c98f86', '#f3cdbf'], 35); blob(x, X + W * 0.3, Y + H * 0.25, Math.max(W, H) * 0.4, 'rgb(255,255,255)', 0.5); } },
    { name: 'Night stars', draw: (x, X, Y, W, H) => { lin(x, X, Y, W, H, ['#020617', '#0b1b4a', '#1e1b4b'], 90); const R = rng(5), m = Math.max(W, H); for (let i = 0; i < 260; i++) { x.fillStyle = 'rgba(255,255,255,' + (0.35 + R() * 0.65).toFixed(2) + ')'; x.beginPath(); x.arc(X + R() * W, Y + R() * H, m * (0.0008 + R() * 0.0022), 0, Math.PI * 2); x.fill(); } blob(x, X + W * 0.78, Y + H * 0.18, m * 0.12, 'rgb(255,250,220)', 0.35); } },
    { name: 'Spotlight', draw: (x, X, Y, W, H) => { x.fillStyle = '#07070a'; x.fillRect(X, Y, W, H); const g = x.createRadialGradient(X + W / 2, Y + H * 0.55, 0, X + W / 2, Y + H * 0.55, Math.max(W, H) * 0.55); g.addColorStop(0, 'rgba(255,236,200,.55)'); g.addColorStop(1, 'rgba(255,236,200,0)'); x.fillStyle = g; x.fillRect(X, Y, W, H); } },
    { name: 'Waves', draw: (x, X, Y, W, H) => { lin(x, X, Y, W, H, ['#4f46e5', '#7c3aed', '#db2777'], 30); for (let k = 0; k < 6; k++) { x.beginPath(); x.moveTo(X, Y + H); for (let i = 0; i <= 60; i++) { const t = i / 60; x.lineTo(X + t * W, Y + H * (0.45 + k * 0.09) + Math.sin(t * Math.PI * 2 + k) * H * 0.05); } x.lineTo(X + W, Y + H); x.closePath(); x.fillStyle = 'rgba(255,255,255,' + (0.05 + k * 0.015).toFixed(3) + ')'; x.fill(); } } },
    { name: 'Soft dots', draw: (x, X, Y, W, H) => { lin(x, X, Y, W, H, ['#fde7f3', '#e0f2fe'], 45); const s = Math.max(W, H) / 26; x.fillStyle = 'rgba(236,72,153,.13)'; for (let yy = 0, r = 0; yy < H + s; yy += s, r++) for (let xx = (r % 2) * s / 2; xx < W + s; xx += s) { x.beginPath(); x.arc(X + xx, Y + yy, s * 0.16, 0, Math.PI * 2); x.fill(); } } },
    { name: 'Emerald', draw: (x, X, Y, W, H) => studio(x, X, Y, W, H, '#1f9d74', '#053b2b', 'rgba(0,0,0,.25)') },
    { name: 'Red carpet', draw: (x, X, Y, W, H) => studio(x, X, Y, W, H, '#c81d3a', '#3a0410', 'rgba(0,0,0,.3)') },
  ];
  function drawScene(i, x, X, Y, W, H) { const s = SCENES[i] || SCENES[0]; x.save(); x.beginPath(); x.rect(X, Y, W, H); x.clip(); s.draw(x, X, Y, W, H); x.restore(); }

  window.MSKMLooks = { EFFECTS, defaults, active, applyFx, vignette, SCENES, drawScene };
})();
