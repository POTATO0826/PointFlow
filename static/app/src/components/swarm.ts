/** The shared look of the start page and the waiting screen: figures made of small outlined triangles in moving air. */
export const COLORS = ['#8052ff', '#8052ff', '#ffb829', '#15846e', '#c04dff', '#4d7dff', '#ff4d9d'];
const ALPHAS = [0.2, 0.42, 0.68, 1];
/** The hand dives down and to the left, so the air moves up and to the right. */
export const DIVE = (128 * Math.PI) / 180;
export const WIND = { x: -Math.cos(DIVE), y: -Math.sin(DIVE) };

/** Deterministic noise, so a figure looks the same every time. */
export function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

export interface Frame {
  /** Seconds since the start. Fixed when the visitor prefers no motion. */
  t: number;
  still: boolean;
  w: number;
  h: number;
  /** Where the canvas sits in the window. */
  left: number;
  top: number;
  triangle(color: number, alpha: number, x: number, y: number, size: number, turn: number, stretch: number): void;
}

/** Points along an SVG path, `step` units apart. */
export function along(d: string, step: number) {
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  line.setAttribute('d', d);
  return Array.from({ length: Math.floor(line.getTotalLength() / step) }, (_, i) => line.getPointAtLength(i * step));
}

/** Triangles streaming past the whole screen. `quiet` turns them down where there is text. */
export function air(r: () => number) {
  const gusts = Array.from({ length: 170 }, () => ({ along: r(), across: r() - 0.5, depth: r() ** 1.8, turn: r() * 6.3, color: Math.floor(r() * COLORS.length) }));
  return ({ t, still, w, h, triangle }: Frame, quiet: (x: number) => number) => {
    const reach = Math.hypot(w, h) * 1.15;
    for (const g of gusts) {
      const near = 0.25 + g.depth;
      const pass = (((g.along + (still ? 0 : t * near * 0.62)) % 1) - 0.5) * reach;
      const across = g.across * reach;
      const x = w / 2 + WIND.x * pass - WIND.y * across;
      const y = h / 2 + WIND.y * pass + WIND.x * across;
      triangle(g.color, (0.22 + g.depth * 0.6) * quiet(x), x, y, 1.6 + g.depth * 3.4, g.turn, still ? 1 : near * near * 7);
    }
  };
}

/** Runs `draw` on every frame, or once and on resize when the visitor prefers no motion. Returns how to stop. */
export function swarm(canvas: HTMLCanvasElement, draw: (f: Frame) => void) {
  const ctx = canvas.getContext('2d')!;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let frame = 0;
  let began = 0;
  const paint = (now: number) => {
    began ||= now;
    const { width: w, height: h, left, top } = canvas.getBoundingClientRect();
    const dpr = Math.min(devicePixelRatio, 2);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // One path per colour and strength keeps this to a few dozen strokes a frame.
    const paths = COLORS.map(() => ALPHAS.map(() => new Path2D()));
    draw({
      t: still ? 60 : (now - began) / 1000, still, w, h, left, top,
      triangle(color, alpha, x, y, size, turn, stretch) {
        alpha *= Math.min(1, Math.max(0.12, (y - 40) / 90)); // stays out of the header's way
        if (alpha < 0.06 || x < -120 || y < -120 || x > w + 120 || y > h + 120) return;
        const path = paths[color][Math.min(3, Math.floor(alpha * 4))];
        for (let i = 0; i < 3; i++) {
          let px = Math.cos(turn + i * 2.094) * size;
          let py = Math.sin(turn + i * 2.094) * size;
          const pull = (px * WIND.x + py * WIND.y) * stretch; // drawn out along the airflow
          px += WIND.x * pull;
          py += WIND.y * pull;
          if (i) path.lineTo(x + px, y + py);
          else path.moveTo(x + px, y + py);
        }
        path.closePath();
      },
    });
    ctx.lineWidth = 1;
    paths.forEach((row, c) => {
      ctx.strokeStyle = COLORS[c];
      row.forEach((path, a) => {
        ctx.globalAlpha = ALPHAS[a];
        ctx.stroke(path);
      });
    });
  };
  const loop = (now: number) => {
    paint(now);
    frame = requestAnimationFrame(loop);
  };
  const resized = new ResizeObserver(() => still && paint(performance.now()));
  resized.observe(canvas);
  if (!still) frame = requestAnimationFrame(loop);
  return () => {
    cancelAnimationFrame(frame);
    resized.disconnect();
  };
}
