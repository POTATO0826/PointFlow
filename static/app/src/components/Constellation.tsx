import { useEffect, useRef } from 'react';

const COLORS = ['#8052ff', '#8052ff', '#ffb829', '#15846e', '#c04dff', '#4d7dff', '#ff4d9d'];
// A pointer: the gesture the whole product starts from.
const POINTER: [number, number][] = [[0.2, 0.04], [0.2, 0.84], [0.385, 0.665], [0.505, 0.95], [0.625, 0.9], [0.505, 0.62], [0.77, 0.62]];

function inside(x: number, y: number) {
  let hit = false;
  for (let i = 0, j = POINTER.length - 1; i < POINTER.length; j = i++) {
    const [xi, yi] = POINTER[i];
    const [xj, yj] = POINTER[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}
/** Deterministic noise, so the figure looks the same every time. */
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}
interface Point { x: number; y: number; fx: number; fy: number; size: number; turn: number; color: string; phase: number; alpha: number; delay: number }

function build(): Point[] {
  const r = rng(7);
  const points: Point[] = [];
  const add = (x: number, y: number, ambient: boolean) =>
    points.push({ x, y, fx: r() * 1.5 - 0.25, fy: r() * 1.3 - 0.15, size: ambient ? 2 + r() * 4 : 2 + r() * 3.6, turn: r() * 6.3, color: COLORS[Math.floor(r() * COLORS.length)], phase: r() * 6.3, alpha: ambient ? 0.18 + r() * 0.35 : 0.5 + r() * 0.5, delay: r() * 0.35 });
  while (points.length < 1500) {
    const x = r();
    const y = r();
    // Slight scatter past the outline keeps the edge organic.
    if (inside(x, y)) add(x + (r() - 0.5) * 0.022, y + (r() - 0.5) * 0.022, false);
  }
  for (let i = 0; i < 130; i++) add(r() * 1.3 - 0.15, r() * 1.1 - 0.05, true);
  return points;
}

/** Decorative. `working` keeps the points gathering and loosening while an analysis runs. */
export function Constellation({ working = false }: { working?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext('2d')!;
    const points = build();
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const began = performance.now();
    let frame = 0;
    let last = 0;
    const paint = (now: number) => {
      const t = (now - began) / 1000;
      const { clientWidth: w, clientHeight: h } = canvas;
      const dpr = Math.min(devicePixelRatio, 2);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.lineWidth = 1;
      const side = Math.min(w, h);
      const ox = (w - side) / 2;
      const oy = (h - side) / 2;
      for (const p of points) {
        const arrive = still ? 1 : Math.min(1, Math.max(0, t / 1.7 - p.delay));
        let k = 1 - (1 - arrive) ** 3;
        if (working && !still) k *= 0.86 + 0.14 * Math.sin(t * 1.3 + p.y * 4);
        const drift = still ? 0 : 0.0035;
        const x = ox + side * (p.fx + (p.x - p.fx) * k + Math.sin(t * 0.7 + p.phase) * drift);
        const y = oy + side * (p.fy + (p.y - p.fy) * k + Math.cos(t * 0.6 + p.phase) * drift);
        const a = p.turn + (still ? 0 : t * 0.15);
        ctx.globalAlpha = p.alpha;
        ctx.strokeStyle = p.color;
        ctx.beginPath();
        for (let i = 0; i < 3; i++) ctx.lineTo(x + Math.cos(a + i * 2.094) * p.size, y + Math.sin(a + i * 2.094) * p.size);
        ctx.closePath();
        ctx.stroke();
      }
    };
    const loop = (now: number) => {
      frame = requestAnimationFrame(loop);
      if (now - last < 30) return;
      last = now;
      paint(now);
    };
    if (still) paint(began);
    else frame = requestAnimationFrame(loop);
    const resized = new ResizeObserver(() => paint(performance.now()));
    resized.observe(canvas);
    return () => (cancelAnimationFrame(frame), resized.disconnect());
  }, [working]);
  return <canvas ref={ref} className="constellation" aria-hidden="true" />;
}
