import * as db from './db.js';
import {
  ymd, addDays, parseYmd, rulesToFire, nextOccurrence, describeSched, presetsFor, sameSched, normalizeSched, WEEK,
} from './recur.js';

// ---------- 定数・小道具 ----------
const APP_VERSION = 'v13'; // sw.js の CACHE と同じ番号にする（設定画面のいちばん下に表示）
const COLORS = ['#2f6fed', '#22a559', '#c43bd6', '#e8892b', '#e5484d', '#0fa3b1', '#8a5cf6', '#7c6f64'];
// 印（選択肢に並ぶ順）
const MARKS = {
  someday: { sym: '☁', label: 'Someday' },
  now: { sym: '●', label: 'Now' },
  important: { sym: '★', label: 'Important' },
  next: { sym: '▶', label: 'Next' },
};
// 印の絵。sym（☁●★▶）は文字だけの場所用、表示には markIcon() を使う
const MARK_PATHS = {
  someday: '<path d="M7.5 18.5h9.25a4.25 4.25 0 0 0 .55-8.46A5.75 5.75 0 0 0 6.3 9.4 4.6 4.6 0 0 0 7.5 18.5Z"/>',
  now: '<circle cx="12" cy="12" r="6.5"/>',
  important: '<path d="M12 2.8l2.85 5.9 6.45.85-4.72 4.48 1.2 6.42L12 17.35l-5.78 3.1 1.2-6.42L2.7 9.55l6.45-.85z"/>',
  next: '<path d="M7.5 4.6v14.8L19.3 12z"/>',
};
const markIcon = (k, size = 12) => (k && MARK_PATHS[k]
  ? `<svg class="mi mark-${k}" viewBox="0 0 24 24" width="${size}" height="${size}" fill="currentColor" aria-hidden="true">${MARK_PATHS[k]}</svg>`
  : `<svg class="mi mark-none" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true">${MARK_PATHS.important}</svg>`);
// 一覧の1行：アイコンを決まった幅の中で中央に、その右に文字を左揃え
const iconLine = (icon, label) => `<span class="icon-line"><span class="ico">${icon}</span><span>${label}</span></span>`;
const LEGACY_MARKS = { star: 'important', bolt: 'now', dot: 'next' }; // 旧版の印を読み替える
const markKey = (m) => (m && (MARKS[m] ? m : LEGACY_MARKS[m])) || null;

const DATE_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>';
const REPEAT_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 2l4 4-4 4"/><path d="M3 11V9a3 3 0 0 1 3-3h15"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a3 3 0 0 1-3 3H3"/></svg>';
const SUB_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="5"/><path d="M8 12l3 3 5-6"/></svg>';

// history：完了したタスクの記録（「完了した項目を消す」で消しても残る）
// filter：ボードの絞り込み（印のキー。null なら全部表示）
const state = { cards: [], items: [], rules: [], history: [], filter: null };
const photoUrls = new Map(); // 写真ID → 縮小画像の表示用URL

const $ = (sel, root = document) => root.querySelector(sel);
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const byOrder = (a, b) => a.order - b.order;
// 「1日」の区切り。設定で 0時 か 4時 を選べる（4時なら深夜0〜4時はまだ前の日）
const dayHour = () => prefs.dayStartHour();
const dayOf = (t = Date.now()) => ymd(new Date(t - dayHour() * 3600000)); // その時刻が何日扱いか
const today = () => dayOf();
// 今日（区切り後）が始まった時刻
const dayStartMs = () => { const d = parseYmd(today()); d.setHours(dayHour(), 0, 0, 0); return d.getTime(); };
const fmtMD = (s) => { const [, m, d] = s.split('-').map(Number); return `${m}/${d}`; };
const fmtFull = (s) => `${s.replaceAll('-', '/')}（${WEEK[parseYmd(s).getDay()]}）`;
const nextOrder = (arr) => (arr.length ? Math.max(...arr.map((x) => x.order)) + 1 : 0);
const listCards = () => state.cards.filter((c) => c.type === 'list').sort(byOrder);
const siblings = (it) => state.items.filter((i) => i.listId === it.listId && (i.parentId || null) === (it.parentId || null));
const childrenOf = (listId, parentId) =>
  state.items.filter((i) => i.listId === listId && (i.parentId || null) === parentId).sort(byOrder);
const ruleOf = (it) => (it?.ruleId ? state.rules.find((r) => r.id === it.ruleId) : null);

// テーマカラー（[キー, 名前, ボタン等の色, 明るいときの背景]）。見た目はstyle.cssで定義
const THEMES = [
  ['', 'ブルー', '#2f6fed', '#f2f3f7'],
  ['green', 'グリーン', '#1f9d55', '#edf5f0'],
  ['pink', 'ピンク', '#e0508f', '#fbeff4'],
  ['orange', 'オレンジ', '#e8822b', '#fbf2e9'],
  ['purple', 'パープル', '#8a5cf6', '#f2effb'],
  ['teal', 'ティール', '#0e9aa7', '#eaf5f6'],
  ['mono', 'モノクロ', '#48484a', '#f0f0f0'],
];
const theme = {
  get() { try { return localStorage.getItem('theme') || ''; } catch { return ''; } },
  set(k) {
    try { if (k) localStorage.setItem('theme', k); else localStorage.removeItem('theme'); } catch { /* 保存できなくても今回は反映 */ }
    theme.apply(k);
  },
  apply(k) {
    if (k) document.documentElement.dataset.theme = k; else delete document.documentElement.dataset.theme;
    const t = THEMES.find((x) => x[0] === k) || THEMES[0];
    document.querySelector('meta[name=theme-color][media*=light]')?.setAttribute('content', t[3]);
  },
};
theme.apply(theme.get());

// この端末での小さな設定（バックアップにも含める）
const prefs = {
  autoTidy() { try { return localStorage.getItem('autoTidy') !== '0'; } catch { return true; } },
  dayStartHour() { try { return localStorage.getItem('dayStartHour') === '4' ? 4 : 0; } catch { return 0; } },
  setDayStartHour(h) { try { localStorage.setItem('dayStartHour', String(h === 4 ? 4 : 0)); } catch { /* 保存できなくても動作に影響なし */ } },
  setAutoTidy(on) { try { localStorage.setItem('autoTidy', on ? '1' : '0'); } catch { /* 保存できなくても動作に影響なし */ } },
};

const lastList = {
  get() { try { return localStorage.getItem('lastList'); } catch { return null; } },
  set(id) { try { localStorage.setItem('lastList', id); } catch { /* 保存できなくても動作に影響なし */ } },
};

// iPhoneでキーボードが出ると「見えている範囲」が狭くなる。キーボードで隠れる高さ（--kb）を測り、
// 下から出る画面の中身をキーボードのすぐ上に置く（2回目以降に開いたときも毎回合わせる）。
// --vv-top は iPhone が画面全体を上にずらした量（後ろの一覧を逆にずらして止まって見せる）
const vv = window.visualViewport;
function fitViewport() {
  if (!vv) return;
  document.documentElement.style.setProperty('--vv-h', `${vv.height}px`);
  document.documentElement.style.setProperty('--vv-top', `${vv.offsetTop}px`);
  const kb = Math.max(0, document.documentElement.clientHeight - vv.height - vv.offsetTop);
  document.documentElement.style.setProperty('--kb', `${Math.round(kb)}px`);
  document.body.classList.toggle('kb-open', kb > 60);
}
// iPhoneのSafariは、これがないと「押している間」の見た目（:active）を出さない
document.addEventListener('touchstart', () => {}, { passive: true });

vv?.addEventListener('resize', fitViewport);
vv?.addEventListener('scroll', fitViewport);
fitViewport();

// 日本語入力の「変換の確定」で押したEnterか（このときはタスクを登録しない）
let compositionEndAt = 0;
document.addEventListener('compositionend', () => { compositionEndAt = Date.now(); }, true);
const isImeEnter = (e) => e.isComposing || e.keyCode === 229 || Date.now() - compositionEndAt < 80;

const board = $('#board');
const photoInput = $('#photo-input');
const restoreInput = $('#restore-input');

// 思わぬ失敗は画面に出す（押しても黙って何も起きない、を防ぐ）
const showError = (err) => toast(`うまくいきませんでした（${err?.message || err?.name || err}）。もう一度試してください`);
window.addEventListener('unhandledrejection', (e) => showError(e.reason));
window.addEventListener('error', (e) => showError(e.error || e.message));

// ---------- 起動 ----------
async function init() {
  [state.cards, state.items, state.rules, state.history] =
    await Promise.all(['cards', 'items', 'rules', 'history'].map((s) => db.getAll(s)));
  await migrate();
  await backfillHistory();
  if (!(await db.get('meta', 'seeded'))) await seed();
  await dailyUpkeep();
  render();
  await checkBackupNotice();
  scheduleMidnight();
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible') { await db.check(); await dailyUpkeep(); render(); await checkBackupNotice(); }
  });
  navigator.storage?.persist?.().catch(() => {});
  setupUpdates();
}

// ---------- アプリの更新 ----------
// 新しい版を公開したら、アプリを開いた（前に出した）ときに確かめて、新しい版に切り替える
async function setupUpdates() {
  if (!('serviceWorker' in navigator) || ['localhost', '127.0.0.1'].includes(location.hostname)) return;
  const hadController = !!navigator.serviceWorker.controller;
  let reg;
  try { reg = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }); } catch { return; }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') reg.update().catch(() => {});
  });
  // 新しい版に切り替わったら読み込み直す（編集中の画面が開いていたら、次に前に出したとき）
  let reloaded = false;
  const reloadSoon = () => {
    if (reloaded) return;
    if (!document.querySelector('.overlay')) { reloaded = true; location.reload(); return; }
    document.addEventListener('visibilitychange', function once() {
      if (document.visibilityState === 'visible' && !document.querySelector('.overlay')) {
        document.removeEventListener('visibilitychange', once);
        reloaded = true; location.reload();
      }
    });
  };
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) reloadSoon(); });
}

// 旧版のデータを新しい形にそろえる
async function migrate() {
  for (const it of state.items) {
    const k = markKey(it.mark);
    if (it.mark && k !== it.mark) { it.mark = k; await db.put('items', it); }
  }
  for (const r of state.rules) {
    if (r.sched && r.subs && (r.mark == null || MARKS[r.mark])) continue;
    if (!r.sched) {
      const start = ymd(new Date(r.createdAt || Date.now()));
      r.sched = normalizeSched({ ...r, start });
      for (const k of ['kind', 'date', 'weekday', 'day', 'month']) delete r[k];
    }
    r.mark = markKey(r.mark);
    r.subs = r.subs || [];
    await db.put('rules', r);
  }
}

