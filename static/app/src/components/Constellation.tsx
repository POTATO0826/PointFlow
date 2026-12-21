import { useEffect, useRef } from 'react';
import { ARM, CREASES, HAND } from './hand';
import { air, along, COLORS, DIVE, rng, swarm, WIND } from './swarm';

const CENTRE = [52, 52];
const FOCAL = 1.7;
/** How far the hand turns down and up to follow the mouse. Any further and it would cover the text. */
const REACH = [-0.35, 0.85];
const IDLE = 4000;

/** `u` runs along the dive with the tip positive, `v` across it, `z` towards the viewer. */
interface Diver { u: number; v: number; z: number; size: number; turn: number; spin: number; color: number; alpha: number; phase: number; delay: number; far: number; side: number; shed: number }

function build() {
  const r = rng(7);
  const divers: Diver[] = [];
  // Drawn pointing up in a 100-unit box, seen with the thumb on top once it dives.
  const add = (x: number, y: number, edge: boolean) => {
    const u = (CENTRE[1] - y) / 100;
    const finger = x > 35 && x < 51 && y < 44;
    const arm = Math.max(0, (y - 92) / 60);
    divers.push({
      u, v: (CENTRE[0] - x) / 100, z: (r() - 0.5) * (edge ? 0.03 : finger ? 0.1 : 0.2),
      size: edge ? 1.8 + r() * 1.8 : 2 + r() * 3.2, turn: r() * 6.3, spin: (r() - 0.5) * 1.6, color: Math.floor(r() * COLORS.length),
      alpha: (edge ? 0.8 + r() * 0.2 : finger ? 0.5 + r() * 0.5 : 0.25 + r() * 0.45) * (1 - arm * 0.5), phase: r() * 6.3,
      delay: (0.5 - u) * 0.35 + r() * 0.3, // the fingertip locks in first, the arm catches up
      far: 0.9 + r() * 1.4, side: (r() - 0.5) * 1.7,
      shed: r() < arm * 0.9 ? 0.35 + r() * 0.5 : 0,
    });
  };
  // Outline and finger creases are sampled separately so the hand stays legible while it moves.
  for (const [d, step] of [[HAND, 0.3], [CREASES, 0.4], [ARM, 0.5]] as const)
    for (const p of along(d, step)) if (r() > (p.y - 96) / 56) add(p.x + (r() - 0.5) * 0.9, p.y + (r() - 0.5) * 0.9, true);
  const shape = new Path2D(`${HAND}Z`);
  const probe = document.createElement('canvas').getContext('2d')!;
  while (divers.length < 3300) {
    const x = r() * 100;
    const y = r() * 152;
    // Below the wrist the arm thins out until only the wind is left.
    if (y > 98 ? x > 45 && x < 77 && r() > (y - 92) / 62 : probe.isPointInPath(shape, x, y)) add(x, y, false);
  }
  return { divers, blow: air(r) };
}

/**
 * Decorative: a pointing hand in freefall. Fills its nearest positioned ancestor and centres the
 * figure on its own slot, so the air rushes past the whole screen. It floats in its place, turns to
 * point at the mouse, swirls and lights up where the mouse hovers over it, and ripples on a click.
 */
