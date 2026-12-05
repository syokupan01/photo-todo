// 繰り返しの計算（画面に依存しない純粋な関数）
// 日付はすべて端末のローカル時刻の "YYYY-MM-DD" 文字列で扱う（文字列比較で前後関係がわかる）
//
// 繰り返し設定（sched）の形：
//   freq:     'once' | 'daily' | 'weekly' | 'monthly' | 'yearly'
//   interval: 何日／週／か月／年ごとか（1以上）
//   start:    開始日 'YYYY-MM-DD'（この日より前には追加しない。once はこの日だけ）
//   weekdays: weekly のときの曜日 [0=日 … 6=土]
//   monthMode:'day'（毎月◯日）| 'last'（月末）| 'nth'（第N◯曜日。nth=-1 は最終）
//   day, nth, weekday: monthly 用
//   month, day: yearly 用

export const WEEK = ['日', '月', '火', '水', '木', '金', '土'];

export function ymd(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${dd}`;
}

export function parseYmd(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(s, n) {
  const d = parseYmd(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
}

const daysInMonth = (y, m0) => new Date(y, m0 + 1, 0).getDate();
const daysBetween = (a, b) => Math.round((parseYmd(b) - parseYmd(a)) / 86400000);
const weekStart = (s) => addDays(s, -parseYmd(s).getDay());

// 第何週の何曜日か（1〜5）。nth=-1 は「その月の最後の◯曜日」
function isNthWeekday(d, nth, weekday) {
  if (d.getDay() !== Number(weekday)) return false;
  if (Number(nth) === -1) return d.getDate() + 7 > daysInMonth(d.getFullYear(), d.getMonth());
  return Math.ceil(d.getDate() / 7) === Number(nth);
}

// 旧形式（kind: …）の設定を新形式に変換する
export function normalizeSched(r) {
  if (r.freq) return r;
  const start = r.start || '2000-01-01';
  switch (r.kind) {
    case 'once': return { freq: 'once', interval: 1, start: r.date };
    case 'daily': return { freq: 'daily', interval: 1, start };
    case 'weekly': return { freq: 'weekly', interval: 1, start, weekdays: [Number(r.weekday)] };
    case 'monthly': return r.day === 'last'
      ? { freq: 'monthly', interval: 1, start, monthMode: 'last' }
      : { freq: 'monthly', interval: 1, start, monthMode: 'day', day: Number(r.day) };
    case 'yearly': return { freq: 'yearly', interval: 1, start, month: Number(r.month), day: Number(r.day) };
    default: return { freq: 'once', interval: 1, start };
  }
}

// その日に該当するか
// 31日指定で30日までの月は月末に、2/29指定で平年は2/28に寄せる
export function occursOn(sched, s) {
  const sc = normalizeSched(sched);
  if (!sc.start || s < sc.start) return false;
  const iv = Math.max(1, Number(sc.interval) || 1);
  const d = parseYmd(s);
  const st = parseYmd(sc.start);
  switch (sc.freq) {
    case 'once':
      return s === sc.start;
    case 'daily':
      return daysBetween(sc.start, s) % iv === 0;
    case 'weekly': {
      if (!(sc.weekdays || []).map(Number).includes(d.getDay())) return false;
      return (daysBetween(weekStart(sc.start), weekStart(s)) / 7) % iv === 0;
    }
    case 'monthly': {
      const months = (d.getFullYear() - st.getFullYear()) * 12 + d.getMonth() - st.getMonth();
      if (months % iv !== 0) return false;
      const dim = daysInMonth(d.getFullYear(), d.getMonth());
      if (sc.monthMode === 'last') return d.getDate() === dim;
      if (sc.monthMode === 'nth') return isNthWeekday(d, sc.nth, sc.weekday);
      return d.getDate() === Math.min(Number(sc.day), dim);
    }
    case 'yearly': {
      if ((d.getFullYear() - st.getFullYear()) % iv !== 0) return false;
      if (d.getMonth() + 1 !== Number(sc.month)) return false;
      return d.getDate() === Math.min(Number(sc.day), daysInMonth(d.getFullYear(), d.getMonth()));
    }
    default:
      return false;
  }
}

// lastChecked の翌日〜today の間で、最も新しい該当日（なければ null）
export function latestDue(sched, lastChecked, today, maxBack = 400) {
  let from = lastChecked ? addDays(lastChecked, 1) : today;
  const floor = addDays(today, -maxBack);
  if (from < floor) from = floor;
  for (let s = today; s >= from; s = addDays(s, -1)) {
    if (occursOn(sched, s)) return s;
  }
  return null;
}

// from 以降（from を含む）で次に該当する日
export function nextOccurrence(sched, from, maxAhead = 3700) {
  for (let i = 0; i <= maxAhead; i++) {
    const s = addDays(from, i);
    if (occursOn(sched, s)) return s;
  }
  return null;
}

// 今日追加すべき項目を返す。
// 同じ繰り返しから作られた未完了の項目が残っていれば、重複して追加しない。
export function rulesToFire(rules, items, today) {
  const out = [];
  for (const r of rules) {
    if (r.lastChecked && r.lastChecked >= today) continue;
    const due = latestDue(r.sched || r, r.lastChecked, today);
    if (!due) continue;
    const pending = items.some((i) => i.ruleId === r.id && !i.parentId && !i.done);
    if (!pending) out.push({ rule: r, due });
  }
  return out;
}

const NTH = { 1: '第1', 2: '第2', 3: '第3', 4: '第4', 5: '第5', '-1': '最終' };

export function describeSched(sched) {
  if (!sched) return '繰り返さない';
  const sc = normalizeSched(sched);
  const iv = Math.max(1, Number(sc.interval) || 1);
  switch (sc.freq) {
    case 'once': {
      const [y, m, d] = (sc.start || '').split('-').map(Number);
      return y ? `${y}年${m}月${d}日に1回` : '日付未設定';
    }
    case 'daily':
      return iv === 1 ? '毎日' : `${iv}日ごと`;
    case 'weekly': {
      const days = [...(sc.weekdays || [])].map(Number).sort();
      const head = iv === 1 ? '毎週' : `${iv}週ごと`;
      if (days.join() === '1,2,3,4,5') return `${head} 平日（月〜金）`;
      return `${head} ${days.map((i) => WEEK[i]).join('・')}曜日`;
    }
    case 'monthly': {
      const head = iv === 1 ? '毎月' : `${iv}か月ごと`;
      if (sc.monthMode === 'last') return `${head} 月末`;
      if (sc.monthMode === 'nth') return `${head} ${NTH[sc.nth]}${WEEK[sc.weekday]}曜日`;
      return `${head} ${sc.day}日`;
    }
    case 'yearly':
      return `${iv === 1 ? '毎年' : `${iv}年ごと`} ${sc.month}月${sc.day}日`;
    default:
      return '';
  }
}

// 開始日をもとに、Googleカレンダーのような選択肢を作る
export function presetsFor(start) {
  const d = parseYmd(start);
  const wd = d.getDay();
  const nth = Math.ceil(d.getDate() / 7);
  const isLastWeek = d.getDate() + 7 > daysInMonth(d.getFullYear(), d.getMonth());
  const list = [
    { key: 'daily', sched: { freq: 'daily', interval: 1, start } },
    { key: 'weekly', sched: { freq: 'weekly', interval: 1, start, weekdays: [wd] } },
    { key: 'weekdays', sched: { freq: 'weekly', interval: 1, start, weekdays: [1, 2, 3, 4, 5] } },
    { key: 'monthly-day', sched: { freq: 'monthly', interval: 1, start, monthMode: 'day', day: d.getDate() } },
    { key: 'monthly-nth', sched: { freq: 'monthly', interval: 1, start, monthMode: 'nth', nth: nth > 4 ? -1 : nth, weekday: wd } },
  ];
  if (isLastWeek && nth <= 4) {
    list.push({ key: 'monthly-lastwd', sched: { freq: 'monthly', interval: 1, start, monthMode: 'nth', nth: -1, weekday: wd } });
  }
  list.push(
    { key: 'monthly-last', sched: { freq: 'monthly', interval: 1, start, monthMode: 'last' } },
    { key: 'yearly', sched: { freq: 'yearly', interval: 1, start, month: d.getMonth() + 1, day: d.getDate() } },
  );
  return list.map((p) => ({ ...p, label: describeSched(p.sched) }));
}

// 2つの設定が（開始日以外で）同じか
export function sameSched(a, b) {
  if (!a || !b) return a === b;
  const pick = (s) => JSON.stringify([s.freq, Number(s.interval) || 1, [...(s.weekdays || [])].map(Number).sort(),
    s.monthMode || '', s.day ?? '', s.nth ?? '', s.weekday ?? '', s.month ?? '']);
  return pick(normalizeSched(a)) === pick(normalizeSched(b));
}
