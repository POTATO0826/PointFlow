import { useEffect, useRef } from 'react';
import { ARM, CREASES, HAND } from './hand';

const COLORS = ['#8052ff', '#8052ff', '#ffb829', '#15846e', '#c04dff', '#4d7dff', '#ff4d9d'];
const ALPHAS = [0.2, 0.42, 0.68, 1];
const CENTRE = [52, 52];
/** The finger dives down and to the left, towards what the visitor should do next. */
const DIVE = (128 * Math.PI) / 180;
const MAX_STEER = 0.55;
const FOCAL = 1.7;

/** Deterministic noise, so the figure looks the same every time. */
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

/** `u` runs along the dive with the tip positive, `v` across it, `z` towards the viewer. */
interface Diver { u: number; v: number; z: number; size: number; turn: number; spin: number; color: number; alpha: number; phase: number; delay: number; far: number; side: number; shed: number }
interface Gust { along: number; across: number; depth: number; turn: number; color: number }

function build() {
  const r = rng(7);
  const divers: Diver[] = [];
  // Drawn pointing up in a 100-unit box, seen with the thumb on top once it dives.
  const add = (x: number, y: number, edge: boolean) => {
    const u = (CENTRE[1] - y) / 100;
    const finger = x > 35 && x < 51 && y < 44;
    const arm = Math.max(0, (y - 92) / 60);
    divers.push({
      u, v: (CENTRE[0] - x) / 100, z: (r() - 0.5) * (finger ? 0.1 : 0.2),
      size: edge ? 1.8 + r() * 1.8 : 2 + r() * 3.2, turn: r() * 6.3, spin: (r() - 0.5) * 1.6, color: Math.floor(r() * COLORS.length),
      alpha: (edge ? 0.8 + r() * 0.2 : finger ? 0.5 + r() * 0.5 : 0.25 + r() * 0.45) * (1 - arm * 0.5), phase: r() * 6.3,
      delay: (0.5 - u) * 0.35 + r() * 0.3, // the fingertip locks in first, the arm catches up
      far: 0.9 + r() * 1.4, side: (r() - 0.5) * 1.7,
      shed: r() < arm * 0.9 + (edge ? 0 : 0.05) ? 0.35 + r() * 0.5 : 0,
    });
  };
  // Outline and finger creases are sampled separately so the hand stays legible while it moves.
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  for (const [d, step] of [[HAND, 0.3], [CREASES, 0.4], [ARM, 0.5]] as const) {
    line.setAttribute('d', d);
    for (let at = 0; at < line.getTotalLength(); at += step) {
      const p = line.getPointAtLength(at);
      if (r() > (p.y - 96) / 56) add(p.x + (r() - 0.5) * 0.9, p.y + (r() - 0.5) * 0.9, true);
    }
  }
  const shape = new Path2D(`${HAND}Z`);
  const probe = document.createElement('canvas').getContext('2d')!;
  while (divers.length < 3300) {
    const x = r() * 100;
    const y = r() * 152;
    // Below the wrist the arm thins out until only the wind is left.
    if (y > 98 ? x > 45 && x < 77 && r() > (y - 92) / 62 : probe.isPointInPath(shape, x, y)) add(x, y, false);
  }
  const gusts: Gust[] = Array.from({ length: 170 }, () => ({ along: r(), across: r() - 0.5, depth: r() ** 1.8, turn: r() * 6.3, color: Math.floor(r() * COLORS.length) }));
  return { divers, gusts };
}

/**
 * Decorative: a pointing hand in freefall. Fills its nearest positioned ancestor and centres the
 * figure on its own slot, so the air rushes past the whole screen. `working` dives harder.
 */
