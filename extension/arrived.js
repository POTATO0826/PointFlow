/** Shown in Jira once the picture is on the issue: what happened, and the one thing to do next. */
(() => {
  let host = null;
  const CSS = `
    :host { all: initial; }
    .card { width: 340px; padding: 20px; border: 1px solid #3a3a3a; border-radius: 16px; background: #000; color: #fff; font: 400 15px/1.45 Inter, ui-sans-serif, system-ui, sans-serif; }
    h2 { margin: 0 0 12px; font-size: 18px; font-weight: 600; }
    ol { margin: 0 0 16px; padding-left: 20px; }
    li { margin-bottom: 6px; overflow-wrap: anywhere; }
    p { margin: 0 0 16px; color: #bdbdbd; }
    button { margin-right: 8px; padding: 10px 16px; border: 0; border-radius: 10px; background: #ffb829; color: #000; font: inherit; font-weight: 600; cursor: pointer; }
    button.plain { background: #262626; color: #fff; }
    button:focus-visible { outline: 3px solid #fff; outline-offset: 2px; }
  `;
  globalThis.pointflowArrived = ({ key, name, base64, listed, reused }) => {
    host?.remove();
    host = document.createElement('div');
    host.setAttribute('popover', 'manual');
    host.style.cssText = 'all:initial;position:fixed;left:24px;bottom:24px;top:auto;right:auto;margin:0;padding:0;border:0;background:none;z-index:2147483647';
    const root = host.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    root.adoptedStyleSheets = [sheet];
    const el = (tag, text = '', className = '') => Object.assign(document.createElement(tag), { textContent: text, className });
    const card = el('div', '', 'card');
    card.setAttribute('role', 'status');
    const steps = el('ol');
    steps.append(el('li', 'Click ••• at the top right of the issue, then Open PointFlow.'), el('li', listed ? `Pick ${name}.` : 'Click Copy picture below, then paste it into PointFlow.'));
    card.append(el('h2', `Picture added to ${key}`), steps);
    if (reused) card.append(el('p', 'If PointFlow is already open here, close it and open it again.'));
    if (!listed) {
      const copy = el('button', 'Copy picture');
      copy.onclick = async () => {
        try {
          const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))]));
          const canvas = Object.assign(document.createElement('canvas'), { width: bitmap.width, height: bitmap.height });
          canvas.getContext('2d').drawImage(bitmap, 0, 0);
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': new Promise((done) => canvas.toBlob(done, 'image/png')) })]);
          copy.textContent = 'Copied';
        } catch {
          copy.textContent = 'Could not copy';
        }
      };
      card.append(copy);
    }
    const ok = el('button', 'Got it', listed ? '' : 'plain');
    ok.onclick = () => host.remove();
    card.append(ok);
    root.append(card);
    document.documentElement.append(host);
    host.showPopover();
  };
})();