async function seed() {
  const defs = [['やること', COLORS[0]], ['買い物', COLORS[1]], ['仕事', COLORS[2]], ['ルーティン', COLORS[3]]];
  for (const [i, [name, color]] of defs.entries()) {
    const c = { id: uid(), type: 'list', name, color, order: i };
    state.cards.push(c);
    await db.put('cards', c);
  }
  await db.put('meta', { id: 'seeded', at: Date.now() });
}

// ---------- 完了の履歴 ----------
async function addHistory(it) {
  const list = state.cards.find((c) => c.id === it.listId);
  const h = {
    id: uid(), itemId: it.id, text: it.text, listId: it.listId, listName: list?.name || '',
    color: list?.color || '', mark: markKey(it.mark), sub: !!it.parentId, doneAt: it.doneAt || Date.now(),
  };
  state.history.push(h);
  await db.put('history', h);
}
async function removeHistory(it) {
  for (const h of state.history.filter((x) => x.itemId === it.id)) await db.del('history', h.id);
  state.history = state.history.filter((x) => x.itemId !== it.id);
}
// 履歴の機能より前に完了していた項目も、履歴に載せる（何度呼んでも重複しない）
async function backfillHistory() {
  const known = new Set(state.history.map((h) => h.itemId));
  for (const it of state.items) {
    if (it.done && !known.has(it.id)) await addHistory({ ...it, doneAt: it.doneAt || it.createdAt });
  }
}

// 日付が来た繰り返しの項目を追加する（サブタスクも一緒に）
async function runRules() {
  const t = today();
  const lists = new Set(listCards().map((c) => c.id));
  for (const { rule, due } of rulesToFire(state.rules, state.items, t)) {
    if (!lists.has(rule.listId)) continue;
    const it = await createItem({ listId: rule.listId, text: rule.text, mark: rule.mark, extra: { ruleId: rule.id, dueDate: due } });
    for (const s of rule.subs || []) await createItem({ listId: rule.listId, parentId: it.id, text: s, extra: { ruleId: rule.id } });
    if (rule.sched?.freq === 'once') await deleteRule(rule);
  }
  for (const r of state.rules) {
    if (!r.lastChecked || r.lastChecked < t) { r.lastChecked = t; await db.put('rules', r); }
  }
}

// 完了したタスクは、チェックして3秒後にボードから消す（履歴には残る。設定でオフにできる）
const DONE_DELAY = 3000;
const doneTimers = new Map(); // 消すのを待っているタスク
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 開いたときなどに、消し損ねた完了タスクを片付ける（3秒待ちのものは除く）
async function tidyDone() {
  if (!prefs.autoTidy()) return 0;
  const old = state.items.filter((i) => i.done && !doneTimers.has(i.id) && !doneTimers.has(i.parentId));
  if (old.length) await deleteItems(old);
  return old.length;
}

async function toggleDone(item) {
  item.done = !item.done;
  item.doneAt = item.done ? Date.now() : null;
  await db.put('items', item);
  if (item.done) await addHistory(item);
  else await removeHistory(item);
  clearTimeout(doneTimers.get(item.id));
  doneTimers.delete(item.id);
  render();
  if (!item.done) return;
  let restore = null;
  if (prefs.autoTidy()) {
    doneTimers.set(item.id, setTimeout(async () => {
      if (!item.done || !state.items.includes(item)) { doneTimers.delete(item.id); return; }
      // すっと消える見た目のあとで、ボードから消す
      const ids = [item.id, ...state.items.filter((i) => i.parentId === item.id).map((i) => i.id)];
      ids.forEach((id) => board.querySelector(`[data-item="${id}"]`)?.classList.add('leaving'));
      await sleep(250);
      doneTimers.delete(item.id);
      if (!item.done || !state.items.includes(item)) { render(); return; }
      restore = deletionBackup([item]);
      await deleteItems([item]);
      render();
    }, DONE_DELAY));
  }
  toast('完了しました', async () => {
    clearTimeout(doneTimers.get(item.id));
    doneTimers.delete(item.id);
    if (restore) await restore();
    item.done = false;
    item.doneAt = null;
    await db.put('items', item);
    await removeHistory(item);
  });
}

// 日付が変わったとき・アプリを開いたときの処理
async function dailyUpkeep() {
  await tidyDone();
  await runRules();
}

// 次に日付が切り替わる時刻（0時か4時）に、繰り返しの追加と片付けをする
let dayTimer = null;
function scheduleMidnight() {
  clearTimeout(dayTimer);
  const next = dayStartMs() + 86400000 + 5000;
  dayTimer = setTimeout(async () => { await dailyUpkeep(); render(); scheduleMidnight(); }, Math.max(1000, next - Date.now()));
}

// ---------- 描画 ----------
function estimate(c) {
  if (c.type === 'photo') return 220;
  if (c.type === 'note') return 60 + Math.min(12, (c.body || '').split('\n').length) * 19;
  const top = topItems(c.id);
  const n = top.length + top.reduce((s, it) => s + childrenOf(c.id, it.id).length, 0);
  return 48 + Math.max(1, n) * 24;
}

// 絞り込み中に表示するタスク（親タスクの印で判定。サブタスクは親と一緒に出す）
const topItems = (listId) => {
  const top = childrenOf(listId, null);
  return state.filter ? top.filter((it) => markKey(it.mark) === state.filter) : top;
};

function renderFilterBar() {
  const bar = $('#filter-bar');
  const f = state.filter && MARKS[state.filter];
  $('#btn-filter').classList.toggle('on', !!f);
  bar.hidden = !f;
  bar.innerHTML = f
    ? `<button class="filter-chip" data-act="clear-filter" aria-label="絞り込みを解除">${markIcon(state.filter, 13)}${f.label}<span class="x">✕</span></button>`
    : '';
}

function render() {
  renderFilterBar();
  if (state.arranging) { renderArrange(); return; }
  let cards = [...state.cards].sort(byOrder);
  if (state.filter) {
    // 絞り込み中はリストだけを、該当するタスクがあるものに限って表示
    cards = cards.filter((c) => c.type === 'list' && topItems(c.id).length);
    if (!cards.length) {
      board.innerHTML = `<p class="empty-board">${MARKS[state.filter].label} の印が付いたタスクはありません</p>`;
      return;
    }
  }
  if (!cards.length) {
    board.innerHTML = '<p class="empty-board">左上のボタンからリスト・メモ・写真を追加できます</p>';
    return;
  }
  // 高さの低い列に順番に置いていく（左右に偏らないように）
  const cols = [[], []];
  const h = [0, 0];
  for (const c of cards) {
    const i = h[0] <= h[1] ? 0 : 1;
    cols[i].push(c);
    h[i] += estimate(c) + 10;
  }
  board.innerHTML = cols.map((col) => `<div class="col">${col.map(cardHTML).join('')}</div>`).join('');
  board.querySelectorAll('img[data-photo]').forEach(loadThumb);
  updateFade();
}

// ---------- カードの並べ替え（右上のボタンで「並べ替え中」にして、指で動かす） ----------
function renderArrange() {
  const cards = [...state.cards].sort(byOrder);
  const kind = (c) => {
    if (c.type === 'list') return `リスト・${childrenOf(c.id, null).length}件`;
    return c.type === 'note' ? 'メモ' : '写真';
  };
  const name = (c) => (c.type === 'list' ? c.name : c.type === 'note' ? (c.title || (c.body || '').split('\n')[0] || 'メモ') : (c.caption || '写真'));
  board.innerHTML = `<div class="arrange">
    <div class="arrange-head"><span>指で動かして並べ替えます</span><button type="button" class="btn primary" data-arr="done">完了</button></div>
    <ul class="arr-list">${cards.map((c) => `<li class="arr-row" data-card="${c.id}" style="--c:${esc(c.color || 'var(--sub)')}">
      ${c.type === 'photo' ? `<img class="arr-thumb" data-photo="${c.id}" alt="">` : '<span class="dot"></span>'}
      <span class="arr-name">${esc(name(c))}</span><small>${kind(c)}</small>
      <span class="grip" aria-hidden="true"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 8h14M5 12h14M5 16h14"/></svg></span>
    </li>`).join('')}</ul></div>`;
  board.querySelectorAll('img[data-photo]').forEach(loadThumb);
  updateFade();
}

function setArranging(on) {
  state.arranging = on;
  document.body.classList.toggle('arranging', on);
  const b = $('#btn-arrange');
  b.classList.toggle('on', on);
  b.setAttribute('aria-pressed', on);
  window.scrollTo(0, 0);
  render();
}

const arr = { active: false };
board.addEventListener('pointerdown', (e) => {
  if (!state.arranging || (e.pointerType === 'mouse' && e.button !== 0)) return;
  const row = e.target.closest('.arr-row');
  if (!row) return;
  e.preventDefault();
  const rows = [...board.querySelectorAll('.arr-row')];
  Object.assign(arr, {
    active: true, row, startY: e.clientY + window.scrollY, y: e.clientY,
    // 位置はページ全体の中での位置で持つ（自動スクロールしてもずれないように）
    blocks: rows.map((r) => { const b = r.getBoundingClientRect(); return { r, top: b.top + window.scrollY, bottom: b.bottom + window.scrollY }; }),
  });
  arr.blocks.forEach((b) => { b.mid = (b.top + b.bottom) / 2; });
  arr.line = document.createElement('li');
  arr.line.className = 'drop-line';
  arr.line.setAttribute('aria-hidden', 'true');
  $('.arr-list', board).appendChild(arr.line);
  row.classList.add('lifted');
  document.body.classList.add('dragging');
  navigator.vibrate?.(10);
  moveArrange(e.clientY);
  arr.scroller = requestAnimationFrame(autoScroll);
});

function moveArrange(clientY) {
  arr.y = clientY;
  const y = clientY + window.scrollY;
  arr.row.style.transform = `translateY(${y - arr.startY}px)`;
  const others = arr.blocks.filter((b) => b.r !== arr.row);
  arr.index = others.filter((b) => b.mid < y).length;
  const listTop = $('.arr-list', board).getBoundingClientRect().top + window.scrollY;
  const edge = arr.index < others.length ? others[arr.index].top - 4 : others[others.length - 1].bottom + 4;
  arr.line.style.top = `${edge - listTop}px`;
}

// 指が画面の上下の端に近いと、そちらへ少しずつスクロールする
function autoScroll() {
  if (!arr.active) return;
  const zone = 70;
  const h = window.visualViewport?.height || window.innerHeight;
  const v = arr.y < zone ? -(zone - arr.y) / 6 : arr.y > h - zone ? (arr.y - (h - zone)) / 6 : 0;
  if (v) { window.scrollBy(0, v); moveArrange(arr.y); }
  arr.scroller = requestAnimationFrame(autoScroll);
}

