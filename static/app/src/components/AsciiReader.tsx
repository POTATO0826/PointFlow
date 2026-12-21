import { useEffect, useRef } from 'react';
import { useStore } from '../lib/store';
import { ARM, CREASES, HAND } from './hand';

const NOISE = '/\\|<>[]{}()*+=-_^~$&?01';
const WHITE = '#ffffff', IRIS = '#8052ff', SAFFRON = '#ffb829', PLUM = '#c04dff', SKY = '#4d7dff';
const SCAN = 1.8, HOLD = 2.4, FALL = 1.3;
const LAP = SCAN + HOLD + FALL;
const FX = 3, FY = 5; // samples across and down one character
const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

interface Target { source: CanvasImageSource; w: number; h: number; marker: number | null }
interface Figure { cols: number; rows: number; glyphs: string[]; ink: Float32Array; warm: Uint8Array; marker: number | null }

/** Stable noise for a cell, 0 to 1. */
const hash = (x: number, y: number, z = 0) => {
  const n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return n - Math.floor(n);
};

/** The pointing hand from the start page, as a picture to read. Shown until the regions have loaded. */
function hand(): Target {
  const canvas = Object.assign(document.createElement('canvas'), { width: 900, height: 560 });
  const c = canvas.getContext('2d')!;
  const [cos, sin, k] = [Math.cos(2.32), Math.sin(2.32), 5.6];
  c.fillRect(0, 0, 900, 560);
  c.setTransform(k * sin, -k * cos, -k * cos, -k * sin, 420 + 52 * k * (cos - sin), 285 + 52 * k * (sin + cos));
  c.fillStyle = '#4a4a4a';
  c.fill(new Path2D(`${HAND}Z`));
  c.strokeStyle = '#fff';
  c.lineWidth = 2.4;
  for (const d of [HAND, CREASES, ARM]) c.stroke(new Path2D(d));
  return { source: canvas, w: 900, h: 560, marker: null };
}

/** How much of each part of its cell every printable character covers. */
let shapes: { glyph: string; cover: Float32Array }[] | undefined;
function glyphShapes() {
  if (shapes) return shapes;
  const [w, h] = [FX * 8, FY * 8];
  const c = Object.assign(document.createElement('canvas'), { width: w, height: h }).getContext('2d', { willReadFrequently: true })!;
  c.font = `600 ${h}px ${MONO}`;
  c.textBaseline = 'top';
  c.fillStyle = '#fff';
  shapes = Array.from({ length: 94 }, (_, i) => String.fromCharCode(33 + i)).map((glyph) => {
    c.clearRect(0, 0, w, h);
    c.fillText(glyph, 0, 0);
    const { data } = c.getImageData(0, 0, w, h);
    const cover = new Float32Array(FX * FY);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) cover[Math.floor(y / 8) * FX + Math.floor(x / 8)] += data[(y * w + x) * 4 + 3] / 255 / 64;
    return { glyph, cover };
  });
  const most = Math.max(...shapes.flatMap((s) => [...s.cover]));
  for (const s of shapes) s.cover.forEach((v, i) => (s.cover[i] = v / most));
  return shapes;
}

/**
 * Redraws a picture in characters, giving each cell the one whose shape fits best, so words stay
 * readable. Ink is whatever stands out from its surroundings, which works for light and dark
 * screenshots; flat areas that differ from the page only get a faint texture.
 */
