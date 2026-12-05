import test from 'node:test';
import assert from 'node:assert/strict';
import {
  occursOn, latestDue, nextOccurrence, rulesToFire, describeSched, addDays, normalizeSched, presetsFor, sameSched,
} from '../recur.js';

const S = '2026-01-01';

test('月末：30日・31日・2月（平年／うるう年）', () => {
  const r = { freq: 'monthly', interval: 1, start: S, monthMode: 'last' };
  assert.ok(occursOn(r, '2026-11-30'));
  assert.ok(!occursOn(r, '2026-11-29'));
  assert.ok(occursOn(r, '2026-12-31'));
  assert.ok(occursOn(r, '2027-02-28'));
  assert.ok(occursOn(r, '2028-02-29'));
  assert.ok(!occursOn(r, '2028-02-28'));
});

test('毎月31日指定は短い月では月末に寄せる', () => {
  const r = { freq: 'monthly', interval: 1, start: S, monthMode: 'day', day: 31 };
  assert.ok(occursOn(r, '2026-11-30'));
  assert.ok(occursOn(r, '2026-12-31'));
  assert.ok(!occursOn(r, '2026-12-30'));
});

test('毎月 第2土曜日・最終金曜日', () => {
  const r = { freq: 'monthly', interval: 1, start: S, monthMode: 'nth', nth: 2, weekday: 6 };
  assert.ok(occursOn(r, '2026-12-12'));
  assert.ok(!occursOn(r, '2026-12-05'));
  const last = { freq: 'monthly', interval: 1, start: S, monthMode: 'nth', nth: -1, weekday: 5 };
  assert.ok(occursOn(last, '2026-12-25'));
  assert.ok(!occursOn(last, '2026-12-18'));
});

test('毎年12月28日・2年ごと', () => {
  const r = { freq: 'yearly', interval: 1, start: S, month: 12, day: 28 };
  assert.ok(occursOn(r, '2026-12-28'));
  assert.ok(!occursOn(r, '2026-11-28'));
  assert.equal(nextOccurrence(r, '2026-12-29'), '2027-12-28');
  const r2 = { ...r, interval: 2 };
  assert.ok(occursOn(r2, '2028-12-28'));
  assert.ok(!occursOn(r2, '2027-12-28'));
});

test('毎週の複数曜日・隔週', () => {
  const r = { freq: 'weekly', interval: 1, start: '2026-12-01', weekdays: [1, 3] }; // 月・水
  assert.ok(occursOn(r, '2026-12-07'));
  assert.ok(occursOn(r, '2026-12-09'));
  assert.ok(!occursOn(r, '2026-12-08'));
  const bi = { freq: 'weekly', interval: 2, start: '2026-12-07', weekdays: [1] };
  assert.ok(occursOn(bi, '2026-12-07'));
  assert.ok(!occursOn(bi, '2026-12-14'));
  assert.ok(occursOn(bi, '2026-12-21'));
});

test('N日ごと・開始日より前は対象外・1回だけ', () => {
  const r = { freq: 'daily', interval: 3, start: '2026-12-05' };
  assert.ok(occursOn(r, '2026-12-05'));
  assert.ok(!occursOn(r, '2026-12-06'));
  assert.ok(occursOn(r, '2026-12-08'));
  assert.ok(!occursOn(r, '2026-12-02'));
  assert.ok(occursOn({ freq: 'once', start: '2026-12-24' }, '2026-12-24'));
  assert.ok(!occursOn({ freq: 'once', start: '2026-12-24' }, '2026-12-25'));
});

test('3か月ごと15日', () => {
  const r = { freq: 'monthly', interval: 3, start: '2026-01-15', monthMode: 'day', day: 15 };
  assert.ok(occursOn(r, '2026-04-15'));
  assert.ok(!occursOn(r, '2026-05-15'));
});

test('しばらく開かなくても、直近の該当日で1件だけ追加される', () => {
  const r = { id: 'r1', sched: { freq: 'monthly', interval: 1, start: S, monthMode: 'last' }, lastChecked: '2026-09-15' };
  assert.equal(latestDue(r.sched, r.lastChecked, '2026-12-05'), '2026-11-30');
  const fire = rulesToFire([r], [], '2026-12-05');
  assert.equal(fire.length, 1);
  assert.equal(fire[0].due, '2026-11-30');
});

test('未完了の同じ項目が残っていれば重複追加しない（サブタスクは数えない）', () => {
  const r = { id: 'r1', sched: { freq: 'daily', interval: 1, start: S }, lastChecked: '2026-12-04' };
  assert.equal(rulesToFire([r], [{ ruleId: 'r1', done: false }], '2026-12-05').length, 0);
  assert.equal(rulesToFire([r], [{ ruleId: 'r1', done: true }], '2026-12-05').length, 1);
  assert.equal(rulesToFire([r], [{ ruleId: 'r1', done: true }, { ruleId: 'r1', parentId: 'x', done: false }], '2026-12-05').length, 1);
});

test('今日すでに確認済みなら何もしない', () => {
  const r = { id: 'r1', sched: { freq: 'daily', interval: 1, start: S }, lastChecked: '2026-12-05' };
  assert.equal(rulesToFire([r], [], '2026-12-05').length, 0);
});

test('開始日が今日で該当すれば今日追加される', () => {
  const today = '2026-12-31';
  const r = { id: 'r1', sched: { freq: 'monthly', interval: 1, start: today, monthMode: 'last' }, lastChecked: addDays(today, -1) };
  assert.equal(rulesToFire([r], [], today).length, 1);
});

test('旧形式の設定も読める', () => {
  assert.ok(occursOn({ kind: 'monthly', day: 'last' }, '2026-12-31'));
  assert.ok(occursOn({ kind: 'yearly', month: 12, day: 28 }, '2026-12-28'));
  assert.equal(normalizeSched({ kind: 'weekly', weekday: 1 }).weekdays[0], 1);
});

test('説明文と選択肢', () => {
  assert.equal(describeSched({ freq: 'monthly', interval: 1, monthMode: 'last' }), '毎月 月末');
  assert.equal(describeSched({ freq: 'yearly', interval: 1, month: 12, day: 28 }), '毎年 12月28日');
  assert.equal(describeSched({ freq: 'weekly', interval: 1, weekdays: [5, 1, 2, 3, 4] }), '毎週 平日（月〜金）');
  assert.equal(describeSched({ freq: 'weekly', interval: 2, weekdays: [1, 3] }), '2週ごと 月・水曜日');
  assert.equal(describeSched({ freq: 'monthly', interval: 1, monthMode: 'nth', nth: 2, weekday: 6 }), '毎月 第2土曜日');
  const labels = presetsFor('2026-12-26').map((p) => p.label); // 第4土曜日・最終土曜日
  assert.ok(labels.includes('毎週 土曜日'));
  assert.ok(labels.includes('毎月 第4土曜日'));
  assert.ok(labels.includes('毎月 最終土曜日'));
  assert.ok(labels.includes('毎年 12月26日'));
  assert.ok(sameSched({ freq: 'daily', interval: 1, start: 'a' }, { freq: 'daily', start: 'b' }));
});