async function endArrange(drop) {
  if (!arr.active) return;
  cancelAnimationFrame(arr.scroller);
  arr.active = false;
  arr.line.remove();
  document.body.classList.remove('dragging');
  if (!drop || arr.blocks.length < 2) { render(); return; }
  const ids = arr.blocks.filter((b) => b.r !== arr.row).map((b) => b.r.dataset.card);
  ids.splice(arr.index, 0, arr.row.dataset.card);
  const changed = [];
  ids.forEach((id, k) => {
    const c = state.cards.find((x) => x.id === id);
    if (c && c.order !== k) { c.order = k; changed.push(c); }
  });
  render();
  for (const c of changed) await db.put('cards', c);
}

window.addEventListener('pointermove', (e) => { if (arr.active) moveArrange(e.clientY); });
window.addEventListener('pointerup', () => endArrange(true));
window.addEventListener('pointercancel', () => endArrange(false));
board.addEventListener('click', (e) => { if (e.target.closest('[data-arr=done]')) setArranging(false); });

// 下にまだ続きがあるときだけ、画面の下を薄くぼかす
const fade = $('#bottom-fade');
function updateFade() {
  const rest = document.documentElement.scrollHeight - window.scrollY - window.innerHeight;
  fade.classList.toggle('show', rest > 4);
}
window.addEventListener('scroll', updateFade, { passive: true });
window.addEventListener('resize', updateFade);

function cardHTML(c) {
  if (c.type === 'list') {
    const top = topItems(c.id);
    const rows = top.map((it) => itemHTML(it, false) + childrenOf(c.id, it.id).map((ch) => itemHTML(ch, true)).join('')).join('');
    return `<section class="card list" data-card="${c.id}" style="--c:${esc(c.color)}">
      <div class="card-head">
        <button class="card-title" data-act="card"><span class="dot"></span><span>${esc(c.name)}</span></button>
        <button class="icon-btn" data-act="add-item" aria-label="${esc(c.name)}にタスクを追加">＋</button>
      </div>
      <ul class="items">${rows || '<li class="empty">まだ項目がありません</li>'}</ul>
    </section>`;
  }
  if (c.type === 'note') {
    return `<section class="card note" data-card="${c.id}" style="--c:${esc(c.color || 'transparent')}">
      <button class="note-btn" data-act="card">${c.title ? `<strong>${esc(c.title)}</strong>` : ''}<p>${esc(c.body)}</p></button>
    </section>`;
  }
  return `<section class="card photo" data-card="${c.id}">
    <button class="photo-btn" data-act="card" aria-label="写真を開く"><img data-photo="${c.id}" alt="${esc(c.caption || '写真')}"></button>
    ${c.caption ? `<div class="caption">${esc(c.caption)}</div>` : ''}
  </section>`;
}

function itemHTML(it, sub) {
  const mk = markKey(it.mark);
  const meta = [
    mk ? `<span class="mark" title="${MARKS[mk].label}" role="img" aria-label="${MARKS[mk].label}">${markIcon(mk, 11)}</span>` : '',
    !sub && ruleOf(it) ? `<span class="rep" title="繰り返し">↻${it.dueDate ? fmtMD(it.dueDate) : ''}</span>` : '',
  ].join('');
  return `<li class="item${it.done ? ' done' : ''}${sub ? ' sub' : ''}" data-item="${it.id}">
    <button class="check" data-act="toggle" role="checkbox" aria-checked="${it.done}" aria-label="${esc(it.text)}を完了"></button>
    <button class="text" data-act="item">${esc(it.text)}</button>
    <span class="meta">${meta}</span>
  </li>`;
}

async function loadThumb(img) {
  const id = img.dataset.photo;
  if (!photoUrls.has(id)) {
    const rec = await db.get('photos', id);
    if (!rec) return;
    photoUrls.set(id, URL.createObjectURL(rec.thumb));
  }
  img.src = photoUrls.get(id);
}

// ---------- ボードの操作 ----------
board.addEventListener('click', async (e) => {
  if (drag.justDropped) { e.preventDefault(); e.stopPropagation(); return; } // ドラッグ直後のタップは無視
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  const card = state.cards.find((c) => c.id === btn.closest('[data-card]')?.dataset.card);
  const item = state.items.find((i) => i.id === btn.closest('[data-item]')?.dataset.item);
  switch (btn.dataset.act) {
    case 'toggle': await toggleDone(item); break;
    case 'item': taskSheet({ mode: 'item', item }); break;
    case 'add-item': taskSheet({ mode: 'new', listId: card.id }); break;
    case 'card':
      if (card.type === 'list') listSheet(card);
      else if (card.type === 'note') noteSheet(card);
      else photoSheet(card);
      break;
  }
});

// ---------- 長押しして動かすと、同じリストの中で並べ替え ----------
// タスクは同じ階層の中（タスク同士／同じ親のサブタスク同士）で動かす。サブタスクは親と一緒に動く。
const LONG_PRESS = 400; // ミリ秒
const drag = { timer: null, active: false, justDropped: false };

board.addEventListener('pointerdown', (e) => {
  if (state.filter || (e.pointerType === 'mouse' && e.button !== 0)) return; // 絞り込み中は並べ替えしない
  const li = e.target.closest('.item');
  if (!li || e.target.closest('.check')) return;
  const item = state.items.find((i) => i.id === li.dataset.item);
  if (!item) return;
  cancelDrag();
  Object.assign(drag, { item, li, x: e.clientX, y: e.clientY });
  drag.timer = setTimeout(startDrag, LONG_PRESS);
});

function startDrag() {
  drag.timer = null;
  const { item, li } = drag;
  const ul = li.closest('.items');
  const els = (it) => [ul.querySelector(`[data-item="${it.id}"]`),
    ...(it.parentId ? [] : childrenOf(it.listId, it.id).map((c) => ul.querySelector(`[data-item="${c.id}"]`)))].filter(Boolean);
  // 並び替えの単位（タスク＋そのサブタスク）と、その位置
  drag.blocks = siblings(item).sort(byOrder).map((it) => {
    const e = els(it);
    const top = e[0].getBoundingClientRect().top;
    const bottom = e[e.length - 1].getBoundingClientRect().bottom;
    return { it, els: e, top, bottom, mid: (top + bottom) / 2 };
  });
  if (drag.blocks.length < 2) return;
  drag.active = true;
  drag.ul = ul;
  drag.mine = drag.blocks.find((b) => b.it === item);
  drag.mine.els.forEach((el) => el.classList.add('lifted'));
  drag.line = document.createElement('li');
  drag.line.className = 'drop-line';
  drag.line.setAttribute('aria-hidden', 'true');
  ul.appendChild(drag.line);
  document.body.classList.add('dragging');
  navigator.vibrate?.(10);
  moveDrag(drag.y);
}

function moveDrag(y) {
  drag.y = y;
  const dy = y - (drag.startY ??= y);
  drag.mine.els.forEach((el) => { el.style.transform = `translateY(${dy}px)`; });
  const others = drag.blocks.filter((b) => b !== drag.mine);
  drag.index = others.filter((b) => b.mid < y).length;
  const ulTop = drag.ul.getBoundingClientRect().top;
  const edge = drag.index < others.length ? others[drag.index].top - 1 : others[others.length - 1].bottom + 1;
  drag.line.style.top = `${edge - ulTop}px`;
}

async function endDrag() {
  const others = drag.blocks.filter((b) => b !== drag.mine).map((b) => b.it);
  others.splice(drag.index, 0, drag.item);
  cancelDrag();
  drag.justDropped = true;
  setTimeout(() => { drag.justDropped = false; }, 350);
  const changed = others.filter((it, k) => it.order !== k);
  others.forEach((it, k) => { it.order = k; });
  for (const it of changed) await db.put('items', it);
  render();
}

function cancelDrag() {
  clearTimeout(drag.timer);
  drag.timer = null;
  if (drag.active) {
    drag.mine?.els.forEach((el) => { el.classList.remove('lifted'); el.style.transform = ''; });
    drag.line?.remove();
    document.body.classList.remove('dragging');
  }
  Object.assign(drag, { active: false, startY: undefined, blocks: null, mine: null, line: null });
}

window.addEventListener('pointermove', (e) => {
  if (drag.active) { moveDrag(e.clientY); return; }
  // 長押しの前に指が動いたら、スクロールとみなしてやめる
  if (drag.timer && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 8) cancelDrag();
});
window.addEventListener('pointerup', () => { if (drag.active) endDrag(); else cancelDrag(); });
window.addEventListener('pointercancel', cancelDrag);
// ドラッグ中は画面がスクロールしないようにする（iPhone）
document.addEventListener('touchmove', (e) => { if (drag.active || arr.active) e.preventDefault(); }, { passive: false });
// 長押しで出るメニューを出さない
board.addEventListener('contextmenu', (e) => { if (drag.timer || drag.active) e.preventDefault(); });

$('#btn-task').addEventListener('click', () => {
  if (!listCards().length) { toast('先に左上のボタンからリストを作成してください'); return; }
  taskSheet({ mode: 'new' });
});
$('#btn-new').addEventListener('click', () => listSheet(null));
$('#btn-settings').addEventListener('click', settingsSheet);
$('#btn-arrange').addEventListener('click', () => setArranging(!state.arranging));
$('#btn-filter').addEventListener('click', filterSheet);
$('#btn-history').addEventListener('click', historySheet);
$('#filter-bar').addEventListener('click', (e) => {
  if (e.target.closest('[data-act=clear-filter]')) { state.filter = null; render(); }
});

// ---------- 確認ダイアログ・お知らせ ----------
function ask(message, buttons) {
  return new Promise((resolve) => {
    const ov = document.createElement('div');
    ov.className = 'alert-ov';
    ov.innerHTML = `<div class="alert" role="alertdialog" aria-modal="true" aria-label="${esc(message)}">
      <p>${esc(message).replace(/\n/g, '<br>')}</p>
      <div class="alert-btns">${buttons.map((b) => `<button class="btn ${b.style || ''}" data-k="${b.key}">${esc(b.label)}</button>`).join('')}</div>
    </div>`;
    document.body.appendChild(ov);
    bindTap(ov);
    ov.addEventListener('click', (e) => {
      const k = e.target.closest('[data-k]')?.dataset.k;
      if (k || e.target === ov) { ov.remove(); resolve(k || null); }
    });
    $('.alert-btns button', ov).focus();
  });
}
const confirmDanger = async (message, okLabel = '削除') =>
  (await ask(message, [{ key: 'ok', label: okLabel, style: 'danger' }, { key: 'cancel', label: 'キャンセル' }])) === 'ok';

