/**
 * Runs only when the person clicks the icon or presses the shortcut. The picture is taken first, so open menus and
 * hover states stay in it. It goes to the page's own tab and nowhere else.
 */
async function point(tab) {
  try {
    const picture = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['pointer.js'] });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: (p) => globalThis.pointflowPointer(p), args: [picture] });
    await label(tab.id, '', 'Point at a problem');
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

chrome.action.onClicked.addListener(point);