export function Constellation() {
  const slot = useRef<HTMLDivElement>(null);
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const { divers, blow } = build();
    const wind = WIND;
    const mouse = { x: 0, y: 0, at: -Infinity, pressed: false };
    const move = (e: PointerEvent) => Object.assign(mouse, { x: e.clientX, y: e.clientY, at: performance.now(), pressed: mouse.pressed || e.type === 'pointerdown' });
    const leave = () => void (mouse.at = -Infinity);
    addEventListener('pointermove', move);
    addEventListener('pointerdown', move);
    document.documentElement.addEventListener('pointerleave', leave);
    let aim = DIVE;
    let hover = 0; // 1 with the mouse over the hand; eases, so nothing jumps when it arrives or leaves
    let last = 0;
    let ripple = { x: 0, y: 0, t: -9 };
    const halt = swarm(ref.current!, (f) => {
      const { t, still, w, triangle } = f;
      const s = slot.current!.getBoundingClientRect();
      const side = Math.min(s.width * 1.02, s.height);
      const cx = s.left - f.left + s.width / 2 + (still ? 0 : Math.sin(t * 0.8) * side * 0.008);
      const cy = s.top - f.top + s.height / 2 + (still ? 0 : Math.sin(t * 1.3) * side * 0.016);

      // One roll on the way in.
      const entry = Math.min(1, t / 2.3);
      const roll = 0.18 - (still ? 0 : (1 - entry) ** 3) * Math.PI * 2;
      const pitch = 0.12;
      const mx = mouse.x - f.left;
      const my = mouse.y - f.top;
      const here = !still && performance.now() - mouse.at < IDLE;
      const dt = Math.min(0.05, t - last);
      last = t;
      if (!still) {
        const off = Math.atan2(my - cy, mx - cx) - DIVE;
        const turn = here ? Math.max(REACH[0], Math.min(REACH[1], Math.atan2(Math.sin(off), Math.cos(off)))) : 0;
        aim += (DIVE + turn - aim) * (1 - Math.exp(-dt * 5));
        const over = here ? Math.max(0, 1 - (Math.hypot(mx - cx, my - cy) / (side * 0.55)) ** 4) : 0;
        hover += (over - hover) * (1 - Math.exp(-dt * 7));
        if (mouse.pressed) ripple = { x: mx, y: my, t };
        mouse.pressed = false;
      }
      const heading = aim + (still ? 0 : Math.sin(t * 0.9) * 0.02);
      const wave = (t - ripple.t) / 1.1;

      // Sparks circle the mouse while it is over the hand.
      if (hover > 0.02)
        for (let i = 0; i < 18; i++) {
          const a = i * 2.4 + t * (i % 2 ? 2.2 : -1.6);
          const radius = side * (0.055 + 0.03 * Math.sin(t * 2.6 + i * 1.7) + (i % 3) * 0.018);
          triangle(i % COLORS.length, hover * 0.95, mx + Math.cos(a) * radius, my + Math.sin(a) * radius, 4.6, a * 2, 0);
        }
      const [ch, sh, cr, sr, cp, sp] = [Math.cos(heading), Math.sin(heading), Math.cos(roll), Math.sin(roll), Math.cos(pitch), Math.sin(pitch)];

      blow(f, (x) => (w < 780 ? 0.5 : 0.22 + 0.78 * Math.min(1, Math.max(0, (x / w - 0.35) * 3)))); // calmer behind the text

      // A pulse runs down the arm and lands as a click at the fingertip.
      const beat = still || t < 2.6 ? -1 : (t - 2.6) % 3.4;
      const front = beat < 0 ? -9 : -1 + beat * 1.25;
      const click = (beat - 1.18) / 1.3;
      if (click > 0 && click < 1) {
        const [tu, tv] = [0.485, 0.086];
        const tx = cx + side * (tu * ch - tv * sh);
        const ty = cy + side * (tu * sh + tv * ch);
        for (const [lag, count] of [[0, 34], [0.22, 22]]) {
          const k = (click - lag) / (1 - lag);
          if (k <= 0) continue;
          const radius = side * (0.05 + 0.15 * (1 - (1 - k) ** 3));
          for (let i = 0; i < count; i++) {
            const a = (i / count) * Math.PI * 2 + lag;
            triangle(i % COLORS.length, (1 - k) * 0.95, tx + Math.cos(a) * radius, ty + Math.sin(a) * radius, 3.6 * (1 - k * 0.5), a + t, 0);
          }
        }
      }

      for (const p of divers) {
        const join = Math.min(1, Math.max(0, t / 1.6 - p.delay));
        const away = (1 - join) ** 3;
        const slack = Math.max(0, -0.42 - p.u); // the hand is rigid, only the arm flutters
        const flap = still ? 0 : Math.sin(t * 9 + p.u * 16 + p.phase * 0.35) * 0.04 * slack;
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
        const lit = beat < 0 ? 0 : Math.exp(-(((p.u - front) / 0.1) ** 2));
        let color = p.color;
        let swell = still ? 1 : 1 + 0.14 * Math.sin(t * 2.2 + p.phase) + lit * 0.9;
        alpha += lit * 0.6;
        let stretch = 0.15 + slack * 0.7 + away * 5;
        if (away) {
          x += side * (wind.x * p.far - wind.y * p.side) * away;
          y += side * (wind.y * p.far + wind.x * p.side) * away;
        }
        if (hover > 0.01) {
          const [dx, dy] = [x - mx, y - my];
          const d = Math.hypot(dx, dy) || 1;
          const near = hover * Math.exp(-((d / (side * 0.15)) ** 2));
          // Turn around the mouse, open up a little, and glow.
          const a = near * (1 + 0.45 * Math.sin(t * 2.4 + p.phase));
          const open = 1 + (near * side * 0.05) / d;
          x = mx + (dx * Math.cos(a) - dy * Math.sin(a)) * open;
          y = my + (dx * Math.sin(a) + dy * Math.cos(a)) * open;
          // Rings of light run outwards through the hand.
          const ring = hover * Math.exp(-((d / (side * 0.42)) ** 2)) * Math.max(0, Math.sin(d / (side * 0.034) - t * 6)) ** 3;
          swell *= 1 + near * 0.8 + ring * 0.7;
          alpha += near * 0.5 + ring * 0.6;
          if (near > 0.4 && p.phase < 2.4) color = 2;
        }
        if (wave < 1) {
          const [dx, dy] = [x - ripple.x, y - ripple.y];
          const d = Math.hypot(dx, dy) || 1;
          const hit = Math.exp(-(((d - wave * side) / (side * 0.09)) ** 2)) * (1 - wave);
          x += (dx / d) * hit * side * 0.07;
          y += (dy / d) * hit * side * 0.07;
          alpha += hit * 0.7;
        }
        if (p.shed && !still && join === 1) {
          // Torn off by the wind, gone, then back in formation.
          const life = (t * p.shed + p.phase) % 1.6;
          if (life < 1) {
            const drift = life * life * side * 0.62;
            x += wind.x * drift + Math.sin(life * 9 + p.phase) * life * 9;
            y += wind.y * drift + Math.cos(life * 9 + p.phase) * life * 9;
            alpha *= 1 - life;
            stretch += life * 3.2;
          } else alpha *= (life - 1) / 0.6;
        }
        triangle(color, Math.min(1, alpha), x, y, p.size * scale * swell, p.turn + (still ? 0 : t * p.spin), stretch);
      }
    });
    return () => {
      halt();
      removeEventListener('pointermove', move);
      removeEventListener('pointerdown', move);
      document.documentElement.removeEventListener('pointerleave', leave);
    };
  }, []);
  return (
    <div ref={slot} className="constellation" aria-hidden="true">
      <canvas ref={ref} />
    </div>
  );
}