// undo を渡すと「元に戻す」ボタン付きで、少し長めに出す
function toast(message, undo = null) {
  document.querySelector('.toast')?.remove();
  const t = document.createElement('div');
  t.className = 'toast' + (undo ? ' has-undo' : '');
  t.setAttribute('role', 'status');
  t.innerHTML = `<span>${esc(message)}</span>${undo ? '<button type="button" class="undo">元に戻す</button>' : ''}`;
  if (undo) {
    $('.undo', t).addEventListener('click', async () => {
      t.remove();
      await undo();
      render();
    }, { once: true });
  }
  document.body.appendChild(t);
  setTimeout(() => t.remove(), undo ? 5000 : 2800);
}

// 削除したものを元に戻すための控え（タスク＋サブタスク、繰り返し、繰り返しとのつながり）
function deletionBackup(list, rule = null) {
  const ids = new Set(list.map((i) => i.id));
  for (const i of state.items) if (i.parentId && ids.has(i.parentId)) ids.add(i.id);
  const items = state.items.filter((i) => ids.has(i.id));
  const linked = rule ? state.items.filter((i) => i.ruleId === rule.id && !ids.has(i.id)).map((i) => i.id) : [];
  return async () => {
    for (const it of items) {
      if (!state.items.includes(it)) state.items.push(it);
      await db.put('items', it);
    }
    if (rule) {
      await saveRule(rule);
      for (const it of state.items.filter((i) => linked.includes(i.id))) { it.ruleId = rule.id; await db.put('items', it); }
    }
  };
}

// ---------- シート（下から出る画面） ----------
// 入力欄の中身を並べた文字列（開いたときと比べて、編集したかどうかを判定する）
const snapshot = (root) => [...root.querySelectorAll('[name]')]
  .filter((el) => el.type !== 'file' && String(el.value).trim() !== '')
  .map((el) => `${el.name}=${el.value}`).join('\n');

// iPhoneでは、スクロールする画面の下のほうのボタンが「押した見た目になるのに反応しない」ことがある
// （設定のバックアップ・繰り返しの一覧で発生）。指を離したとき、指が触れていたボタンを直接押したことにし、
// そのあとに届く本来の「押した」合図は無視する（二重に動かないように）。
let swallowClicksUntil = 0;
document.addEventListener('click', (e) => {
  if (e.isTrusted && Date.now() < swallowClicksUntil) { e.preventDefault(); e.stopPropagation(); }
}, true);
function bindTap(root) {
  let down = null;
  root.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') { down = null; return; }
    const b = e.target.closest('button');
    down = b && !b.disabled ? { b, x: e.clientX, y: e.clientY, t: Date.now() } : null;
  });
  root.addEventListener('pointercancel', () => { down = null; }); // スクロールになったときなど
  root.addEventListener('pointerup', (e) => {
    const d = down;
    down = null;
    if (!d || e.pointerType !== 'touch') return;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 12 || Date.now() - d.t > 1000) return;
    if (!d.b.isConnected || d.b.disabled) return;
    swallowClicksUntil = Date.now() + 500;
    d.b.click();
  });
}

// page: true なら、下から出る画面ではなく、横から出る全画面（設定など）
function openSheet(title, html, setup, { page = false } = {}) {
  const ov = document.createElement('div');
  ov.className = page ? 'overlay page-ov' : 'overlay';
  ov.innerHTML = page
    ? `<div class="sheet page" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="sheet-head"><button class="back-btn" data-close aria-label="戻る">‹ 戻る</button><h2>${esc(title)}</h2><span></span></div>
      <div class="sheet-body">${html}</div></div>`
    : `<div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="sheet-head"><h2>${esc(title)}</h2><button class="icon-btn" data-close aria-label="閉じる">✕</button></div>
    <div class="sheet-body">${html}</div></div>`;
  document.body.appendChild(ov);
  document.body.classList.add('locked');
  bindTap(ov);
  const body = $('.sheet-body', ov);
  let initial = '';
  const ctx = {
    close() {
      ov.remove();
      if (!document.querySelector('.overlay')) document.body.classList.remove('locked');
    },
    isDirty: () => snapshot(body) !== initial,
    // 空白や ✕ で閉じるとき：編集していたら確認する
    async requestClose() {
      if (ctx.isDirty()) {
        const k = await ask('編集を破棄しますか？', [
          { key: 'discard', label: '破棄', style: 'danger' },
          { key: 'keep', label: '編集を続ける' },
        ]);
        if (k !== 'discard') return false;
      }
      ctx.close();
      return true;
    },
    resetDirty() { initial = snapshot(body); },
  };
  ov.addEventListener('click', (e) => { if (e.target === ov) ctx.requestClose(); });
  $('[data-close]', ov).addEventListener('click', () => ctx.requestClose());
  setup?.(body, ctx);
  initial = snapshot(body);
  return ctx;
}

// 選択肢の一覧を出して1つ選ぶ（タスク画面のリスト・印で使う）
function pickSheet(title, options, current, onPick) {
  openSheet(title, `<div class="radio-list" data-role="pick">${options
    .map(([k, l]) => `<button type="button" data-k="${esc(k)}" class="${k === current ? 'on' : ''}">${l}</button>`).join('')}</div>`,
  (body, ctx) => {
    $('[data-role=pick]', body).addEventListener('click', (e) => {
      const b = e.target.closest('[data-k]');
      if (!b) return;
      ctx.close();
      onPick(b.dataset.k);
    });
  });
}
const markOptions = () => [['', iconLine(markIcon(null, 15), 'なし')], ...Object.entries(MARKS).map(([k, v]) => [k, iconLine(markIcon(k, 15), v.label)])];

function colorPicker(current) {
  return `<div class="field"><span>色</span><div class="swatches" data-role="color">
    ${COLORS.map((c) => `<button type="button" class="swatch${c === current ? ' on' : ''}" style="--c:${c}" data-color="${c}" aria-label="色 ${c}"></button>`).join('')}
    <label class="custom-color"><input type="color" value="${esc(current || COLORS[0])}" aria-label="自由に色を選ぶ">自由</label>
    <input type="hidden" name="color" value="${esc(current || '')}">
  </div></div>`;
}
function bindColorPicker(root) {
  const box = $('[data-role=color]', root);
  const custom = $('input[type=color]', box);
  const hidden = $('input[name=color]', box);
  const mark = (el) => box.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('on', s === el));
  box.addEventListener('click', (e) => {
    const b = e.target.closest('[data-color]');
    if (b) { hidden.value = b.dataset.color; mark(b); }
  });
  custom.addEventListener('input', () => { hidden.value = custom.value; mark(null); });
}

function moveButtons(prev = '← 前へ', next = '後へ →') {
  return `<div class="row"><button type="button" class="btn" data-a="prev">${prev}</button><button type="button" class="btn" data-a="next">${next}</button></div>`;
}

// 並び順の入れ替え（隣と交換）
async function swapOrder(arr, obj, dir, store) {
  const sorted = [...arr].sort(byOrder);
  const i = sorted.indexOf(obj);
  const j = i + dir;
  if (j < 0 || j >= sorted.length) return;
  sorted.forEach((x, k) => { x.order = k; });
  [sorted[i].order, sorted[j].order] = [sorted[j].order, sorted[i].order];
  for (const x of sorted) await db.put(store, x);
  render();
}

// 新規作成の種類切り替え（リスト／メモ／写真）
function newTabs(active) {
  return `<div class="seg tabs" data-role="tabs">${[['list', 'リスト'], ['note', 'メモ'], ['photo', '写真']]
    .map(([k, l]) => `<button type="button" data-tab="${k}" class="${k === active ? 'on' : ''}">${l}</button>`).join('')}</div>`;
}
function bindTabs(body, ctx, active) {
  $('[data-role=tabs]', body).addEventListener('click', async (e) => {
    const tab = e.target.closest('[data-tab]')?.dataset.tab;
    if (!tab || tab === active) return;
    if (ctx.isDirty() && !(await ctx.requestClose())) return;
    ctx.close();
    if (tab === 'photo') { photoInput.value = ''; photoInput.click(); }
    if (tab === 'list') listSheet(null);
    if (tab === 'note') noteSheet(null);
  });
}

// ---------- リスト ----------
function listSheet(card) {
  const isNew = !card;
  const color = card?.color || COLORS[listCards().length % COLORS.length];
  openSheet(isNew ? '新規作成' : 'リストの編集', `<form class="stack">
      ${isNew ? newTabs('list') : ''}
      <input type="text" name="name" placeholder="リスト名（例：やること）" value="${esc(card?.name)}">
      ${colorPicker(color)}
      ${isNew ? '' : `${moveButtons()}
        <button type="button" class="btn" data-a="clear">完了した項目を消す</button>`}
      <button class="btn primary">${isNew ? 'リストを作成' : '保存'}</button>
      ${isNew ? '' : '<button type="button" class="btn danger" data-a="del">このリストを削除</button>'}
    </form>`, (body, ctx) => {
    const f = $('form', body);
    bindColorPicker(body);
    if (isNew) { bindTabs(body, ctx, 'list'); f.name.focus(); }
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = f.name.value.trim();
      if (!name) { f.name.focus(); return; }
      const c = card || { id: uid(), type: 'list', order: nextOrder(state.cards) };
      c.name = name;
      c.color = f.color.value || color;
      if (isNew) state.cards.push(c);
      await db.put('cards', c);
      ctx.close();
      render();
    });
    f.addEventListener('click', async (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'prev' || a === 'next') await swapOrder(state.cards, card, a === 'prev' ? -1 : 1, 'cards');
      if (a === 'clear') {
        const done = state.items.filter((i) => i.listId === card.id && i.done);
        if (!done.length) { toast('完了した項目はありません'); return; }
        if (!(await confirmDanger(`完了した ${done.length} 件を消しますか？\n（サブタスクも一緒に消えます）`, '消す'))) return;
        const restore = deletionBackup(done);
        await deleteItems(done);
        render();
        toast(`${done.length} 件を消しました`, restore);
      }
      if (a === 'del') {
        const n = state.items.filter((i) => i.listId === card.id).length;
        const rn = state.rules.filter((r) => r.listId === card.id).length;
        if (!(await confirmDanger(`「${card.name}」を削除しますか？\n中の項目 ${n} 件${rn ? `と繰り返し ${rn} 件` : ''}も消えます。元に戻せません。`))) return;
        await deleteItems(state.items.filter((i) => i.listId === card.id));
        for (const r of state.rules.filter((r) => r.listId === card.id)) await db.del('rules', r.id);
        state.rules = state.rules.filter((r) => r.listId !== card.id);
        state.cards = state.cards.filter((c) => c !== card);
        await db.del('cards', card.id);
        ctx.close();
        render();
      }
    });
  });
}

