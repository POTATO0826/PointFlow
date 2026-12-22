/**
 * Lays a still of the page over the page and turns the cursor into a PointFlow pin. Dragging copies that part,
 * a plain click copies everything on screen. Nothing is stored or sent.
 */
(() => {
  if (globalThis.pointflowPointer) return;
  let close = null;

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .cover { position: fixed; inset: 0; overflow: hidden; cursor: crosshair; touch-action: none; user-select: none; -webkit-user-select: none; font: 500 15px/1.4 Inter, ui-sans-serif, system-ui, sans-serif; outline: none; }
    .cover.done { cursor: default; }
    canvas.still { position: absolute; inset: 0; width: 100%; height: 100%; }
    .region { position: absolute; border: 2px solid #ffb829; box-shadow: 0 0 0 1px #000, 0 0 0 100vmax rgb(0 0 0 / .45); pointer-events: none; }
    .pin { position: absolute; left: 0; top: 0; width: 28px; height: 28px; border-radius: 14px 14px 14px 0; background: #ffb829; box-shadow: 0 0 0 1px #000; pointer-events: none; }
    .pin::after { content: ''; position: absolute; inset: 10px; border-radius: 50%; background: #000; }
    .note { position: absolute; left: 50%; bottom: 24px; transform: translateX(-50%); display: flex; align-items: center; gap: 16px; max-width: calc(100vw - 32px); padding: 12px 16px; border: 1px solid #3a3a3a; border-radius: 12px; background: #000; color: #fff; }
    .cover:not(.done) .note { pointer-events: none; }
    canvas.thumb { max-width: 96px; max-height: 60px; border: 1px solid #3a3a3a; }
    button { padding: 8px 12px; border: 0; border-radius: 8px; background: #ffb829; color: #000; font: inherit; font-weight: 600; white-space: nowrap; cursor: pointer; }
    button.plain { background: transparent; color: #fff; text-decoration: underline; text-underline-offset: 3px; }
    button:focus-visible { outline: 3px solid #fff; outline-offset: 2px; }
    [hidden] { display: none !important; }
  `;

  const el = (tag, className, text = '') => Object.assign(document.createElement(tag), { className, textContent: text });
  const toBlob = (canvas) => new Promise((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(new Error('No picture'))), 'image/png'));

  globalThis.pointflowPointer = async (picture) => {
    // Pressing the shortcut again puts the page back.
    if (close) return close();

    const bytes = Uint8Array.from(atob(picture.slice(picture.indexOf(',') + 1)), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    if (close) return;

    const host = document.createElement('div');
    host.setAttribute('popover', 'manual');
    host.style.cssText = 'all:initial;position:fixed;inset:0;width:100vw;height:100vh;margin:0;padding:0;border:0;overflow:hidden;z-index:2147483647';
    const root = host.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    root.adoptedStyleSheets = [sheet];

    const cover = el('div', 'cover');
    cover.tabIndex = -1;
    cover.setAttribute('role', 'dialog');
    cover.setAttribute('aria-label', 'Point at a problem');
    const still = Object.assign(el('canvas', 'still'), { width: bitmap.width, height: bitmap.height });
    still.getContext('2d').drawImage(bitmap, 0, 0);
    const region = el('div', 'region');
    const pin = el('div', 'pin');
    const note = el('div', 'note');
    const words = el('span', '', 'Drag over the problem. Click to copy the whole view. Esc to cancel.');
    words.setAttribute('role', 'status');
    region.hidden = pin.hidden = true;
    note.append(words);
    cover.append(still, region, pin, note);
    root.append(cover);

    const before = document.activeElement;
    // An open modal makes everything outside it inert, so the cover has to live inside it.
    ([...document.querySelectorAll('dialog:modal')].pop() ?? document.documentElement).append(host);
    host.showPopover();
    window.focus();
    cover.focus({ preventScroll: true });

    const life = new AbortController();
    const on = (target, type, handler) => target.addEventListener(type, handler, { signal: life.signal, capture: target === window });
    close = () => {
      life.abort();
      host.remove();
      bitmap.close();
      close = null;
      before?.focus?.({ preventScroll: true });
    };

    let start = null;
    let done = false;
    const at = (e) => {
      const box = cover.getBoundingClientRect();
      const unit = (v) => Math.min(1, Math.max(0, v));
      return { x: unit((e.clientX - box.left) / box.width), y: unit((e.clientY - box.top) / box.height) };
    };
    const between = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });
    const show = (r) => {
      region.hidden = !(r.w && r.h);
      Object.assign(region.style, { left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` });
    };

    async function finish(r) {
      done = true;
      cover.classList.add('done');
      pin.hidden = true;
      const x = Math.round(r.x * bitmap.width);
      const y = Math.round(r.y * bitmap.height);
      const cut = document.createElement('canvas');
      cut.width = Math.max(1, Math.min(bitmap.width - x, Math.round(r.w * bitmap.width)));
      cut.height = Math.max(1, Math.min(bitmap.height - y, Math.round(r.h * bitmap.height)));
      cut.getContext('2d').drawImage(bitmap, -x, -y);
      cut.className = 'thumb';

      const save = el('button', 'plain', 'Save picture');
      const ok = el('button', '', 'Done');
      on(ok, 'click', () => close?.());
      try {
        const png = toBlob(cut);
        on(save, 'click', async () => {
          const url = URL.createObjectURL(await png);
          Object.assign(document.createElement('a'), { href: url, download: 'pointflow-marked.png' }).click();
          setTimeout(() => URL.revokeObjectURL(url), 10_000);
        });
        // The clipboard is missing on plain http pages, and a page can refuse it.
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
        words.textContent = 'Copied. Click inside PointFlow, then paste.';
      } catch {
        words.textContent = 'This page blocks copying. Save the picture, then drop it into PointFlow.';
      }
      if (!close) return;
      note.prepend(cut);
      note.append(save, ok);
      ok.focus();
    }

    on(cover, 'pointerdown', (e) => {
      if (done || start || e.button) return;
      cover.setPointerCapture(e.pointerId);
      start = at(e);
    });
    on(cover, 'pointermove', (e) => {
      if (done) return;
      pin.hidden = false;
      pin.style.transform = `translate(${e.clientX + 4}px, ${e.clientY - 32}px)`;
      if (start) show(between(start, at(e)));
    });
    on(cover, 'pointercancel', () => {
      start = null;
      region.hidden = true;
    });
    on(cover, 'pointerup', (e) => {
      if (done || !start) return;
      const r = between(start, at(e));
      start = null;
      const drawn = r.w > 0.01 && r.h > 0.01;
      region.hidden = !drawn;
      void finish(drawn ? r : { x: 0, y: 0, w: 1, h: 1 });
    });
    // Keys and clicks stay here, so the page's own shortcuts and menus do not react.
    on(window, 'keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        close?.();
      } else if (e.key === 'Enter' && !done) {
        e.preventDefault();
        void finish({ x: 0, y: 0, w: 1, h: 1 });
      }
      e.stopImmediatePropagation();
    });
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'contextmenu', 'focusin']) on(host, type, (e) => e.stopPropagation());
    on(cover, 'wheel', (e) => e.preventDefault());
    on(window, 'resize', () => close?.());
  };
})();
