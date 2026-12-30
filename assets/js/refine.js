/* MSKM Background Remover - edge refinement
 * Developed by: Muhammad Shoaib Khan (MSKM)
 *
 * Pure functions (no DOM) so they run inside the Web Worker.
 *  - boxBlur:            O(n) separable box blur on a Float32 plane
 *  - resizeBilinear:     resize a single Float32 plane
 *  - guidedFilter:       edge-aware upsampling of the AI mask (colour guide)
 *  - estimateForeground: removes background colour "spill" from soft edges
 */
(function (root) {
  'use strict';

  // Separable box blur with clamped edges. src/out may NOT alias.
  function boxBlur(src, w, h, r, out, tmp) {
    r = Math.max(1, r | 0);
    tmp = tmp || new Float32Array(w * h);
    out = out || new Float32Array(w * h);
    const inv = 1 / (2 * r + 1);
    // horizontal: src -> tmp
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let acc = 0;
      for (let k = -r; k <= r; k++) acc += src[row + Math.min(w - 1, Math.max(0, k))];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = acc * inv;
        const addX = Math.min(w - 1, x + r + 1);
        const subX = Math.max(0, x - r);
        acc += src[row + addX] - src[row + subX];
      }
    }
    // vertical: tmp -> out
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let k = -r; k <= r; k++) acc += tmp[Math.min(h - 1, Math.max(0, k)) * w + x];
      for (let y = 0; y < h; y++) {
        out[y * w + x] = acc * inv;
        const addY = Math.min(h - 1, y + r + 1);
        const subY = Math.max(0, y - r);
        acc += tmp[addY * w + x] - tmp[subY * w + x];
      }
    }
    return out;
  }

  function resizeBilinear(src, sw, sh, dw, dh) {
    const out = new Float32Array(dw * dh);
    const sx = sw / dw, sy = sh / dh;
    for (let y = 0; y < dh; y++) {
      let fy = (y + 0.5) * sy - 0.5; if (fy < 0) fy = 0;
      let y0 = fy | 0; if (y0 > sh - 1) y0 = sh - 1;
      const y1 = Math.min(sh - 1, y0 + 1), wy = fy - y0;
      for (let x = 0; x < dw; x++) {
        let fx = (x + 0.5) * sx - 0.5; if (fx < 0) fx = 0;
        let x0 = fx | 0; if (x0 > sw - 1) x0 = sw - 1;
        const x1 = Math.min(sw - 1, x0 + 1), wx = fx - x0;
        const a = src[y0 * sw + x0], b = src[y0 * sw + x1], c = src[y1 * sw + x0], d = src[y1 * sw + x1];
        out[y * dw + x] = (a * (1 - wx) + b * wx) * (1 - wy) + (c * (1 - wx) + d * wx) * wy;
      }
    }
    return out;
  }

  // Split RGBA bytes into three Float32 planes in [0,1]
  function toPlanes(rgba, n) {
    const R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      R[i] = rgba[j] / 255; G[i] = rgba[j + 1] / 255; B[i] = rgba[j + 2] / 255;
    }
    return [R, G, B];
  }

  /* Colour guided filter (He et al.) - follows the photo's real edges so the
   * low-resolution AI mask snaps to hair, fur and product outlines.
   * I = [R,G,B] planes, p = mask, returns refined mask. */
  function guidedFilter(I, p, w, h, r, eps) {
    const n = w * h, tmp = new Float32Array(n);
    const box = (a) => boxBlur(a, w, h, r, new Float32Array(n), tmp);
    const [R, G, B] = I;
    const mR = box(R), mG = box(G), mB = box(B), mP = box(p);
    const prod = new Float32Array(n);
    const mul = (a, b) => { for (let i = 0; i < n; i++) prod[i] = a[i] * b[i]; return box(prod); };
    const mRP = mul(R, p), mGP = mul(G, p), mBP = mul(B, p);
    const vRR = mul(R, R), vRG = mul(R, G), vRB = mul(R, B), vGG = mul(G, G), vGB = mul(G, B), vBB = mul(B, B);
    const aR = new Float32Array(n), aG = new Float32Array(n), aB = new Float32Array(n), bb = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const mr = mR[i], mg = mG[i], mb = mB[i], mp = mP[i];
      const cR = mRP[i] - mr * mp, cG = mGP[i] - mg * mp, cB = mBP[i] - mb * mp;
      const rr = vRR[i] - mr * mr + eps, rg = vRG[i] - mr * mg, rb = vRB[i] - mr * mb;
      const gg = vGG[i] - mg * mg + eps, gb = vGB[i] - mg * mb, b2 = vBB[i] - mb * mb + eps;
      // inverse of symmetric 3x3
      const i00 = gg * b2 - gb * gb, i01 = rb * gb - rg * b2, i02 = rg * gb - rb * gg;
      const i11 = rr * b2 - rb * rb, i12 = rb * rg - rr * gb, i22 = rr * gg - rg * rg;
      const det = rr * i00 + rg * i01 + rb * i02;
      const id = det !== 0 ? 1 / det : 0;
      const ar = (cR * i00 + cG * i01 + cB * i02) * id;
      const ag = (cR * i01 + cG * i11 + cB * i12) * id;
      const ab = (cR * i02 + cG * i12 + cB * i22) * id;
      aR[i] = ar; aG[i] = ag; aB[i] = ab;
      bb[i] = mp - ar * mr - ag * mg - ab * mb;
    }
    const maR = box(aR), maG = box(aG), maB = box(aB), mb = box(bb);
    const q = new Float32Array(n);
    for (let i = 0; i < n; i++) q[i] = maR[i] * R[i] + maG[i] * G[i] + maB[i] * B[i] + mb[i];
    return q;
  }

  /* Fast foreground colour estimation ("blur fusion", Forte & Pitie 2021).
   * Returns corrected foreground planes [FR,FG,FB]. */
  function estimateForeground(I, a, w, h, radii) {
    const n = w * h, tmp = new Float32Array(n);
    const F = I.map((c) => Float32Array.from(c));
    const Bk = I.map((c) => Float32Array.from(c));
    const ia = new Float32Array(n);
    for (let i = 0; i < n; i++) ia[i] = 1 - a[i];
    const t1 = new Float32Array(n), t2 = new Float32Array(n);
    for (const r of radii) {
      const ba = boxBlur(a, w, h, r, new Float32Array(n), tmp);
      const bia = boxBlur(ia, w, h, r, new Float32Array(n), tmp);
      for (let c = 0; c < 3; c++) {
        const Fc = F[c], Bc = Bk[c], Ic = I[c];
        for (let i = 0; i < n; i++) t1[i] = Fc[i] * a[i];
        const bF = boxBlur(t1, w, h, r, new Float32Array(n), tmp);
        for (let i = 0; i < n; i++) t2[i] = Bc[i] * ia[i];
        const bB = boxBlur(t2, w, h, r, new Float32Array(n), tmp);
        for (let i = 0; i < n; i++) {
          const fh = bF[i] / (ba[i] + 1e-5), bh = bB[i] / (bia[i] + 1e-5);
          const al = a[i];
          const resid = Ic[i] - al * fh - (1 - al) * bh;
          let f = fh + al * resid, b = bh + (1 - al) * resid;
          Fc[i] = f < 0 ? 0 : f > 1 ? 1 : f;
          Bc[i] = b < 0 ? 0 : b > 1 ? 1 : b;
        }
      }
    }
    return F;
  }

  /* Main entry.
   * full: Uint8ClampedArray RGBA of the full image (W x H)
   * work: Uint8ClampedArray RGBA of the same image downscaled (w x h)
   * prob: Float32Array mask from the AI (mw x mh), values 0..1
   * Returns Uint8ClampedArray RGBA (W x H): cleaned colour + final alpha. */
  function refine(full, W, H, work, w, h, prob, mw, mh, opt) {
    opt = opt || {};
    const n = w * h;
    let alpha = resizeBilinear(prob, mw, mh, w, h);
    const I = toPlanes(work, n);
    const long = Math.max(w, h);
    const cell = long / Math.max(mw, mh); // work pixels per AI pixel
    if (opt.edges !== false) {
      const r = Math.max(2, Math.round(cell * 1.6));
      const q = guidedFilter(I, alpha, w, h, r, opt.eps || 2e-4);
      // only trust the filter near the boundary, keep solid areas solid
      for (let i = 0; i < n; i++) {
        const p = alpha[i];
        const band = p > 0.003 && p < 0.997;
        let v = band ? q[i] : p;
        alpha[i] = v < 0 ? 0 : v > 1 ? 1 : v;
      }
    }
    // remove faint haze / tiny holes, keep soft hair edges
    const lo = opt.lo == null ? 0.03 : opt.lo, hi = opt.hi == null ? 0.97 : opt.hi;
    for (let i = 0; i < n; i++) {
      let v = (alpha[i] - lo) / (hi - lo);
      alpha[i] = v < 0 ? 0 : v > 1 ? 1 : v;
    }
    // colour decontamination
    let dR = null, dG = null, dB = null;
    if (opt.decontaminate !== false) {
      const r1 = Math.max(12, Math.round(long * 0.04)), r2 = Math.max(2, Math.round(long * 0.003));
      const F = estimateForeground(I, alpha, w, h, [r1, r2]);
      dR = new Float32Array(n); dG = new Float32Array(n); dB = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        dR[i] = F[0][i] - I[0][i]; dG[i] = F[1][i] - I[1][i]; dB[i] = F[2][i] - I[2][i];
      }
    }
    // up to full resolution
    const same = W === w && H === h;
    const A = same ? alpha : resizeBilinear(alpha, w, h, W, H);
    let DR = dR, DG = dG, DB = dB;
    if (dR && !same) {
      DR = resizeBilinear(dR, w, h, W, H); DG = resizeBilinear(dG, w, h, W, H); DB = resizeBilinear(dB, w, h, W, H);
    }
    const out = new Uint8ClampedArray(W * H * 4);
    for (let i = 0, j = 0; i < W * H; i++, j += 4) {
      const a = A[i];
      let r = full[j], g = full[j + 1], b = full[j + 2];
      if (DR && a > 0.004 && a < 0.996) {
        r += DR[i] * 255; g += DG[i] * 255; b += DB[i] * 255;
      }
      out[j] = r; out[j + 1] = g; out[j + 2] = b; out[j + 3] = a * 255 + 0.5;
    }
    return out;
  }

  const api = { boxBlur, resizeBilinear, guidedFilter, estimateForeground, refine };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MSKMRefine = api;
})(typeof self !== 'undefined' ? self : this);