function trace(t: Target, maxCols: number, maxRows: number, cell: { w: number; h: number }): Figure {
  const scale = Math.min((maxCols * cell.w) / t.w, (maxRows * cell.h) / t.h);
  const cols = Math.max(1, Math.floor((t.w * scale) / cell.w));
  const rows = Math.max(1, Math.floor((t.h * scale) / cell.h));
  const [w, h] = [cols * FX, rows * FY];
  const c = Object.assign(document.createElement('canvas'), { width: w, height: h }).getContext('2d', { willReadFrequently: true })!;
  c.imageSmoothingQuality = 'high';
  c.drawImage(t.source, 0, 0, w, h);
  const { data } = c.getImageData(0, 0, w, h);
  const light = new Float32Array(w * h);
  const common = new Uint32Array(32);
  const sums = new Float64Array((w + 1) * (h + 1)); // running totals make any local average four lookups
  for (let y = 0; y < h; y++)
    for (let x = 0, line = 0; x < w; x++) {
      const i = y * w + x;
      light[i] = (data[i * 4] * 0.3 + data[i * 4 + 1] * 0.59 + data[i * 4 + 2] * 0.11) / 255;
      common[Math.min(31, Math.floor(light[i] * 32))]++;
      line += light[i];
      sums[(y + 1) * (w + 1) + x + 1] = sums[y * (w + 1) + x + 1] + line;
    }
  const paper = (common.indexOf(Math.max(...common)) + 0.5) / 32;
  const reach = 14;
  const stands = light.map((v, i) => {
    const [x, y] = [i % w, Math.floor(i / w)];
    const [l, u, r, d] = [Math.max(0, x - reach), Math.max(0, y - reach), Math.min(w, x + reach + 1), Math.min(h, y + reach + 1)];
    const total = sums[d * (w + 1) + r] - sums[u * (w + 1) + r] - sums[d * (w + 1) + l] + sums[u * (w + 1) + l];
    return Math.abs(v - total / ((r - l) * (d - u)));
  });
  const most = Math.max(0.12, stands.reduce((a, b) => Math.max(a, b), 0) * 0.8);
  const known = glyphShapes();
  const glyphs: string[] = [];
  const ink = new Float32Array(cols * rows);
  const warm = new Uint8Array(cols * rows);
  const part = new Float32Array(FX * FY);
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++) {
      let peak = 0, least = 1, colour = 0, tone = 0;
      for (let j = 0; j < FY; j++)
        for (let i = 0; i < FX; i++) {
          const at = (y * FY + j) * w + x * FX + i;
          part[j * FX + i] = Math.min(1, Math.max(0, stands[at] / most - 0.28) * 1.5);
          peak = Math.max(peak, part[j * FX + i]);
          least = Math.min(least, part[j * FX + i]);
          tone += Math.abs(light[at] - paper) / (FX * FY);
          colour = Math.max(colour, data[at * 4] - data[at * 4 + 2]);
        }
      const n = y * cols + x;
      warm[n] = colour > 70 ? 1 : 0;
      glyphs[n] = '';
      if (peak > 0.16 && least < peak * 0.4) {
        let best = Infinity;
        for (const s of known) {
          let miss = 0;
          for (let i = 0; i < part.length && miss < best; i++) miss += (part[i] / peak - s.cover[i]) ** 2;
          if (miss < best) (best = miss), (glyphs[n] = s.glyph);
        }
        ink[n] = 0.35 + peak * 0.65;
      } else if (tone > 0.12 || peak > 0.16) {
        // Evenly filled: the inside of a bar or button, not a letter.
        glyphs[n] = ':';
        ink[n] = 0.12 + tone * 0.35;
      }
    }
  return { cols, rows, glyphs, ink, warm, marker: t.marker };
}

/**
 * Decorative: the marked regions redrawn in characters while the model works. A scan settles noise
 * into the picture, the characters drop away, and the next region follows. It does not show progress.
 */
