/**
 * Marking starts only when the person clicks the icon or presses the shortcut. A picture leaves the page only when they
 * press Send, and only for the Jira issue they chose. Jira is reached with the sign-in this browser already has.
 */
const SITE = /^[a-z0-9-]+\.atlassian\.net$/;
const KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
const TITLE = 'Mark a problem for PointFlow';
const nap = (ms) => new Promise((done) => setTimeout(done, ms));

async function mark(tab) {
  try {
    // Taken first, so open menus and hover states stay in the picture.
    const picture = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['pointer.js'] });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: (p) => globalThis.pointflowPointer(p), args: [picture] });
    await label(tab.id, '', TITLE);
  } catch (e) {
    // Browser pages and the extension store do not let extensions in.
    console.warn('PointFlow Pointer could not start here:', e);
    await label(tab.id, '!', 'PointFlow Pointer cannot run on this page. Try a normal website.');
  }
}

async function label(tabId, text, title) {
  await chrome.action.setBadgeText({ tabId, text });
  await chrome.action.setTitle({ tabId, title });
}

/** The Jira site used last, or else the one open in a tab. */
async function knownSite() {
  const { site } = await chrome.storage.local.get('site');
  if (site) return site;
  const open = await chrome.tabs.query({ url: 'https://*.atlassian.net/*' });
  const latest = open.sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0];
  return latest ? new URL(latest.url).hostname : null;
}

/** Recently viewed issues, or matches for what was typed. */
async function issues({ site: asked, query = '' }) {
  const site = asked ?? (await knownSite());
  if (!site || !SITE.test(site)) return { need: 'site' };
  const get = (path) => fetch(`https://${site}${path}`, { credentials: 'include', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(12_000) });
  let res;
  try {
    res = await get(`/rest/api/3/issue/picker?showSubTasks=true&currentJQL=&query=${encodeURIComponent(query)}`);
  } catch {
    return { need: 'site', error: `${site} did not answer. Check the address and your connection.` };
  }
  if (res.status === 401 || res.status === 403) return { need: 'login', site };
  if (!res.ok) return { need: 'site', error: `No Jira was found at ${site}.` };
  const found = new Map();
  for (const section of (await res.json()).sections ?? []) for (const i of section.issues ?? []) found.set(i.key, i.summaryText);
  // Signed out, Jira can answer with an empty list instead of an error.
  if (!found.size && (await get('/rest/api/3/myself').catch(() => null))?.status === 401) return { need: 'login', site };
  await chrome.storage.local.set({ site });
  return { site, issues: [...found].slice(0, 5).map(([key, summary]) => ({ key, summary })) };
}

async function ready(tabId) {
  for (let i = 0; i < 125; i++) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === 'unloaded') await chrome.tabs.reload(tabId);
    if (tab.status === 'complete' && tab.url) return tab;
    await nap(200);
  }
  throw new Error('Jira took too long to open');
}

/** Runs inside the Jira tab, so Jira sees an ordinary request from its own page. */
async function attach(key, base64, type, name) {
  const body = new FormData();
  body.append('file', new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type }), name);
  const res = await fetch(`/rest/api/3/issue/${key}/attachments`, { method: 'POST', headers: { 'X-Atlassian-Token': 'no-check', Accept: 'application/json' }, body });
  if (!res.ok) return { status: res.status };
  // PointFlow offers the first three pictures of an issue.
  const issue = await fetch(`/rest/api/3/issue/${key}?fields=attachment`).then((r) => r.json()).catch(() => null);
  const pictures = (issue?.fields?.attachment ?? []).filter((a) => /^image\/(png|jpe?g)$/.test(a.mimeType));
  return { status: 200, listed: pictures.slice(0, 3).some((a) => a.filename === name) };
}

async function send({ site, key, base64, mime, name }) {
  if (!SITE.test(site) || !KEY.test(key)) return { error: 'Choose a Jira issue first.' };
  const open = (await chrome.tabs.query({ url: `https://${site}/*` })).find((t) => new URL(t.url).pathname.split('/').pop() === key);
  // Jira opens behind the page, so nothing moves until the picture has arrived.
  const tab = open ?? (await chrome.tabs.create({ url: `https://${site}/browse/${key}`, active: false }));
  const giveUp = async (answer) => {
    if (!open) await chrome.tabs.remove(tab.id).catch(() => {});
    return answer;
  };
  let started = false;
  let result;
  try {
    if (new URL((await ready(tab.id)).url).hostname !== site) return giveUp({ need: 'login', site });
    started = true;
    [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: attach, args: [key, base64, mime, name] });
  } catch (e) {
    console.warn('PointFlow Pointer could not send:', e);
  }
  if (!result) return giveUp({ error: started ? `Jira did not confirm the picture. Look at ${key} before you send it again.` : 'Jira did not open. Check your connection and try again.' });
  if (result.status === 401) return giveUp({ need: 'login', site });
  if (result.status === 404) return giveUp({ error: `${key} was not found, or you cannot open it.` });
  if (result.status === 403) return giveUp({ error: `You are not allowed to add pictures to ${key}.` });
  if (result.status === 413) return giveUp({ error: 'Jira says this picture is too big. Mark a smaller part.' });
  if (result.status !== 200) return giveUp({ error: `Jira refused the picture (error ${result.status}).` });

  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
  // The picture is safe by now. Missing only the note about what to do next is not a failure.
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['arrived.js'] });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: (x) => globalThis.pointflowArrived(x), args: [{ key, name, base64, listed: result.listed, reused: !!open }] });
  } catch (e) {
    console.warn('PointFlow Pointer could not show the next step:', e);
  }
  return { ok: true };
}

const actions = { issues, send, signIn: ({ site }) => SITE.test(site) && chrome.tabs.create({ url: `https://${site}/jira` }).then(() => ({})) };

chrome.action.onClicked.addListener(mark);
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !Object.hasOwn(actions, message?.type)) return;
  Promise.resolve(actions[message.type](message)).then(reply, (e) => (console.warn(e), reply({ error: 'Something went wrong. Try again.' })));
  return true;
});