// ---------- 項目 ----------
async function createItem({ listId, parentId = null, text, mark = null, extra = {} }) {
  const it = {
    id: uid(), listId, parentId, text, mark: markKey(mark), done: false,
    createdAt: Date.now(), order: nextOrder(childrenOf(listId, parentId)), ...extra,
  };
  state.items.push(it);
  await db.put('items', it);
  return it;
}

// 指定項目と、そのサブタスクを削除
async function deleteItems(list) {
  const ids = new Set(list.map((i) => i.id));
  for (const i of state.items) if (i.parentId && ids.has(i.parentId)) ids.add(i.id);
  for (const id of ids) await db.del('items', id);
  state.items = state.items.filter((i) => !ids.has(i.id));
}

async function saveRule(rule) {
  if (!state.rules.includes(rule)) state.rules.push(rule);
  await db.put('rules', rule);
}
async function deleteRule(rule) {
  state.rules = state.rules.filter((r) => r !== rule);
  await db.del('rules', rule.id);
  for (const it of state.items.filter((i) => i.ruleId === rule.id)) { it.ruleId = null; await db.put('items', it); }
}

const subRowHTML = (s = {}) => `<div class="subrow" data-sub-id="${esc(s.id || '')}">
    <span class="subdot${s.done ? ' done' : ''}"></span>
    <input type="text" name="sub" value="${esc(s.text || '')}" placeholder="サブタスク" enterkeyhint="next" autocomplete="off">
    <button type="button" class="icon-btn" data-a="rm-sub" aria-label="このサブタスクを消す">✕</button>
  </div>`;

// タスクの作成・編集画面
// mode: 'new'（新規）| 'item'（既存の項目）| 'rule'（設定から繰り返しを編集）
function taskSheet({ mode, item = null, rule = null, listId = null, openRepeat = false, onChange = null }) {
  const isChild = mode === 'item' && !!item.parentId;
  const curRule = mode === 'rule' ? rule : ruleOf(item);
  const lists = listCards();
  const init = {
    text: mode === 'rule' ? rule.text : item?.text || '',
    listId: mode === 'rule' ? rule.listId : item?.listId
      || (lists.some((l) => l.id === listId) ? listId : null)
      || (lists.some((l) => l.id === lastList.get()) ? lastList.get() : lists[0]?.id),
    mark: mode === 'rule' ? rule.mark : item?.mark,
    subs: mode === 'rule' ? (rule.subs || []).map((text) => ({ text }))
      : mode === 'item' && !isChild ? childrenOf(item.listId, item.id) : [],
    sched: curRule?.sched || null,
  };
  // 日付を決めて、その日にリストへ追加する（新しいタスクと、設定からの予定の編集のとき）
  const canDate = mode === 'new' || (mode === 'rule' && rule.sched?.freq === 'once');
  const titles = { new: '新しいタスク', item: isChild ? 'サブタスクの編集' : 'タスクの編集', rule: canDate ? '予定の編集' : '繰り返しの編集' };

  openSheet(titles[mode], `<form class="stack task-form">
      <div class="title-row"><span class="title-check" aria-hidden="true"></span>
        <input type="text" name="text" class="task-title" placeholder="やることを入力" value="${esc(init.text)}" enterkeyhint="done" autocomplete="off"></div>
      ${isChild ? '' : `<div class="subs" data-role="subs">${init.subs.map(subRowHTML).join('')}</div>
        <button type="button" class="add-sub" data-a="add-sub">${SUB_ICON}サブタスクを追加</button>`}
      <div class="opt-bar">
        ${isChild ? '' : `<button type="button" class="opt" data-a="pick-list" aria-label="リストを選ぶ"><span class="dot" data-role="list-dot"></span><span class="lbl" data-role="list-label"></span></button>
        <button type="button" class="opt" data-a="repeat" aria-label="繰り返しを設定">${REPEAT_ICON}<span class="lbl" data-role="repeat-label"></span></button>`}
        ${canDate ? `<label class="opt opt-date" aria-label="リストに追加する日を選ぶ">${DATE_ICON}<span class="lbl" data-role="date-label"></span>
          <input type="date" data-role="date" min="${today()}"></label>` : ''}
        <button type="button" class="opt" data-a="pick-mark" aria-label="印を選ぶ"><span data-role="mark-sym"></span><span class="lbl" data-role="mark-label"></span></button>
      </div>
      <input type="hidden" name="mark" value="${markKey(init.mark) || ''}">
      ${isChild ? '' : `<input type="hidden" name="list" value="${esc(init.listId || '')}">
        <input type="hidden" name="sched" value="${esc(init.sched ? JSON.stringify(init.sched) : '')}">
        <p class="hint" data-role="repeat-hint"></p>`}
      <button class="btn primary">${mode === 'new' ? '追加' : '保存'}</button>
      ${mode === 'item' ? moveButtons('↑ 上へ', '↓ 下へ') : ''}
      ${mode === 'new' ? '' : `<button type="button" class="btn danger" data-a="del">${mode === 'rule' ? (canDate ? 'この予定を削除' : 'この繰り返しを削除') : '削除'}</button>`}
    </form>`, (body, ctx) => {
    const f = $('form', body);
    const subs = $('[data-role=subs]', body);
    const getSched = () => (f.sched?.value ? JSON.parse(f.sched.value) : null);

    // 横並びボタンの表示（今の設定を短く出す）
    const drawMark = () => {
      const k = f.mark.value;
      $('[data-role=mark-sym]', body).innerHTML = markIcon(k || null, 13);
      $('[data-role=mark-label]', body).textContent = k ? MARKS[k].label : '印';
      $('[data-a=pick-mark]', body).classList.toggle('on', !!k);
    };
    const drawList = () => {
      if (!f.list) return;
      const l = lists.find((x) => x.id === f.list.value);
      $('[data-role=list-dot]', body).style.setProperty('--c', l?.color || 'var(--sub)');
      $('[data-role=list-label]', body).textContent = l?.name || 'リスト';
    };
    drawMark();
    drawList();

    const drawRepeat = () => {
      if (!f.sched) return;
      const sc = getSched();
      const once = sc?.freq === 'once';
      const rep = sc && !once ? sc : null;
      $('[data-role=repeat-label]', body).textContent = rep ? describeSched(rep) : '繰り返し';
      $('[data-a=repeat]', body).classList.toggle('on', !!rep);
      const dateIn = $('[data-role=date]', body);
      if (dateIn) {
        dateIn.value = once ? sc.start : '';
        $('[data-role=date-label]', body).textContent = once ? fmtMD(sc.start) : '日付';
        dateIn.closest('.opt').classList.toggle('on', once);
      }
      let hint = '';
      if (once) {
        hint = sc.start <= today() ? '今日のリストにすぐ追加されます' : `${fmtFull(sc.start)} にリストへ追加されます（それまでは一覧に出ません）`;
      } else if (sc) {
        const from = mode === 'item' ? addDays(today(), 1) : today();
        const n = nextOccurrence(sc, from < sc.start ? sc.start : from);
        hint = n ? `${mode === 'item' ? '次回' : '最初に追加される日'}：${fmtFull(n)}` : 'この先、追加される日はありません';
      }
      $('[data-role=repeat-hint]', body).textContent = hint;
    };
    drawRepeat();
    $('[data-role=date]', body)?.addEventListener('change', (e) => {
      const v = e.target.value;
      if (v && v >= today()) f.sched.value = JSON.stringify({ freq: 'once', interval: 1, start: v });
      else if (getSched()?.freq === 'once') f.sched.value = ''; // 日付を消した
      drawRepeat();
    });

    const addSub = (after) => {
      const tmp = document.createElement('div');
      tmp.innerHTML = subRowHTML();
      const row = tmp.firstElementChild;
      if (after) after.after(row); else subs.appendChild(row);
      $('input', row).focus();
    };

    body.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || isImeEnter(e)) return; // 変換の確定は何もしない
      // サブタスク欄で改行（次へ）を押すと、下に新しいサブタスク欄を作る
      if (e.target.name === 'sub') {
        e.preventDefault();
        addSub(e.target.closest('.subrow'));
      }
      // 「やることを入力」で改行（確定）を押すと、そのまま登録（保存）する
      if (e.target.name === 'text') {
        e.preventDefault();
        if (f.requestSubmit) f.requestSubmit(); else $('.btn.primary', f).click();
      }
    });

    f.addEventListener('click', async (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'add-sub') addSub(null);
      if (a === 'rm-sub') e.target.closest('.subrow').remove();
      if (a === 'repeat') {
        const cur = getSched();
        const wasOnce = cur?.freq === 'once';
        repeatSheet(wasOnce ? null : cur, (sc) => {
          if (!sc && wasOnce) return; // 「繰り返さない」なら、決めてある日付はそのまま
          f.sched.value = sc ? JSON.stringify(sc) : '';
          drawRepeat();
        });
      }
      if (a === 'pick-list') {
        pickSheet('リスト', lists.map((l) => [l.id, `<span class="pick-list" style="--c:${esc(l.color)}"><span class="dot"></span>${esc(l.name)}</span>`]),
          f.list.value, (k) => { f.list.value = k; drawList(); });
      }
      if (a === 'pick-mark') {
        pickSheet('印', markOptions(), f.mark.value, (k) => { f.mark.value = k; drawMark(); });
      }
      if (a === 'prev' || a === 'next') await swapOrder(siblings(item), item, a === 'prev' ? -1 : 1, 'items');
      if (a === 'del') await onDelete();
    });

    async function onDelete() {
      if (mode === 'rule') {
        if (!(await confirmDanger(canDate ? 'この予定を削除しますか？\n（このタスクはリストに追加されません）' : 'この繰り返しを削除しますか？\n（すでに追加された項目は残ります）'))) return;
        await deleteRule(rule);
      } else if (curRule) {
        const k = await ask(`「${item.text}」を削除します。\n繰り返し（${describeSched(curRule.sched)}）はどうしますか？`, [
          { key: 'only', label: 'この回だけ削除（繰り返しは続ける）', style: 'danger' },
          { key: 'all', label: '繰り返しも削除', style: 'danger' },
          { key: 'cancel', label: 'キャンセル' },
        ]);
        if (k !== 'only' && k !== 'all') return;
        const restore = deletionBackup([item], k === 'all' ? curRule : null);
        if (k === 'all') await deleteRule(curRule);
        await deleteItems([item]);
        toast('削除しました', restore);
      } else {
        const kids = state.items.filter((i) => i.parentId === item.id).length;
        if (!(await confirmDanger(kids ? `サブタスク ${kids} 件も一緒に削除されます。` : `「${item.text}」を削除しますか？`))) return;
        const restore = deletionBackup([item]);
        await deleteItems([item]);
        toast('削除しました', restore);
      }
      ctx.close();
      render();
      onChange?.();
    }

    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const text = f.text.value.trim();
      if (!text) { f.text.focus(); toast('やることを入力してください'); return; }
      const mark = f.mark.value || null;
      const newListId = f.list?.value || item?.listId;
      const rows = [...body.querySelectorAll('.subrow')]
        .map((r) => ({ id: r.dataset.subId || null, text: $('input', r).value.trim() }))
        .filter((s) => s.text);
      const sched = isChild ? null : getSched();
      if (newListId) lastList.set(newListId);
      const template = { text, listId: newListId, mark, subs: rows.map((s) => s.text) };

      if (mode === 'new') {
        if (sched) {
          // 繰り返しは「その日になったら追加」。開始日が今日で該当すれば、すぐ追加される
          const r = { id: uid(), createdAt: Date.now(), ...template, sched, lastChecked: addDays(today(), -1) };
          await saveRule(r);
          await runRules();
          if (state.rules.includes(r) && !state.items.some((i) => i.ruleId === r.id)) {
            const n = nextOccurrence(sched, today());
            toast(n ? `${fmtMD(n)} にリストへ追加されます` : '繰り返しを保存しました');
          }
        } else {
          const it = await createItem({ listId: newListId, text, mark });
          for (const s of rows) await createItem({ listId: newListId, parentId: it.id, text: s.text });
        }
      } else if (mode === 'rule') {
        if (!sched) {
          const msg = rule.sched?.freq === 'once' ? '予定を取り消しますか？\n（このタスクはリストに追加されません）' : '繰り返しをやめますか？\n（この設定は削除され、すでに追加された項目は残ります）';
          if (!(await confirmDanger(msg, rule.sched?.freq === 'once' ? '取り消す' : 'やめる'))) return;
          await deleteRule(rule);
        } else {
          const changed = !sameSched(rule.sched, sched) || rule.sched.start !== sched.start;
          Object.assign(rule, template, { sched });
          if (changed) rule.lastChecked = addDays(today(), -1);
          await saveRule(rule);
          await runRules();
        }
      } else {
        await updateItem(item, { text, mark, listId: newListId, rows, isChild });
        if (!isChild) {
          if (curRule && !sched) {
            await deleteRule(curRule);
          } else if (curRule) {
            Object.assign(curRule, template, { sched });
            await saveRule(curRule);
          } else if (sched) {
            // 今あるこの項目を「今回分」として、次の該当日から追加していく
            const r = { id: uid(), createdAt: Date.now(), ...template, sched, lastChecked: today() };
            await saveRule(r);
            item.ruleId = r.id;
            item.dueDate = today();
            await db.put('items', item);
          }
        }
      }
      ctx.close();
      render();
      onChange?.();
    });

    if (mode === 'new') f.text.focus();
    if (openRepeat) setTimeout(() => $('[data-a=repeat]', body)?.click(), 0);
  });
}

