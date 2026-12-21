// Kelpline: a made-up seafood wholesaler, used to test PointFlow. Every name and number is invented.
// Six problems are planted on purpose. Search this folder for "PLANTED BUG" to find them.
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const money = (n) => '$' + n.toLocaleString('en-US');
const TODAY = new Date(2026, 11, 21);
const day = (d) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const plus = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

const CUSTOMERS = [
  ['The Copper Ladle', 'Ines Fairweather', 'ines@copperladle.example', 'Tue, Fri'],
  ['Saltmarsh Bistro', 'Tobias Renn', 'orders@saltmarsh.example', 'Mon, Thu'],
  ['Old Lighthouse Hotel and Conference Centre', 'Priya Nandakumar', 'kitchen@oldlighthouse.example', 'Daily'],
  ['Noodle Wharf', 'Daniel Osei', 'daniel@noodlewharf.example', 'Wed'],
  ['Pier Nine Grill', 'Greta Holm', 'greta@pier9.example', 'Tue, Sat'],
  ['Bramble & Brine', 'Yusuf Adeyemi', 'yusuf@bramblebrine.example', 'Thu'],
].map(([name, contact, email, days]) => ({ name, contact, email, days }));
const GOODS = [['Atlantic cod fillet', 'kg', 19], ['Rope-grown mussels', 'kg', 8], ['King scallops', 'dozen', 27], ['Smoked haddock', 'kg', 22], ['Brown crab', 'each', 11], ['Dried kelp', 'pack', 6]];
// [customer, days ago, paid, then item and quantity pairs]
const orders = [
  [0, 0, 0, 0, 12, 1, 10], [2, 0, 0, 2, 14, 0, 20], [4, 1, 0, 4, 18], [1, 2, 1, 1, 25, 5, 8], [3, 3, 0, 5, 30, 1, 12], [2, 4, 1, 0, 24, 3, 10],
  [5, 6, 0, 3, 9, 4, 12], [0, 8, 1, 2, 10], [4, 11, 0, 0, 16, 2, 6], [1, 15, 1, 1, 30], [2, 17, 0, 0, 30, 2, 12], [3, 19, 1, 5, 24, 0, 8],
  [5, 20, 0, 4, 20], [0, 22, 1, 3, 14, 1, 8], [4, 24, 1, 2, 9, 0, 11], [1, 27, 0, 1, 22, 3, 7],
].map(([c, ago, paid, ...items], i) => {
  const lines = [];
  for (let k = 0; k < items.length; k += 2) lines.push({ item: items[k], qty: items[k + 1] });
  return { id: 4821 - i, customer: c, placed: plus(TODAY, -ago), paid: !!paid, lines };
});
const total = (o) => o.lines.reduce((s, l) => s + GOODS[l.item][2] * l.qty, 0);
const due = (o) => plus(o.placed, 14);
const late = (o) => due(o) < TODAY;
const status = (o) => (o.paid ? 'Paid' : late(o) ? 'Overdue' : 'Open');
const MONTHS = {
  'November 2026': [['1 to 8 Nov', 61, 18420], ['9 to 15 Nov', 74, 22915], ['16 to 22 Nov', 69, 20380], ['23 to 30 Nov', 88, 27640]],
  'October 2026': [['1 to 8 Oct', 54, 16210], ['9 to 15 Oct', 66, 19870], ['16 to 22 Oct', 71, 21455], ['23 to 31 Oct', 63, 18990]],
};
const state = {
  status: 'All', find: '', month: 'November 2026', menu: false, failed: false, packed: new Set(),
  settings: { name: 'Kelpline Harbour Street', email: 'accounts@kelpline.example', remind: '3', weekly: true }, draft: null,
};

let clear;
const toast = (text) => { $('#toast').textContent = text; clearTimeout(clear); clear = setTimeout(() => ($('#toast').textContent = ''), 3500); };
const orderRows = (list, short) => list.map((o) => `<tr class="go" data-order="${o.id}"><td><button class="link">#${o.id}</button></td><td>${esc(CUSTOMERS[o.customer].name)}</td>${short ? '' : `<td>${day(o.placed)}</td>`}<td>${day(due(o))}</td><td><span class="status ${status(o)}">${status(o)}</span></td><td class="num">${money(total(o))}</td></tr>`).join('');
const orderTable = (list, short) => `<div class="wide"><table><thead><tr><th>Order</th><th>Customer</th>${short ? '' : '<th>Placed</th>'}<th>Due</th><th>Status</th><th class="num">Total</th></tr></thead><tbody>${orderRows(list, short) || '<tr><td colspan="6" class="soft">No orders match.</td></tr>'}</tbody></table></div>`;

