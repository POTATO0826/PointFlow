import { addInstruction, editInstruction, groupMarkers, instructionsFor, sameMarkers, ungroup } from '@core/shared/draft';
import type { Region } from '@core/shared/schema';
import { type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useStore } from '../lib/store';
import { markerList } from './ui';

const isMac = /Mac|iP(hone|ad)/.test(navigator.platform);
const held = (e: { metaKey: boolean; ctrlKey: boolean }) => (isMac ? e.metaKey : e.ctrlKey);
const clamp = (v: number) => Math.min(1, Math.max(0, v));
const CLICK_SLOP = 5;

/** The screenshot with its markers. Everything here is local state; nothing is sent. */
export function Stage() {
  const { draft, bitmaps, activeImage, selection, composerOpen, mark, select, removeSelected } = useStore();
  const fit = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [drag, setDrag] = useState<{ x: number; y: number; region: Region } | null>(null);
  const multi = useRef(false);
  const bitmap = activeImage ? bitmaps[activeImage] : undefined;
  const markers = draft.markers.filter((m) => m.imageId === activeImage);

  useLayoutEffect(() => {
    if (!bitmap || !fit.current) return;
    const measure = () => {
      const { clientWidth, clientHeight } = fit.current!;
      const scale = Math.min(clientWidth / bitmap.width, clientHeight / bitmap.height, 1.5);
      setSize({ w: Math.floor(bitmap.width * scale), h: Math.floor(bitmap.height * scale) });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(fit.current);
    return () => ro.disconnect();
  }, [bitmap]);

  useEffect(() => {
    if (!bitmap || !canvas.current) return;
    canvas.current.width = bitmap.width;
    canvas.current.height = bitmap.height;
    canvas.current.getContext('2d')!.drawImage(bitmap, 0, 0);
  }, [bitmap]);

  useEffect(() => {
    const typing = (t: EventTarget | null) => t instanceof HTMLElement && t.matches('input, textarea, select');
    const up = (e: KeyboardEvent) => {
      // Letting go of the modifier opens one editor for everything selected.
      if (e.key === (isMac ? 'Meta' : 'Control') && multi.current) {
        multi.current = false;
        select(useStore.getState().selection, true);
      }
    };
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Escape') select([], false);
      if ((e.key === 'Delete' || e.key === 'Backspace') && !typing(e.target) && useStore.getState().selection.length) {
        e.preventDefault();
        removeSelected();
      }
    };
    window.addEventListener('keyup', up);
    window.addEventListener('keydown', down);
    return () => (window.removeEventListener('keyup', up), window.removeEventListener('keydown', down));
  }, [select, removeSelected]);

  const pick = (n: number, e: { metaKey: boolean; ctrlKey: boolean }) => {
    if (!held(e)) return select([n], true);
    multi.current = true;
    select(selection.includes(n) ? selection.filter((x) => x !== n) : [...selection, n], false);
  };
  const point = (e: PointerEvent) => {
    const b = stage.current!.getBoundingClientRect();
    return { x: clamp((e.clientX - b.left) / b.width), y: clamp((e.clientY - b.top) / b.height) };
  };
  const span = (a: { x: number; y: number }, b: { x: number; y: number }): Region => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });

  const release = (e: PointerEvent) => {
    if (!drag) return;
    const region = span(drag, point(e));
    setDrag(null);
    if (region.w * size.w > CLICK_SLOP && region.h * size.h > CLICK_SLOP) return mark(region);
    // A click: the smallest region under the pointer wins, so nested marks stay reachable.
    const p = point(e);
    const hit = markers
      .filter(({ region: r }) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h)
      .sort((a, b) => a.region.w * a.region.h - b.region.w * b.region.h)[0];
    if (hit) pick(hit.number, e);
    else if (!held(e)) select([], false);
  };

  if (!bitmap) return null;
  const pct = (r: Region) => ({ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` });
  const anchor = [...selection].reverse().map((n) => markers.find((m) => m.number === n)).find(Boolean);

  return (
    <div className="stage-fit" ref={fit}>
      <div
        ref={stage}
        className="stage"
        style={{ width: size.w, height: size.h }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          const p = point(e);
          setDrag({ ...p, region: { ...p, w: 0, h: 0 } });
        }}
        onPointerMove={(e) => drag && setDrag({ ...drag, region: span(drag, point(e)) })}
        onPointerUp={release}
        onPointerCancel={() => setDrag(null)}
        onContextMenu={(e) => held(e) && e.preventDefault()}
      >
        <canvas ref={canvas} role="img" aria-label={draft.images.find((i) => i.id === activeImage)?.name} />
        {markers.map((m) => {
          const count = instructionsFor(draft, m.number).length;
          return (
            <div key={m.number} className={`region${selection.includes(m.number) ? ' on' : ''}${count ? '' : ' silent'}${m.region.y * size.h < 28 ? ' at-top' : ''}`} style={pct(m.region)}>
              <button className="tag" aria-pressed={selection.includes(m.number)} aria-label={`Marker ${m.number}, ${count ? `${count} instructions` : 'no instruction yet'}`} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => pick(m.number, e)}>
                {m.number}
              </button>
            </div>
          );
        })}
        {drag && drag.region.w > 0 && <div className="region drawing" style={pct(drag.region)} />}
        {composerOpen && selection.length > 0 && <Composer key={selection.join()} anchor={anchor?.region} size={size} />}
      </div>
    </div>
  );
}

function Composer({ anchor, size }: { anchor?: Region; size: { w: number; h: number } }) {
  const { draft, selection, setDraft, select, removeSelected } = useStore();
  const box = useRef<HTMLDivElement>(null);
  const [text, setText] = useState('');
  const [at, setAt] = useState({ left: 0, top: 0 });
  const shared = draft.instructions.filter((i) => (selection.length === 1 ? i.markers.includes(selection[0]) : sameMarkers(i.markers, selection)));
  const own = selection.filter((n) => draft.markers.some((m) => m.number === n));
  const group = draft.groups.find((g) => sameMarkers(g.markers, selection));

  useLayoutEffect(() => {
    const r = anchor ?? { x: 0.5, y: 0.3, w: 0, h: 0 };
    const { offsetWidth: w, offsetHeight: h } = box.current!;
    const below = (r.y + r.h) * size.h + 12;
    const beside = (r.x + r.w) * size.w + 12;
    // Below the region if it fits, then beside it, then above: never on top of the evidence it describes.
    if (below + h <= size.h) setAt({ left: Math.max(0, Math.min(r.x * size.w, size.w - w)), top: below });
    else if (beside + w <= size.w) setAt({ left: beside, top: Math.max(0, Math.min(r.y * size.h, size.h - h)) });
    else if (r.x * size.w - w - 12 >= 0) setAt({ left: r.x * size.w - w - 12, top: Math.max(0, Math.min(r.y * size.h, size.h - h)) });
    else setAt({ left: Math.max(0, Math.min(r.x * size.w, size.w - w)), top: Math.max(0, r.y * size.h - h - 36) });
  }, [anchor, size, shared.length]);

  const save = () => {
    if (text.trim()) setDraft((d) => addInstruction(d, crypto.randomUUID(), text, selection));
    select([], false);
  };
  return (
    <div ref={box} className="composer" style={at} role="dialog" aria-label={`Instructions for ${markerList(selection)}`} onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()}>
      <strong style={{ fontWeight: 600 }}>{markerList([...selection].sort((a, b) => a - b))}</strong>
      {shared.map((i) => (
        <div key={i.id} className="field-line">
          <textarea rows={2} defaultValue={i.text} aria-label="Edit instruction" onBlur={(e) => setDraft((d) => editInstruction(d, i.id, e.target.value))} />
          {i.markers.length > selection.length && <small className="muted">Shared with {markerList(i.markers.filter((n) => !selection.includes(n))).toLowerCase()}</small>}
        </div>
      ))}
      <div className="field-line">
        <textarea
          autoFocus rows={2} value={text} maxLength={4000} aria-label="New instruction"
          placeholder={shared.length ? 'Add another instruction' : 'What should happen, or what went wrong?'}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && (e.preventDefault(), save())}
        />
      </div>
      <div className="row">
        <button className="link" onClick={save}>{text.trim() ? 'Save' : 'Done'}</button>
        {own.length > 1 && (
          <button className="link" onClick={() => setDraft((d) => (group ? ungroup(d, group.id) : groupMarkers(d, crypto.randomUUID(), own)))}>{group ? 'Ungroup' : 'Group'}</button>
        )}
        {own.length > 0 && <button className="link" onClick={removeSelected}>Delete</button>}
      </div>
    </div>
  );
}