export function AsciiReader({ regions }: { regions: { marker: number; assetId: string | undefined }[] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const crops = useStore((s) => s.crops);
  const load = useStore((s) => s.loadCrop);
  const targets = useRef<Target[]>([]);
  const repaint = useRef(() => {});
  const wanted = regions.map((r) => `${r.marker}:${r.assetId ?? ''}`).join();

  useEffect(() => regions.forEach((r) => r.assetId && void load(r.assetId)), [wanted, load]);

  const ready = regions.flatMap((r) => (r.assetId && crops[r.assetId] ? [{ marker: r.marker, url: crops[r.assetId] }] : []));
  useEffect(() => {
    let current = true;
    void Promise.all(ready.map(async ({ marker, url }) => {
      const img = Object.assign(new Image(), { src: url });
      await img.decode();
      return { source: img, w: img.naturalWidth, h: img.naturalHeight, marker };
    })).then((loaded) => {
      if (!current) return;
      targets.current = loaded;
      repaint.current();
    }, () => {}); // a picture that will not decode only costs the decoration
    return () => void (current = false);
  }, [ready.map((r) => r.marker).join(), wanted]);

  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext('2d')!;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const opening = hand();
    let frame = 0, last = 0, began = 0, turn = 0, figure: Figure | null = null, traced = '';

    const paint = (now: number) => {
      const { width: w, height: h } = canvas.getBoundingClientRect();
      if (!w || !h) return;
      const dpr = Math.min(devicePixelRatio, 2);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.textBaseline = 'top';

      began ||= now;
      if (!still && now - began > LAP * 1000) {
        began = now;
        turn++;
      }
      // The hand opens, then the regions take turns.
      const list = targets.current;
      const target = !list.length || (!still && turn === 0) ? opening : list[(turn + (still ? 0 : list.length - 1)) % list.length];
      const top = 34; // room for the marker
      const size = (target === opening ? 10 : 7) * (w < 600 ? 0.75 : 1); // the regions carry small text, so they get finer characters
      const cell = { w: size * 0.6, h: size };
      ctx.font = `600 ${size}px ${MONO}`;
      const [maxCols, maxRows] = [Math.floor(w / cell.w), Math.floor((h - top) / cell.h)];
      if (maxRows < 4) return;
      const key = `${target.marker}/${list.length}/${maxCols}/${maxRows}`;
      if (key !== traced) (figure = trace(target, maxCols, maxRows, cell)), (traced = key);
      const f = figure!;
      const t = still ? SCAN + 1 : (now - began) / 1000;
      const tick = Math.floor(now / 70) % 997;
      const noise = (x: number, y: number) => NOISE[Math.floor(hash(y, x, tick + 0.5) * NOISE.length)];
      const put = (glyph: string, x: number, y: number, colour: string, alpha: number) => {
        ctx.globalAlpha = Math.min(1, alpha);
        ctx.fillStyle = colour;
        ctx.fillText(glyph, x * cell.w, top + y * cell.h);
      };

      // Air rushing past the figure, up and to the right.
      if (!still)
        for (let i = 0; i < 90; i++) {
          const speed = 6 + hash(i, 1) * 26;
          const x = (hash(i, 2) * maxCols + (now / 1000) * speed) % maxCols;
          const y = maxRows - ((hash(i, 3) * maxRows + (now / 1000) * speed * 0.75) % maxRows);
          put('/', Math.floor(x), Math.floor(y), i % 3 ? IRIS : i % 2 ? SAFFRON : SKY, 0.18 + hash(i, 4) * 0.3);
        }

      const front = (t / SCAN) * (f.cols + 8);
      const falling = t - SCAN - HOLD;
      for (let y = 0; y < f.rows; y++)
        for (let x = 0; x < f.cols; x++) {
          const v = f.ink[y * f.cols + x];
          const past = front - x - hash(x, y) * 7;
          if (past < 0) {
            // Not read yet: only noise.
            const r = hash(x, y, tick);
            if (r > 0.965) put(noise(x, y), x, y, IRIS, 0.3 + (r - 0.965) * 12);
            continue;
          }
          if (!v) continue;
          if (past < 9) {
            put(noise(x, y), x, y, past < 3 ? SAFFRON : PLUM, 0.5 + v * 0.5);
            continue;
          }
          let row = y;
          let alpha = v;
          if (falling > 0) {
            // Let go from the bottom up, each character in its own time.
            const k = falling - (1 - y / f.rows) * 0.35 - hash(x, y, 5) * 0.4;
            if (k > 0) {
              row += k * k * 90;
              alpha *= 1 - k * 1.8;
              if (alpha <= 0 || row > maxRows) continue;
            }
          }
          const flicker = !still && hash(x, y, tick + 0.3) > 0.997;
          put(flicker ? noise(x, y) : f.glyphs[y * f.cols + x], x, row, flicker ? PLUM : f.warm[y * f.cols + x] ? SAFFRON : WHITE, alpha);
        }
      if (!still && front < f.cols + 1) for (let y = 0; y < f.rows; y++) put('│', Math.min(f.cols, Math.floor(front)), y, SAFFRON, 0.9);

      if (f.marker !== null) {
        ctx.globalAlpha = still ? 1 : Math.min(1, t * 5, Math.max(0, (LAP - t) * 3));
        ctx.fillStyle = SAFFRON;
        ctx.beginPath();
        const label = String(f.marker);
        const wide = Math.max(28, 18 + label.length * 9);
        ctx.roundRect(0, 0, wide, 28, [14, 14, 14, 0]);
        ctx.fill();
        ctx.fillStyle = '#000';
        ctx.font = "600 15px 'Inter Variable', ui-sans-serif, system-ui, sans-serif";
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, wide / 2, 15);
        ctx.textAlign = 'start';
      }
      ctx.globalAlpha = 1;
    };

    repaint.current = () => still && paint(performance.now());
    const loop = (now: number) => {
      // Characters look right at a typed pace, and it leaves the computer some rest.
      if (now - last > 40) paint((last = now));
      frame = requestAnimationFrame(loop);
    };
    const resized = new ResizeObserver(() => repaint.current());
    resized.observe(canvas);
    if (!still) frame = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(frame);
      resized.disconnect();
    };
  }, []);

  return <div className="reader" aria-hidden="true"><canvas ref={ref} /></div>;
}