const PAGES = {
  overview() {
    const unpaid = orders.filter((o) => !o.paid);
    const sum = (list) => money(list.reduce((s, o) => s + total(o), 0));
    const today = orders.filter((o) => +o.placed === +TODAY);
    return `<div class="head"><h1>Good morning, Mara</h1><button class="btn main" data-do="new">New order</button></div>
      <div class="figures"><div>Owed to you<b>${sum(unpaid)}</b></div><div>Overdue<b>${sum(unpaid.filter(late))}</b></div><div>Orders today<b>${today.length}</b></div></div>
      <div class="two"><section><h2>Latest orders</h2>${orderTable(orders.slice(0, 6), true)}</section>
      <section><h2>To pack today</h2><ul class="pack">${today.flatMap((o) => o.lines.map((l, i) => { const k = `${o.id}-${i}`; return `<li><label><input type="checkbox" data-pack="${k}" ${state.packed.has(k) ? 'checked' : ''}><span>${l.qty} ${GOODS[l.item][1]} ${GOODS[l.item][0]}, order #${o.id}</span></label></li>`; })).join('')}</ul></section></div>`;
  },
  orders() {
    const list = orders.filter((o) => {
      if (state.find && !`${o.id} ${CUSTOMERS[o.customer].name}`.toLowerCase().includes(state.find.toLowerCase())) return false;
      // PLANTED BUG 3: Overdue looks only at the due date, so orders that are already paid are listed too.
      if (state.status === 'Overdue') return late(o);
      return state.status === 'All' || status(o) === state.status;
    });
    return `<div class="head"><h1>Orders</h1><button class="btn main" data-do="new">New order</button></div>
      <div class="head"><div class="tabs">${['All', 'Open', 'Overdue', 'Paid'].map((s) => `<button data-status="${s}" aria-pressed="${s === state.status}">${s}</button>`).join('')}</div>
      <input id="find" type="search" placeholder="Search orders" aria-label="Search orders" value="${esc(state.find)}" style="margin-left:auto"></div>
      <p class="soft" style="margin-bottom:8px">${list.length} ${list.length === 1 ? 'order' : 'orders'}</p>${orderTable(list)}`;
  },
  reports() {
    const weeks = MONTHS[state.month];
    const add = (rows, i) => rows.reduce((s, r) => s + r[i], 0);
    const top = Math.max(...weeks.map((w) => w[2])) * 1.15;
    // PLANTED BUG 2: the headline leaves out the last week, so it does not match the total under the table.
    const headline = add(weeks.slice(0, -1), 2);
    // PLANTED BUG 1: Export is hidden in the More menu, and it always fails.
    return `<div class="head"><h1>Monthly revenue</h1><select id="month" aria-label="Month">${Object.keys(MONTHS).map((m) => `<option ${m === state.month ? 'selected' : ''}>${m}</option>`).join('')}</select>
      <button class="btn" data-do="print">Print</button><div class="menu"><button class="btn" data-do="menu" aria-expanded="${state.menu}">More</button>${state.menu ? `<ul><li><button data-do="copy">Duplicate</button></li><li><button data-do="schedule">Schedule email</button></li><li><button data-do="export">Export CSV</button></li><li><button class="bad" data-do="remove">Delete report</button></li></ul>` : ''}</div></div>
      ${state.failed ? '<div class="alert" role="alert"><span>Export failed. Error 4012.</span><button class="link" data-do="dismiss">Dismiss</button></div>' : ''}
      <div class="figures"><div>Total revenue<b>${money(headline)}</b></div><div>Orders<b>${add(weeks, 1)}</b></div></div>
      <div class="two"><section><h2>Revenue by week</h2><div class="bars" style="margin-top:34px">${weeks.map((w) => `<div style="height:${(w[2] / top) * 100}%"><span>${money(w[2])}</span></div>`).join('')}</div><div class="under">${weeks.map((w) => `<span>${w[0]}</span>`).join('')}</div></section>
      <section><h2>Breakdown</h2><table><thead><tr><th>Week</th><th class="num">Orders</th><th class="num">Revenue</th></tr></thead><tbody>${weeks.map((w) => `<tr><td>${w[0]}</td><td class="num">${w[1]}</td><td class="num">${money(w[2])}</td></tr>`).join('')}</tbody><tfoot><tr><td>Total</td><td class="num">${add(weeks, 1)}</td><td class="num">${money(add(weeks, 2))}</td></tr></tfoot></table></section></div>`;
  },
  customers() {
    return `<div class="head"><h1>Customers</h1></div><div class="wide"><table class="customers"><thead><tr><th>Name</th><th>Contact</th><th>Email</th><th>Delivery</th><th class="num">Orders</th></tr></thead><tbody>${CUSTOMERS.map((c, i) => `<tr><td>${esc(c.name)}</td><td>${esc(c.contact)}</td><td>${esc(c.email)}</td><td>${c.days}</td><td class="num">${orders.filter((o) => o.customer === i).length}</td></tr>`).join('')}</tbody></table></div>`;
  },
  settings() {
    const s = (state.draft ??= { ...state.settings });
    return `<div class="head"><h1>Settings</h1></div><form class="settings">
      <label class="field"><span>Business name</span><input name="name" value="${esc(s.name)}"></label>
      <label class="field" id="email"><span>Invoice email</span><input name="email" value="${esc(s.email)}" autocomplete="off"><small>Copies of every invoice go here.</small></label>
      <label class="field"><span>Payment reminder</span><select name="remind">${[['0', 'Never'], ['3', '3 days after the due date'], ['7', '7 days after the due date']].map(([v, t]) => `<option value="${v}" ${v === s.remind ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label class="tick"><input type="checkbox" name="weekly" ${s.weekly ? 'checked' : ''}><span>Email me a summary every Monday</span></label>
      <div><button class="btn main" id="save">Save changes</button></div></form>`;
  },
  help() {
    // PLANTED BUG 6: this article describes an Export button that is no longer on the toolbar.
    return `<div class="head"><h1>Export a monthly report</h1></div><article>
      <p class="soft">Help centre. Last updated 14 March 2025.</p>
      <h2>Before you start</h2><p>You need the Manager role to export reports. Exports cover one calendar month.</p>
      <h2>Steps</h2><ol><li>Open Reports and choose a month.</li><li>Click the green Export button at the top right of the page.</li><li>Choose Excel or CSV.</li><li>The file downloads straight away.</li></ol>
      <h2>If the export does not start</h2><p>Refresh the page and try again. If it still does not start, contact support with the month you chose.</p></article>`;
  },
};
// PLANTED BUG 5: addresses with a plus sign are valid, but this check rejects them.
const validEmail = (v) => /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+\.[a-z]+$/.test(v);
function checkSettings() {
  const ok = validEmail(state.draft.email);
  $('#email').classList.toggle('wrong', !ok);
  $('#email small').textContent = ok ? 'Copies of every invoice go here.' : 'Enter a valid email address.';
  $('#save').disabled = !ok || JSON.stringify(state.draft) === JSON.stringify(state.settings);
}

const route = () => location.hash.replace(/^#\//, '').split('?');
function render() {
  const name = PAGES[route()[0]] ? route()[0] : 'overview';
  const title = (n) => n[0].toUpperCase() + n.slice(1);
  document.title = `${title(name)} | Kelpline`;
  $('#links').innerHTML = Object.keys(PAGES).map((n) => `<a href="#/${n}" ${n === name ? 'aria-current="page"' : ''}>${title(n)}</a>`).join('');
  $('#page').innerHTML = PAGES[name]();
  if (name === 'settings') checkSettings();
}
/** A link can open a page in a given state, for example #/orders?status=Overdue */
function arrive() {
  const q = new URLSearchParams(route()[1] ?? '');
  Object.assign(state, { menu: q.has('menu'), failed: q.has('failed'), status: q.get('status') ?? 'All', find: '', draft: q.has('email') ? { ...state.settings, email: q.get('email') } : null });
  render();
  scrollTo(0, 0);
}

const show = (html) => { $('#dialog').innerHTML = html; if (!$('#dialog').open) $('#dialog').showModal(); };
function showOrder(id) {
  const o = orders.find((x) => x.id === id);
  show(`<h2>Order #${o.id}</h2><p class="soft">${esc(CUSTOMERS[o.customer].name)}, placed ${day(o.placed)}</p><table><thead><tr><th>Item</th><th class="num">Quantity</th><th class="num">Price</th></tr></thead><tbody>${o.lines.map((l) => `<tr><td>${GOODS[l.item][0]}</td><td class="num">${l.qty} ${GOODS[l.item][1]}</td><td class="num">${money(GOODS[l.item][2] * l.qty)}</td></tr>`).join('')}</tbody><tfoot><tr><td>Total</td><td></td><td class="num">${money(total(o))}</td></tr></tfoot></table>
    <div class="row"><button class="btn" data-do="close">Close</button>${o.paid ? '' : `<button class="btn main" data-paid="${o.id}">Mark as paid</button>`}</div>`);
}
const newOrder = () => show(`<h2>New order</h2><form method="dialog" id="new"><label class="field"><span>Customer</span><select name="customer">${CUSTOMERS.map((c, i) => `<option value="${i}">${esc(c.name)}</option>`).join('')}</select></label>
  <label class="field"><span>Item</span><select name="item">${GOODS.map((g, i) => `<option value="${i}">${g[0]}, ${money(g[2])} per ${g[1]}</option>`).join('')}</select></label>
  <label class="field"><span>Quantity</span><input name="qty" type="number" min="1" max="500" value="10" required></label>
  <div class="row"><button class="btn" type="button" data-do="close">Cancel</button><button class="btn main">Place order</button></div></form>`);

const DO = {
  new: newOrder,
  close: () => $('#dialog').close(),
  menu: () => { state.menu = !state.menu; render(); },
  print: () => print(),
  copy: () => { state.menu = false; render(); toast('Report duplicated.'); },
  schedule: () => { state.menu = false; render(); toast('This report will be emailed on the 1st of each month.'); },
  remove: () => { state.menu = false; render(); toast('The monthly report cannot be deleted while it is scheduled.'); },
  export: () => { state.menu = false; state.failed = false; render(); toast('Preparing your file'); setTimeout(() => { toast(''); state.failed = true; if (route()[0] === 'reports') render(); }, 1400); },
  dismiss: () => { state.failed = false; render(); },
};
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-do],[data-status],[data-paid],[data-order]');
  if (!el) { if (state.menu) { state.menu = false; render(); } return; }
  const d = el.dataset;
  if (d.do) DO[d.do]();
  else if (d.status) { state.status = d.status; render(); }
  else if (d.paid) { orders.find((o) => o.id === +d.paid).paid = true; $('#dialog').close(); render(); toast(`Order #${d.paid} is marked as paid.`); }
  else showOrder(+d.order);
});
document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.id === 'find') { state.find = t.value; render(); const f = $('#find'); f.focus(); f.setSelectionRange(f.value.length, f.value.length); }
  else if (t.id === 'month') { state.month = t.value; state.failed = false; render(); }
  else if (t.dataset.pack) t.checked ? state.packed.add(t.dataset.pack) : state.packed.delete(t.dataset.pack);
  else if (t.closest('.settings')) { state.draft[t.name] = t.type === 'checkbox' ? t.checked : t.value; checkSettings(); }
});
document.addEventListener('submit', (e) => {
  if (e.target.id === 'new') {
    const f = new FormData(e.target);
    orders.unshift({ id: orders[0].id + 1, customer: +f.get('customer'), placed: TODAY, paid: false, lines: [{ item: +f.get('item'), qty: +f.get('qty') }] });
    setTimeout(() => { render(); toast(`Order #${orders[0].id} placed.`); });
  } else { e.preventDefault(); state.settings = { ...state.draft }; checkSettings(); toast('Settings saved.'); }
});
addEventListener('hashchange', arrive);
arrive();
