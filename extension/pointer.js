/**
 * Three steps, always shown: mark the problem, choose the Jira issue, open PointFlow. A still of the page is laid over the
 * page and the cursor becomes a PointFlow pin. Nothing leaves this page until the person presses Send.
 */
(() => {
  if (globalThis.pointflowPointer) return;
  let close = null;

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .cover { position: fixed; inset: 0; overflow: hidden; cursor: crosshair; touch-action: none; user-select: none; -webkit-user-select: none; font: 400 15px/1.45 Inter, ui-sans-serif, system-ui, sans-serif; color: #fff; outline: none; }
    .cover.marked { cursor: default; }
    canvas.still { position: absolute; inset: 0; width: 100%; height: 100%; }
    .region { position: absolute; border: 2px solid #ffb829; box-shadow: 0 0 0 1px #000, 0 0 0 100vmax rgb(0 0 0 / .5); pointer-events: none; }
    .pin { position: absolute; left: 0; top: 0; width: 28px; height: 28px; border-radius: 14px 14px 14px 0; background: #ffb829; box-shadow: 0 0 0 1px #000; pointer-events: none; }
    .pin::after { content: ''; position: absolute; inset: 10px; border-radius: 50%; background: #000; }
    .panel { border: 1px solid #3a3a3a; border-radius: 16px; background: #000; box-shadow: 0 12px 40px rgb(0 0 0 / .45); }
    .steps { position: absolute; left: 50%; top: 20px; transform: translateX(-50%); display: flex; gap: 20px; margin: 0; padding: 12px 20px; list-style: none; white-space: nowrap; color: #9a9a9a; pointer-events: none; }
    .steps li { display: flex; align-items: center; gap: 8px; }
    .steps b { display: grid; place-items: center; width: 24px; height: 24px; border-radius: 50%; background: #262626; font-size: 13px; font-weight: 600; }
    .steps .now { color: #fff; font-weight: 600; }
    .steps .now b { background: #ffb829; color: #000; }
    .hint { position: absolute; left: 50%; bottom: 24px; transform: translateX(-50%); max-width: calc(100vw - 32px); margin: 0; padding: 12px 20px; text-align: center; pointer-events: none; }
    .card { position: absolute; right: 24px; top: 50%; transform: translateY(-50%); display: grid; gap: 14px; width: 400px; max-width: calc(100vw - 48px); max-height: calc(100vh - 32px); overflow: auto; padding: 20px; }
    .card.left { right: auto; left: 24px; }
    h2 { margin: 0; font-size: 20px; font-weight: 600; line-height: 1.25; }
    p { margin: 0; color: #bdbdbd; }
    p.bad { color: #ffb829; }
    canvas.thumb { justify-self: start; max-width: 100%; max-height: 110px; border: 1px solid #3a3a3a; border-radius: 6px; }
    form { display: grid; gap: 14px; margin: 0; }
    label { display: grid; gap: 6px; color: #bdbdbd; }
    input { width: 100%; padding: 10px 12px; border: 1px solid #6b6b6b; border-radius: 10px; background: #141414; color: #fff; font: inherit; user-select: text; -webkit-user-select: text; }
    input::placeholder { color: #9a9a9a; }
    .list { display: grid; gap: 4px; }
    button { font: inherit; color: #fff; cursor: pointer; }
    button.issue { display: grid; grid-template-columns: auto 1fr; gap: 10px; padding: 9px 12px; border: 1px solid transparent; border-radius: 10px; background: #141414; text-align: left; }
    button.issue:hover { background: #262626; }
    button.issue[aria-pressed=true] { border-color: #ffb829; background: #262626; }
    button.issue strong { font-weight: 600; white-space: nowrap; }
    button.issue span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #bdbdbd; }
    button.main { padding: 12px 16px; border: 0; border-radius: 10px; background: #ffb829; color: #000; font-weight: 600; }
    button.main:disabled { background: #3a3a3a; color: #bdbdbd; cursor: default; }
    .row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px; }
    button.link { padding: 4px 0; border: 0; background: none; text-decoration: underline; text-decoration-color: #6b6b6b; text-underline-offset: 4px; }
    button.link:hover { text-decoration-color: #fff; }
    button:focus-visible, input:focus-visible { outline: 3px solid #fff; outline-offset: 2px; }
    .cover.dragging .steps, .cover.dragging .hint { opacity: .15; }
    [hidden] { display: none !important; }
    @media (max-width: 640px) { .steps li:not(.now) { display: none; } }
  `;

  const el = (tag, className = '', text = '') => Object.assign(document.createElement(tag), { className, textContent: text });
  const button = (className, text, press) => Object.assign(el('button', className, text), { type: 'button', onclick: press });
  const blobOf = (canvas, type = 'image/png', quality) => new Promise((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(new Error('No picture'))), type, quality));
  const base64Of = (blob) => new Promise((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(reader.result.slice(reader.result.indexOf(',') + 1));
    reader.onerror = () => fail(reader.error);
    reader.readAsDataURL(blob);
  });
  const ask = (message) => chrome.runtime.sendMessage(message).then((answer) => answer ?? { error: 'Something went wrong. Try again.' }, () => ({ error: 'The extension was updated. Reload this page and mark it again.' }));

  /** PointFlow opens pictures up to 3.5 MB, so a very large one is saved more tightly. */
  async function fit(canvas) {
    const LIMIT = 3_300_000;
    const png = await blobOf(canvas);
    if (png.size <= LIMIT) return png;
    for (let scale = 1; ; scale *= 0.75) {
      const small = Object.assign(document.createElement('canvas'), { width: Math.round(canvas.width * scale), height: Math.round(canvas.height * scale) });
      small.getContext('2d').drawImage(canvas, 0, 0, small.width, small.height);
      const jpeg = await blobOf(small, 'image/jpeg', 0.9);
      if (jpeg.size <= LIMIT) return jpeg;
    }
  }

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
    cover.setAttribute('aria-label', 'Mark a problem for PointFlow');
    const still = Object.assign(el('canvas', 'still'), { width: bitmap.width, height: bitmap.height });
    still.getContext('2d').drawImage(bitmap, 0, 0);
    const region = el('div', 'region');
    const pin = el('div', 'pin');
    const steps = el('ol', 'steps panel');
    ['Mark the problem', 'Choose the Jira issue', 'Open PointFlow'].forEach((text, i) => {
      const step = el('li');
      step.append(el('b', '', String(i + 1)), text);
      steps.append(step);
    });
    const hint = el('p', 'hint panel', 'Drag a box around the problem. Click once to use the whole page. Press Esc to cancel.');
    hint.setAttribute('role', 'status');
    const card = el('div', 'card panel');
    cover.append(still, region, pin, steps, hint, card);
    root.append(cover);

    const before = document.activeElement;
    // An open modal makes everything outside it inert, so the cover has to live inside it.
    ([...document.querySelectorAll('dialog:modal')].pop() ?? document.documentElement).append(host);
    host.showPopover();
    window.focus();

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
    let marked = false;
    let sending = false;
    let latest = 0; // Answers to older searches are dropped.
    let timer = 0;

    function begin() {
      latest++;
      clearTimeout(timer);
      start = null;
      marked = false;
      cover.classList.remove('marked');
      region.hidden = pin.hidden = card.hidden = true;
      hint.hidden = false;
      now(0);
      cover.focus({ preventScroll: true });
    }
    const now = (n) => [...steps.children].forEach((s, i) => {
      s.className = i === n ? 'now' : '';
      i === n ? s.setAttribute('aria-current', 'step') : s.removeAttribute('aria-current');
    });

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

    /** Step two. Everything the person can do with the picture is on this card. */
    function choose(r) {
      marked = true;
      cover.classList.add('marked');
      pin.hidden = hint.hidden = true;
      card.hidden = false;
      // The card stays off the marked part when there is room on the other side.
      card.classList.toggle('left', r.w < 1 && r.x + r.w / 2 > 0.5);
      now(1);

      const x = Math.round(r.x * bitmap.width);
      const y = Math.round(r.y * bitmap.height);
      const cut = el('canvas', 'thumb');
      cut.width = Math.max(1, Math.min(bitmap.width - x, Math.round(r.w * bitmap.width)));
      cut.height = Math.max(1, Math.min(bitmap.height - y, Math.round(r.h * bitmap.height)));
      cut.getContext('2d').drawImage(bitmap, -x, -y);

      const body = el('div');
      const note = el('p');
      note.setAttribute('role', 'status');
      const say = (text = '', bad = false) => {
        note.textContent = text;
        note.className = bad ? 'bad' : '';
        note.hidden = !text;
      };
      const copy = button('link', 'Copy picture', async () => {
        try {
          // The clipboard is missing on plain http pages, and a page can refuse it.
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': blobOf(cut) })]);
          say('Copied. Open PointFlow in Jira, click inside it, and paste.');
        } catch {
          say('This page does not allow copying. Use Save picture instead.', true);
        }
      });
      const save = button('link', 'Save picture', async () => {
        const url = URL.createObjectURL(await blobOf(cut));
        Object.assign(document.createElement('a'), { href: url, download: 'pointflow-marked.png' }).click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
        say('Saved to your downloads. Drop it into PointFlow.');
      });
      const row = el('div', 'row');
      row.append(button('link', 'Mark again', () => sending || begin()), copy, save, button('link', 'Cancel', () => close?.()));
      card.replaceChildren(cut, body, note, row);
      say();
      void load(body, say, cut);
    }

    async function load(body, say, cut, site) {
      const mine = ++latest;
      body.replaceChildren(el('h2', '', 'Finding your Jira issues'));
      const answer = await ask({ type: 'issues', site });
      if (mine !== latest || !close) return;
      if (answer.need === 'site' || answer.error) return askSite(body, say, cut, answer.error);
      if (answer.need === 'login') return askLogin(body, say, cut, answer.site);
      pick(body, say, cut, answer);
    }

    function askSite(body, say, cut, problem) {
      const form = el('form');
      const field = el('label', '', 'Your Jira address');
      const input = Object.assign(el('input'), { placeholder: 'your-team.atlassian.net', autocomplete: 'off', spellcheck: false });
      field.append(input);
      form.append(el('h2', '', 'Where is your Jira?'), field, Object.assign(el('button', 'main', 'Continue'), { type: 'submit' }));
      form.onsubmit = (e) => {
        e.preventDefault();
        const site = input.value.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0];
        if (!/^[a-z0-9-]+\.atlassian\.net$/.test(site)) return say('Use an address like your-team.atlassian.net. You can copy it from a Jira tab.', true);
        say();
        void load(body, say, cut, site);
      };
      body.replaceChildren(form);
      say(problem ?? '', !!problem);
      input.focus();
    }

    function askLogin(body, say, cut, site) {
      const form = el('form');
      const again = Object.assign(el('button', 'main', 'I have signed in'), { type: 'submit' });
      form.append(el('h2', '', 'Sign in to Jira first'), el('p', '', `Sign in at ${site}, then come back to this tab. Your marked picture stays here.`), again, button('link', 'Open Jira', () => void ask({ type: 'signIn', site })));
      form.onsubmit = (e) => {
        e.preventDefault();
        say();
        void load(body, say, cut, site);
      };
      body.replaceChildren(form);
      say();
      again.focus();
    }

    function pick(body, say, cut, { site, issues }) {
      const form = el('form');
      const field = el('label', '', 'Search, or paste an issue key or link');
      const input = Object.assign(el('input'), { placeholder: 'For example KAN-9', autocomplete: 'off', spellcheck: false });
      const list = el('div', 'list');
      const go = Object.assign(el('button', 'main'), { type: 'submit' });
      const where = el('div', 'row');
      where.append(el('p', '', site), button('link', 'Change', () => sending || askSite(body, say, cut)));
      field.append(input);
      form.append(el('h2', '', 'Which Jira issue is this for?'), field, list, go, where);
      let chosen = null;

      const select = (key) => {
        chosen = key;
        go.disabled = !key;
        go.textContent = key ? `Send to ${key}` : 'Choose an issue';
        for (const b of list.children) if (b.dataset.key) b.setAttribute('aria-pressed', String(b.dataset.key === key));
      };
      const fill = (found, typed = '') => {
        const items = /^[A-Z][A-Z0-9_]*-\d+$/.test(typed) && !found.some((i) => i.key === typed) ? [{ key: typed, summary: 'Use this issue' }, ...found].slice(0, 5) : found;
        list.replaceChildren(...items.map(({ key, summary }) => {
          const b = button('issue', '', () => sending || select(key));
          b.dataset.key = key;
          b.title = summary;
          b.append(el('strong', '', key), el('span', '', summary));
          return b;
        }));
        if (!items.length) list.append(el('p', '', typed ? 'Nothing matches. Try the issue key.' : 'No recent issues. Search, or paste an issue key.'));
        select((items.find((i) => i.key === typed) ?? items[0])?.key ?? null);
      };

      input.oninput = () => {
        const mine = ++latest;
        clearTimeout(timer);
        say();
        // Nothing can be sent while the list is about to change.
        select(null);
        const link = input.value.match(/^https?:\/\/([a-z0-9-]+\.atlassian\.net)\/.*?([A-Z][A-Z0-9_]*-\d+)/i);
        timer = setTimeout(async () => {
          const typed = (link?.[2] ?? input.value).trim();
          const key = typed.toUpperCase();
          const answer = await ask({ type: 'issues', site: link?.[1].toLowerCase() ?? site, query: typed });
          if (mine !== latest || !close) return;
          if (answer.need === 'login') return askLogin(body, say, cut, answer.site);
          if (answer.need || answer.error) return say(answer.error ?? 'Jira did not answer. Try again.', true);
          site = answer.site;
          where.firstChild.textContent = site;
          fill(answer.issues, key);
        }, 250);
      };
      form.onsubmit = async (e) => {
        e.preventDefault();
        if (!chosen || sending) return;
        const key = chosen;
        sending = true;
        go.disabled = input.disabled = true;
        go.textContent = `Adding the picture to ${key}`;
        say();
        let answer;
        try {
          const blob = await fit(cut);
          const time = new Date().toTimeString().slice(0, 8).replaceAll(':', '');
          const name = `marked-${location.hostname || 'page'}-${time}.${blob.type === 'image/png' ? 'png' : 'jpg'}`;
          answer = await ask({ type: 'send', site, key, base64: await base64Of(blob), mime: blob.type, name });
        } catch {
          answer = { error: 'The picture could not be prepared. Mark it again.' };
        }
        sending = false;
        if (!close) return;
        if (answer.ok) return close();
        if (answer.need === 'login') return askLogin(body, say, cut, site);
        input.disabled = false;
        select(key);
        say(answer.error, true);
      };
      body.replaceChildren(form);
      fill(issues);
      say();
      (go.disabled ? input : go).focus();
    }

    on(cover, 'pointerdown', (e) => {
      if (marked || start || e.button) return;
      cover.setPointerCapture(e.pointerId);
      cover.classList.add('dragging');
      start = at(e);
    });
    on(cover, 'pointermove', (e) => {
      if (marked) return;
      pin.hidden = false;
      pin.style.transform = `translate(${e.clientX + 4}px, ${e.clientY - 32}px)`;
      if (start) show(between(start, at(e)));
    });
    on(cover, 'pointercancel', () => {
      start = null;
      cover.classList.remove('dragging');
      region.hidden = true;
    });
    on(cover, 'pointerup', (e) => {
      if (marked || !start) return;
      const r = between(start, at(e));
      start = null;
      cover.classList.remove('dragging');
      const drawn = r.w > 0.01 && r.h > 0.01;
      region.hidden = !drawn;
      choose(drawn ? r : { x: 0, y: 0, w: 1, h: 1 });
    });
    // Keys and clicks stay here, so the page's own shortcuts and menus do not react.
    on(window, 'keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (!sending) close?.();
      } else if (e.key === 'Enter' && !marked) {
        e.preventDefault();
        choose({ x: 0, y: 0, w: 1, h: 1 });
      }
      e.stopImmediatePropagation();
    });
    for (const type of ['keyup', 'keypress']) on(window, type, (e) => e.stopImmediatePropagation());
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'contextmenu', 'focusin', 'input', 'paste', 'copy']) on(host, type, (e) => e.stopPropagation());
    on(cover, 'wheel', (e) => card.contains(e.target) || e.preventDefault());
    on(window, 'resize', () => marked || close?.());
    begin();
  };
})();