async function updateItem(item, { text, mark, listId, rows, isChild }) {
  item.text = text;
  item.mark = mark;
  if (!isChild) {
    if (listId && listId !== item.listId) {
      item.listId = listId;
      item.order = nextOrder(childrenOf(listId, null));
      for (const ch of state.items.filter((i) => i.parentId === item.id)) { ch.listId = listId; await db.put('items', ch); }
    }
    // サブタスクを画面の内容に合わせる（変更・追加・削除）
    const existing = state.items.filter((i) => i.parentId === item.id);
    const keep = new Set();
    let order = 0;
    for (const r of rows) {
      const ch = r.id && existing.find((x) => x.id === r.id);
      if (ch) {
        ch.text = r.text;
        ch.order = order++;
        keep.add(ch.id);
        await db.put('items', ch);
      } else {
        const n = await createItem({ listId: item.listId, parentId: item.id, text: r.text });
        n.order = order++;
        keep.add(n.id);
        await db.put('items', n);
      }
    }
    await deleteItems(existing.filter((x) => !keep.has(x.id)));
  }
  await db.put('items', item);
}

// ---------- 繰り返しの設定画面（Googleカレンダー風） ----------
// 「2026年1月1日（木）」の形
const fmtJa = (s) => { const d = parseYmd(s); return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日（${WEEK[d.getDay()]}）`; };

// 繰り返しの設定：繰り返さない／毎日／毎週／毎月／カスタム を選び、曜日や日にちを選ぶ
function repeatSheet(current, onDone) {
  const c = current ? normalizeSched(current) : null;
  const start0 = c?.start || today();
  const d0 = parseYmd(start0);
  const simple = c && (Number(c.interval) || 1) === 1 && ['daily', 'weekly', 'monthly'].includes(c.freq);
  // 画面の状態（ここから保存する形を作る）
  const st = {
    choice: !c ? 'none' : c.freq === 'once' ? 'once' : simple ? c.freq : 'custom',
    start: start0,
    unit: c && c.freq !== 'once' ? c.freq : 'weekly', // カスタムの単位
    interval: Number(c?.interval) || 1,
    weekdays: c?.weekdays?.length ? c.weekdays.map(Number) : [d0.getDay()],
    monthMode: c?.monthMode || 'day',
    day: (c?.freq === 'monthly' && c.monthMode === 'day') || c?.freq === 'yearly' ? Number(c.day) : d0.getDate(),
    nth: c?.monthMode === 'nth' ? Number(c.nth) : Math.min(4, Math.ceil(d0.getDate() / 7)),
    weekday: c?.monthMode === 'nth' ? Number(c.weekday) : d0.getDay(),
    month: c?.freq === 'yearly' ? Number(c.month) : d0.getMonth() + 1,
  };
  const hadOnce = st.choice === 'once'; // 以前の版で作った「1回だけ」は、そのときだけ選択肢に出す

  const freqOf = () => (st.choice === 'custom' ? st.unit : st.choice);
  const sched = () => {
    if (st.choice === 'none') return null;
    if (st.choice === 'once') return { freq: 'once', interval: 1, start: st.start };
    const freq = freqOf();
    const s = { freq, interval: st.choice === 'custom' ? Math.max(1, Math.min(99, st.interval || 1)) : 1, start: st.start };
    if (freq === 'weekly') s.weekdays = [...st.weekdays].sort((a, b) => a - b);
    if (freq === 'monthly') {
      s.monthMode = st.monthMode;
      if (st.monthMode === 'day') s.day = st.day;
      if (st.monthMode === 'nth') { s.nth = st.nth; s.weekday = st.weekday; }
    }
    if (freq === 'yearly') { s.month = st.month; s.day = st.day; }
    return s;
  };

  // 部品
  const seg = (role, items, cur) => `<div class="seg seg-fill" data-role="${role}">${items
    .map(([v, l]) => `<button type="button" data-v="${v}" class="${String(v) === String(cur) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  const weekdaysHTML = () => `<div class="weekdays" data-role="wd">${WEEK
    .map((w, i) => `<button type="button" data-v="${i}" class="${st.weekdays.includes(i) ? 'on' : ''}">${w}</button>`).join('')}</div>`;
  const gridHTML = (role, n, cur, suffix) => `<div class="num-grid" data-role="${role}">${Array.from({ length: n }, (_, i) => i + 1)
    .map((v) => `<button type="button" data-v="${v}" class="${v === cur ? 'on' : ''}" aria-label="${v}${suffix}">${v}</button>`).join('')}</div>`;
  const monthlyHTML = () => `${seg('mm', [['day', '日にち'], ['nth', '第◯曜日'], ['last', '月末']], st.monthMode)}
    ${st.monthMode === 'day' ? gridHTML('day', 31, st.day, '日') : ''}
    ${st.monthMode === 'nth' ? `${seg('nth', [[1, '第1'], [2, '第2'], [3, '第3'], [4, '第4'], [-1, '最終']], st.nth)}
      <div class="weekdays" data-role="nwd">${WEEK.map((w, i) => `<button type="button" data-v="${i}" class="${i === st.weekday ? 'on' : ''}">${w}</button>`).join('')}</div>` : ''}
    ${st.monthMode === 'last' ? '<p class="hint">毎月の最終日に追加します</p>' : ''}`;
  const yearlyHTML = () => `<p class="section-title">月</p>${gridHTML('month', 12, st.month, '月')}<p class="section-title">日</p>${gridHTML('day', 31, st.day, '日')}`;
  const detailHTML = () => {
    const freq = freqOf();
    let h = '';
    if (st.choice === 'custom') {
      h += `<div class="inline"><input type="number" name="interval" min="1" max="99" value="${st.interval}" inputmode="numeric" aria-label="間隔">
        ${seg('unit', [['daily', '日'], ['weekly', '週'], ['monthly', 'か月'], ['yearly', '年']], st.unit)}<span>ごと</span></div>`;
    }
    if (freq === 'weekly' && st.choice !== 'once') h += `<p class="section-title">曜日（複数選べます）</p>${weekdaysHTML()}`;
    if (freq === 'monthly') h += `<p class="section-title">繰り返す日</p>${monthlyHTML()}`;
    if (freq === 'yearly' && st.choice === 'custom') h += yearlyHTML();
    return h;
  };

  openSheet('繰り返し', `<form class="stack">
      <div class="field"><span>開始日（この日から数えます）</span>
        <label class="date-btn"><span data-role="start-label"></span><span class="chev">›</span>
          <input type="date" name="start" value="${start0}" aria-label="開始日"></label></div>
      <div class="radio-list" data-role="choices"></div>
      <div class="stack repeat-detail" data-role="detail"></div>
      <input type="hidden" name="state" value="">
      <p class="hint" data-role="next"></p>
      <button class="btn primary">決定</button>
    </form>`, (body, ctx) => {
    const f = $('form', body);
    const choices = [['none', '繰り返さない'], ...(hadOnce ? [['once', '開始日に1回だけ']] : []),
      ['daily', '毎日'], ['weekly', '毎週'], ['monthly', '毎月'], ['custom', 'カスタム']];

    const drawNext = () => {
      f.state.value = JSON.stringify(sched()); // 編集したかどうかの判定用
      const sc = sched();
      let msg = '繰り返しません';
      if (sc) {
        if (sc.freq === 'weekly' && !sc.weekdays.length) msg = '曜日を1つ以上選んでください';
        else {
          const n = nextOccurrence(sc, st.start < today() ? today() : st.start);
          msg = n ? `次に追加される日：${fmtJa(n)}（${describeSched(sc)}）` : 'この先、追加される日はありません';
        }
      }
      $('[data-role=next]', body).textContent = msg;
    };
    const draw = () => {
      $('[data-role=start-label]', body).textContent = fmtJa(st.start);
      $('[data-role=choices]', body).innerHTML = choices
        .map(([k, l]) => `<button type="button" data-choice="${k}" class="${st.choice === k ? 'on' : ''}">${l}</button>`).join('');
      const detail = $('[data-role=detail]', body);
      detail.innerHTML = detailHTML();
      detail.hidden = !detail.innerHTML.trim();
      drawNext();
    };
    draw();

    body.addEventListener('click', (e) => {
      const ch = e.target.closest('[data-choice]')?.dataset.choice;
      if (ch) { st.choice = ch; draw(); return; }
      const b = e.target.closest('[data-role] > button[data-v]');
      if (!b) return;
      const role = b.parentElement.dataset.role;
      const v = b.dataset.v;
      if (role === 'unit') st.unit = v;
      if (role === 'mm') st.monthMode = v;
      if (role === 'day') st.day = Number(v);
      if (role === 'month') st.month = Number(v);
      if (role === 'nth') st.nth = Number(v);
      if (role === 'nwd') st.weekday = Number(v);
      if (role === 'wd') {
        const n = Number(v);
        st.weekdays = st.weekdays.includes(n) ? st.weekdays.filter((x) => x !== n) : [...st.weekdays, n];
      }
      draw();
    });
    f.addEventListener('input', (e) => {
      if (e.target.name === 'interval') { st.interval = Number(e.target.value) || 1; drawNext(); }
      if (e.target.name === 'start' && e.target.value) { st.start = e.target.value; draw(); }
    });
    f.addEventListener('change', (e) => {
      if (e.target.name === 'start' && e.target.value) { st.start = e.target.value; draw(); }
    });

    f.addEventListener('submit', (e) => {
      e.preventDefault();
      const sc = sched();
      if (sc?.freq === 'weekly' && !sc.weekdays.length) { toast('曜日を1つ以上選んでください'); return; }
      onDone(sc);
      ctx.close();
    });
  });
}

// ---------- メモ ----------
function noteSheet(card) {
  const isNew = !card;
  openSheet(isNew ? '新規作成' : 'メモの編集', `<form class="stack">
      ${isNew ? newTabs('note') : ''}
      <input type="text" name="title" placeholder="タイトル（なくてもOK）" value="${esc(card?.title)}">
      <textarea name="body" rows="8" placeholder="自由に書けます">${esc(card?.body)}</textarea>
      ${colorPicker(card?.color || '')}
      ${isNew ? '' : moveButtons()}
      <button class="btn primary">${isNew ? 'メモを作成' : '保存'}</button>
      ${isNew ? '' : '<button type="button" class="btn danger" data-a="del">このメモを削除</button>'}
    </form>`, (body, ctx) => {
    const f = $('form', body);
    bindColorPicker(body);
    if (isNew) { bindTabs(body, ctx, 'note'); f.body.focus(); }
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = f.title.value.trim();
      const text = f.body.value.trim();
      if (!title && !text) { f.body.focus(); return; }
      const c = card || { id: uid(), type: 'note', order: nextOrder(state.cards) };
      Object.assign(c, { title, body: text, color: f.color.value || '' });
      if (isNew) state.cards.push(c);
      await db.put('cards', c);
      ctx.close();
      render();
    });
    f.addEventListener('click', async (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'prev' || a === 'next') await swapOrder(state.cards, card, a === 'prev' ? -1 : 1, 'cards');
      if (a === 'del' && (await confirmDanger('このメモを削除しますか？元に戻せません。'))) {
        state.cards = state.cards.filter((c) => c !== card);
        await db.del('cards', card.id);
        ctx.close();
        render();
      }
    });
  });
}

// ---------- 写真 ----------
// 画像を縮小してJPEGにする（保存容量と表示の重さを抑えるため）
async function resizeImage(file, maxSide, quality) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('この画像は読み込めませんでした'));
      i.src = url;
    });
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.round(img.naturalWidth * scale);
    const h = Math.round(img.naturalHeight * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d').drawImage(img, 0, 0, w, h);
    return await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
  } finally {
    URL.revokeObjectURL(url);
  }
}

photoInput.addEventListener('change', async () => {
  const files = [...photoInput.files];
  let failed = 0;
  for (const file of files) {
    try {
      const [full, thumb] = await Promise.all([resizeImage(file, 2000, 0.85), resizeImage(file, 700, 0.8)]);
      const c = { id: uid(), type: 'photo', caption: '', order: nextOrder(state.cards) };
      await db.put('photos', { id: c.id, full, thumb });
      state.cards.push(c);
      await db.put('cards', c);
    } catch {
      failed++;
    }
  }
  render();
  window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
  if (failed) toast(`${failed} 枚の写真を読み込めませんでした`);
});

function photoSheet(card) {
  let fullUrl;
  const ctx = openSheet('写真', `<form class="stack">
      <img class="full-photo" alt="${esc(card.caption || '写真')}">
      <textarea name="caption" rows="2" placeholder="ひとこと（なくてもOK）">${esc(card.caption)}</textarea>
      ${moveButtons()}
      <button class="btn primary">保存</button>
      <button type="button" class="btn danger" data-a="del">この写真を削除</button>
    </form>`, (body, ctx) => {
    const f = $('form', body);
    const close = ctx.close;
    ctx.close = () => { if (fullUrl) URL.revokeObjectURL(fullUrl); close(); };
    db.get('photos', card.id).then((rec) => {
      if (!rec || !body.isConnected) return;
      fullUrl = URL.createObjectURL(rec.full);
      $('.full-photo', body).src = fullUrl;
    });
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      card.caption = f.caption.value.trim();
      await db.put('cards', card);
      ctx.close();
      render();
    });
    f.addEventListener('click', async (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'prev' || a === 'next') await swapOrder(state.cards, card, a === 'prev' ? -1 : 1, 'cards');
      if (a === 'del' && (await confirmDanger('この写真を削除しますか？元に戻せません。'))) {
        state.cards = state.cards.filter((c) => c !== card);
        await db.del('cards', card.id);
        await db.del('photos', card.id);
        if (photoUrls.has(card.id)) { URL.revokeObjectURL(photoUrls.get(card.id)); photoUrls.delete(card.id); }
        ctx.close();
        render();
      }
    });
  });
  return ctx;
}

// ---------- 絞り込み ----------
function filterSheet() {
  const ALL_ICON = '<svg class="mi" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M5 7h14M5 12h14M5 17h14"/></svg>';
  const opts = [['', iconLine(ALL_ICON, 'すべて表示')], ...Object.entries(MARKS).map(([k, v]) => [k, iconLine(markIcon(k, 15), v.label)])];
  openSheet('印で絞り込み', `<div class="radio-list" data-role="filter">${opts
    .map(([k, l]) => `<button type="button" data-filter="${k}" class="${(state.filter || '') === k ? 'on' : ''}">${l}</button>`).join('')}</div>`,
  (body, ctx) => {
    $('[data-role=filter]', body).addEventListener('click', (e) => {
      const b = e.target.closest('[data-filter]');
      if (!b) return;
      state.filter = b.dataset.filter || null;
      ctx.close();
      render();
      window.scrollTo(0, 0);
    });
  });
}

// ---------- 完了の履歴 ----------
function historySheet() {
  const hist = [...state.history].sort((a, b) => b.doneAt - a.doneAt);
  const dayStart = dayStartMs();
  const weekStart = dayStart - 6 * 86400000;
  const count = (from) => hist.filter((h) => h.doneAt >= from).length;

  // リストごとの完了率 ＝ 完了した数 ÷（完了した数＋まだ終わっていない数）
  const rates = listCards().map((c) => {
    const done = hist.filter((h) => h.listId === c.id).length;
    const open = state.items.filter((i) => i.listId === c.id && !i.done).length;
    const total = done + open;
    const pct = total ? Math.round((done / total) * 100) : 0;
    return `<li style="--c:${esc(c.color)}">
      <div class="rate-head"><span class="dot"></span><span class="name">${esc(c.name)}</span><span class="num">${done} / ${total}件（${pct}%）</span></div>
      <div class="bar"><i style="width:${pct}%"></i></div>
    </li>`;
  }).join('');

  // 完了したタスクを日付ごとに（多すぎると重くなるので新しい順に200件まで）
  const shown = hist.slice(0, 200);
  const groups = new Map();
  for (const h of shown) {
    const d = dayOf(h.doneAt);
    if (!groups.has(d)) groups.set(d, []);
    groups.get(d).push(h);
  }
  const time = (t) => { const d = new Date(t); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; };
  const doneHTML = [...groups].map(([d, list]) => `<p class="done-day">${d === today() ? '今日' : fmtFull(d)}</p>
    <ul class="done-list">${list.map((h) => {
      const card = state.cards.find((c) => c.id === h.listId);
      const mk = h.mark && MARKS[h.mark] ? `${markIcon(h.mark, 11)} ` : '';
      return `<li style="--c:${esc(card?.color || h.color || 'var(--sub)')}"><span class="dot"></span>
        <span class="t">${mk}${esc(h.text)}<small>${esc(card?.name || h.listName)}${h.sub ? '・サブ' : ''}</small></span>
        <span class="when">${time(h.doneAt)}</span></li>`;
    }).join('')}</ul>`).join('');

  openSheet('完了の履歴', `<div class="stack">
      <div class="stats">
        <div class="stat"><b>${count(dayStart)}</b><span>今日</span></div>
        <div class="stat"><b>${count(weekStart)}</b><span>この7日間</span></div>
        <div class="stat"><b>${hist.length}</b><span>これまで</span></div>
      </div>
      <p class="section-title">リストごとの完了率</p>
      ${rates ? `<ul class="rates">${rates}</ul>` : '<p class="hint">リストがありません</p>'}
      <p class="hint">完了率 ＝ 完了した数 ÷（完了した数＋まだ終わっていない数）。サブタスクも1件として数えます。</p>
      <p class="section-title">完了したタスク</p>
      <div>${doneHTML || '<p class="hint">まだありません。タスクにチェックを付けるとここに記録されます。</p>'}</div>
      ${hist.length > shown.length ? `<p class="hint">新しい順に ${shown.length} 件を表示しています（全 ${hist.length} 件）</p>` : ''}
    </div>`, null, { page: true });
}

// ---------- 設定（繰り返し一覧・バックアップ） ----------
function settingsSheet() {
  const cur = theme.get();
  openSheet('設定', `<div class="stack">
      <p class="section-title">テーマカラー</p>
      <div class="themes" data-role="themes">${THEMES.map(([k, name, a, t]) =>
        `<button type="button" class="theme${k === cur ? ' on' : ''}" data-theme="${k}" style="--a:${a};--t:${t}"><i></i>${name}</button>`).join('')}</div>
      <p class="section-title">日付の切り替わり</p>
      <div class="seg seg-fill" data-role="dayhour">${[[0, '0時'], [4, '4時']]
        .map(([h, l]) => `<button type="button" data-hour="${h}" class="${prefs.dayStartHour() === h ? 'on' : ''}">${l}</button>`).join('')}</div>
      <p class="hint">4時にすると、深夜0〜4時はまだ前の日として扱います（繰り返しの追加、完了したタスクの片付け、履歴の「今日」）。</p>
      <p class="section-title">予定（日付を決めたタスク・タップで編集）</p>
      <ul class="rule-list" data-role="plans"></ul>
      <p class="section-title">繰り返し（タップで編集）</p>
      <ul class="rule-list" data-role="rules"></ul>
      <button type="button" class="btn" data-a="new-rule">＋ 繰り返しタスクを追加</button>
      <p class="section-title">完了したタスク</p>
      <button type="button" class="switch-row" data-a="tidy" aria-pressed="${prefs.autoTidy()}">
        <span>チェックして3秒後にボードから消す<small>消えたタスクも「完了の履歴」には残ります。オフにすると、リストの「完了した項目を消す」まで残ります</small></span><i class="switch"></i>
      </button>
      <p class="section-title">バックアップ</p>
      <p class="hint">データはこのiPhoneの中だけに保存されています。機種変更や万一に備えて、ときどき書き出してください（ファイルアプリに保存できます）。</p>
      <p class="hint" data-role="last-backup"></p>
      <button type="button" class="btn" data-a="export">バックアップを作成</button>
      <button type="button" class="btn" data-a="import">バックアップから復元</button>
      <p class="hint" data-role="usage"></p>
      <p class="hint version">アプリの版：${APP_VERSION}</p>
    </div>`, (body) => {
    const drawRules = () => {
      const isPlan = (r) => r.sched?.freq === 'once';
      const plans = state.rules.filter(isPlan).sort((a, b) => (a.sched.start < b.sched.start ? -1 : 1));
      $('[data-role=plans]', body).innerHTML = plans.length ? plans.map((r) => {
        const list = state.cards.find((c) => c.id === r.listId);
        return `<li><button type="button" data-rule="${r.id}"><span>${esc(r.text)}<small>${esc(fmtFull(r.sched.start))} に「${esc(list?.name || '（リストなし）')}」へ追加</small></span><b class="chev">›</b></button></li>`;
      }).join('') : '<li class="hint">まだありません。新しいタスクの「日付」から設定できます。</li>';
      const ul = $('[data-role=rules]', body);
      const rules = state.rules.filter((r) => !isPlan(r)).sort((a, b) => a.createdAt - b.createdAt);
      ul.innerHTML = rules.length ? rules.map((r) => {
        const list = state.cards.find((c) => c.id === r.listId);
        // 1件の表示でつまずいても、ほかの行やボタンが動くようにする
        let info;
        try {
          const next = nextOccurrence(r.sched, addDays(today(), 1));
          info = `${describeSched(r.sched)} → ${list?.name || '（リストなし）'}${next ? `・次回 ${fmtMD(next)}` : '・終了'}`;
        } catch { info = '（設定を読み取れません。タップして直すか削除してください）'; }
        return `<li><button type="button" data-rule="${r.id}"><span>${esc(r.text)}<small>${esc(info)}</small></span><b class="chev">›</b></button></li>`;
      }).join('') : '<li class="hint">まだありません。タスクの「繰り返し」から設定できます。</li>';
    };
    body.addEventListener('click', (e) => {
      const hb = e.target.closest('[data-hour]');
      if (hb) {
        const h = Number(hb.dataset.hour);
        prefs.setDayStartHour(h);
        body.querySelectorAll('[data-hour]').forEach((b) => b.classList.toggle('on', b === hb));
        scheduleMidnight();
        dailyUpkeep().then(() => { render(); drawRules(); });
        return;
      }
      const th = e.target.closest('[data-theme]');
      if (th) {
        theme.set(th.dataset.theme);
        body.querySelectorAll('.theme').forEach((b) => b.classList.toggle('on', b === th));
        return;
      }
      const ruleId = e.target.closest('[data-rule]')?.dataset.rule;
      if (ruleId) taskSheet({ mode: 'rule', rule: state.rules.find((r) => r.id === ruleId), onChange: drawRules });
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (a === 'new-rule') {
        if (!listCards().length) { toast('先にリストを作成してください'); return; }
        taskSheet({ mode: 'new', openRepeat: true, onChange: drawRules });
      }
      if (a === 'tidy') {
        const on = !prefs.autoTidy();
        prefs.setAutoTidy(on);
        e.target.closest('button').setAttribute('aria-pressed', on);
        if (on) toast('完了したタスクは、チェックして3秒後に消えます');
      }
      if (a === 'export') exportBackup(e.target.closest('button'));
      if (a === 'import') { restoreInput.value = ''; restoreInput.click(); }
    });
    try { drawRules(); } catch (err) { showError(err); }
    lastBackupAt().then((at) => { $('[data-role=last-backup]', body).textContent = lastBackupText(at); });
    navigator.storage?.estimate?.().then(({ usage }) => {
      if (usage != null) $('[data-role=usage]', body).textContent = `使用中の保存容量：約 ${(usage / 1024 / 1024).toFixed(1)} MB`;
    });
  }, { page: true });
}

// ---------- バックアップ ----------
const DAY = 86400000;
// 最後にバックアップした日時（なければ null）
const lastBackupAt = async () => (await db.get('meta', 'lastBackup'))?.at || null;

// しばらくバックアップしていなければ、ボードの上にお知らせを出す
// （作ったことがあれば30日後、一度もなければ使い始めて7日後。「あとで」で7日間出さない）
async function checkBackupNotice() {
  const el = $('#notice');
  const last = await lastBackupAt();
  const since = last || (await db.get('meta', 'seeded'))?.at || Date.now();
  const snooze = (await db.get('meta', 'backupSnooze'))?.until || 0;
  const days = Math.floor((Date.now() - since) / DAY);
  const due = state.items.length > 0 && Date.now() >= snooze && days >= (last ? 30 : 7);
  el.hidden = !due;
  if (!due) return;
  el.innerHTML = `<span>${last ? `最後のバックアップから ${days} 日たちました` : 'まだバックアップを作っていません'}</span>
    <button type="button" data-n="open">バックアップ</button><button type="button" data-n="later" aria-label="あとで">あとで</button>`;
}
$('#notice').addEventListener('click', async (e) => {
  const n = e.target.closest('[data-n]')?.dataset.n;
  if (!n) return;
  if (n === 'later') await db.put('meta', { id: 'backupSnooze', until: Date.now() + 7 * DAY });
  $('#notice').hidden = true;
  if (n === 'open') settingsSheet();
});
function lastBackupText(at) {
  if (!at) return '最後のバックアップ：まだ作成していません';
  const days = Math.floor((Date.now() - at) / DAY);
  return `最後のバックアップ：${fmtFull(ymd(new Date(at)))}${days > 0 ? `（${days}日前）` : '（今日）'}`;
}
async function markBackedUp(at = Date.now()) {
  await db.put('meta', { id: 'lastBackup', at });
  await checkBackupNotice();
}
const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
  const fr = new FileReader();
  fr.onload = () => resolve(fr.result);
  fr.onerror = () => reject(fr.error);
  fr.readAsDataURL(blob);
});

async function exportBackup(button) {
  button.disabled = true;
  button.textContent = '作成中…';
  try {
    const photos = [];
    for (const p of await db.getAll('photos')) {
      photos.push({ id: p.id, full: await blobToDataUrl(p.full), thumb: await blobToDataUrl(p.thumb) });
    }
    const data = {
      app: 'photo-todo', version: 2, exportedAt: new Date().toISOString(),
      cards: state.cards, items: state.items, rules: state.rules, history: state.history, photos,
      prefs: { theme: theme.get(), autoTidy: prefs.autoTidy(), dayStartHour: prefs.dayStartHour() },
    };
    const name = `todo-backup-${today()}.json`;
    const file = new File([JSON.stringify(data)], name, { type: 'application/json' });
    // 共有（保存）はタップ直後でないと動かないため、作成後にもう一度押してもらう
    button.disabled = false;
    button.textContent = `「${name}」を保存する`;
    button.classList.add('primary'); // 次に押すボタンだと分かるよう、色を変える
    button.dataset.a = '';
    button.onclick = async () => {
      // iPhone：共有シートから「"ファイル"に保存」。JSONの形で共有できない機種では、テキストの形で試す
      const asText = new File([file], name, { type: 'text/plain' });
      const shareFile = navigator.canShare?.({ files: [file] }) ? file : navigator.canShare?.({ files: [asText] }) ? asText : null;
      if (shareFile) {
        try {
          await navigator.share({ files: [shareFile] });
        } catch (err) {
          if (err?.name !== 'AbortError') toast(`保存の画面を開けませんでした（${err?.name || err}）`);
          return; // キャンセル・失敗：保存していないので記録しない
        }
      } else {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(file);
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      }
      toast('バックアップを保存しました');
      await markBackedUp();
      const info = document.querySelector('[data-role=last-backup]');
      if (info) info.textContent = lastBackupText(Date.now());
    };
  } catch (err) {
    button.disabled = false;
    button.textContent = 'バックアップを作成';
    toast('バックアップの作成に失敗しました：' + err.message);
  }
}

restoreInput.addEventListener('change', async () => {
  const file = restoreInput.files[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'photo-todo' || !Array.isArray(data.cards) || !Array.isArray(data.items)) {
      throw new Error('このアプリのバックアップファイルではありません');
    }
    if (!(await confirmDanger(`${data.exportedAt?.slice(0, 10) || ''} のバックアップで復元します。\n今のデータはすべて置き換わります。`, '復元する'))) return;
    const photos = [];
    for (const p of data.photos || []) {
      photos.push({ id: p.id, full: await (await fetch(p.full)).blob(), thumb: await (await fetch(p.thumb)).blob() });
    }
    // 復元した内容はそのバックアップと同じなので、その日時を「最後のバックアップ」とする
    const exported = Date.parse(data.exportedAt) || Date.now();
    await db.replaceAll({
      cards: data.cards, items: data.items, rules: data.rules || [], history: data.history || [], photos,
      meta: [{ id: 'seeded', at: Date.now() }, { id: 'lastBackup', at: exported }],
    });
    if (data.prefs) {
      theme.set(data.prefs.theme || '');
      prefs.setAutoTidy(data.prefs.autoTidy !== false);
      prefs.setDayStartHour(Number(data.prefs.dayStartHour) || 0);
    }
    location.reload();
  } catch (err) {
    toast('復元できませんでした：' + err.message);
  }
});

init().catch((err) => {
  board.innerHTML = `<p class="empty-board">起動できませんでした：${esc(err.message)}<br>プライベートブラウズでは保存できない場合があります。</p>`;
});