export function Constellation({ working = false }: { working?: boolean }) {
  const slot = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext('2d')!;
    const { divers, gusts } = build();
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const speed = working ? 1.6 : 1;
    const wind = { x: -Math.cos(DIVE), y: -Math.sin(DIVE) }; // the air moves against the dive
    let mouse: { x: number; y: number } | null = null;
    let steer = 0;
    let turning = 0;
    let frame = 0;
    let began = 0;
    let last = 0;

    const paint = (now: number) => {
      began ||= now;
      const t = still ? 60 : (now - began) / 1000;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const box = canvas.getBoundingClientRect();
      const { width: w, height: h } = box;
      const dpr = Math.min(devicePixelRatio, 2);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const s = slot.current!.getBoundingClientRect();
      const side = Math.min(s.width * 1.02, s.height);
      const shake = still ? 0 : side * 0.0045 * speed;
      const cx = s.left - box.left + s.width / 2 + (Math.sin(t * 1.1) * 2.2 + Math.sin(t * 7.3)) * shake;
      const cy = s.top - box.top + s.height / 2 + (Math.sin(t * 0.8 + 1) * 3 + Math.sin(t * 8.9)) * shake;

      // Turn towards the visitor's own cursor, within reason, and bank into the turn.
      let want = 0;
      if (mouse) {
        const angle = Math.atan2(mouse.y - box.top - cy, mouse.x - box.left - cx) - DIVE;
        want = Math.max(-MAX_STEER, Math.min(MAX_STEER, Math.atan2(Math.sin(angle), Math.cos(angle))));
      }
      if (!still) {
        turning += ((want - steer) * 16 - turning * 6.5) * dt;
        steer += turning * dt;
      }
      const entry = Math.min(1, t / 2.3);
      const roll = (still ? 0.25 : 0.32 * Math.sin(t * 0.75)) + turning * 0.45 + (1 - (1 - entry) ** 3 - 1) * Math.PI * 2;
      const pitch = still ? 0.12 : 0.12 + 0.14 * Math.sin(t * 0.55 + 2);
      const heading = DIVE + steer + (still ? 0 : 0.05 * Math.sin(t * 0.9));
      const [ch, sh, cr, sr, cp, sp] = [Math.cos(heading), Math.sin(heading), Math.cos(roll), Math.sin(roll), Math.cos(pitch), Math.sin(pitch)];

      // One path per colour and strength keeps this to a few dozen strokes a frame.
      const paths = COLORS.map(() => ALPHAS.map(() => new Path2D()));
      const triangle = (color: number, alpha: number, x: number, y: number, size: number, turn: number, stretch: number) => {
        alpha *= Math.min(1, Math.max(0.12, (y - 40) / 90)); // stays out of the header's way
        if (alpha < 0.06 || x < -120 || y < -120 || x > w + 120 || y > h + 120) return;
        const path = paths[color][Math.min(3, Math.floor(alpha * 4))];
        for (let i = 0; i < 3; i++) {
          let px = Math.cos(turn + i * 2.094) * size;
          let py = Math.sin(turn + i * 2.094) * size;
          const pull = (px * wind.x + py * wind.y) * stretch; // drawn out along the airflow
          px += wind.x * pull;
          py += wind.y * pull;
          if (i) path.lineTo(x + px, y + py);
          else path.moveTo(x + px, y + py);
        }
        path.closePath();
      };

      const reach = Math.hypot(w, h) * 1.15;
      for (const g of gusts) {
        const near = 0.25 + g.depth;
        const pass = (g.along + (still ? 0 : t * near * 0.62 * speed)) % 1;
        const along = (pass - 0.5) * reach;
        const across = g.across * reach;
        const x = w / 2 + wind.x * along - wind.y * across;
        const y = h / 2 + wind.y * along + wind.x * across;
        const quiet = working || w < 780 ? 0.5 : 0.22 + 0.78 * Math.min(1, Math.max(0, (x / w - 0.35) * 3)); // calmer behind the text
        triangle(g.color, (0.22 + g.depth * 0.6) * quiet, x, y, 1.6 + g.depth * 3.4, g.turn, still ? 1 : near * near * 7 * speed);
      }

      for (const p of divers) {
        const join = Math.min(1, Math.max(0, t / 1.6 - p.delay));
        const away = (1 - join) ** 3;
        const slack = Math.max(0, 0.1 - p.u); // nothing at the fingertip, most along the arm
        const flap = still ? 0 : Math.sin(t * 9 * speed + p.u * 16 + p.phase * 0.35) * 0.016 * slack * speed;
        const v0 = p.v + flap;
        const z0 = p.z + flap * 1.8;
        const v = v0 * cr - z0 * sr;
        const zr = v0 * sr + z0 * cr;
        const u = p.u * cp - zr * sp;
        const z = p.u * sp + zr * cp;
        const scale = FOCAL / (FOCAL - z);
        let x = cx + side * (u * ch - v * sh) * scale;
        let y = cy + side * (u * sh + v * ch) * scale;
        let alpha = p.alpha * (0.72 + z * 1.6);
        let stretch = 0.15 + slack * 0.7 + away * 5;
        if (away) {
          x += side * (wind.x * p.far - wind.y * p.side) * away;
          y += side * (wind.y * p.far + wind.x * p.side) * away;
        }
        if (p.shed && !still && join === 1) {
          // Torn off by the wind, gone, then back in formation.
          const life = (t * p.shed * speed + p.phase) % 1.6;
          if (life < 1) {
            const drift = life * life * side * 0.62;
            x += wind.x * drift + Math.sin(life * 9 + p.phase) * life * 9;
            y += wind.y * drift + Math.cos(life * 9 + p.phase) * life * 9;
            alpha *= 1 - life;
            stretch += life * 3.2;
          } else alpha *= (life - 1) / 0.6;
        }
        triangle(p.color, Math.min(1, alpha), x, y, p.size * scale, p.turn + (still ? 0 : t * p.spin), stretch);
      }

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
    const move = (e: PointerEvent) => void (mouse = { x: e.clientX, y: e.clientY });
    const leave = () => void (mouse = null);
    const resized = new ResizeObserver(() => still && paint(performance.now()));
    resized.observe(canvas);
    if (!still) {
      frame = requestAnimationFrame(loop);
      window.addEventListener('pointermove', move);
      document.documentElement.addEventListener('pointerleave', leave);
    }
    return () => {
      cancelAnimationFrame(frame);
      resized.disconnect();
      window.removeEventListener('pointermove', move);
      document.documentElement.removeEventListener('pointerleave', leave);
    };
  }, [working]);
  return (
    <div ref={slot} className="constellation" aria-hidden="true">
      <canvas ref={ref} />
    </div>
  );
}
