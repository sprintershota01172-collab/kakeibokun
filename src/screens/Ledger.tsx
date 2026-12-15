import { useMemo, useState } from 'react';
import { addMonths, fmtDay, fmtMonth, monthRange, thisMonth, today, weekday } from '../domain/dates';
import { balances, budgetFor, budgetPace, byCategory, memberFlows, monthSummary, settlementPlan, sharedFundIds, txOfMonth, type CategoryRow } from '../domain/ledger';
import { commas, parseAmount, pct, yen } from '../domain/money';
import { monthlyFixed, scheduledExpense } from '../domain/recurring';
import type { Budget, Recurring, Tx } from '../domain/types';
import { memberName, partnerOf, remove, save, uid, undo, useData, useLocal } from '../store/app';
import { categoryName, txMeta } from '../ui/format';
import { Icon } from '../ui/icons';
import { Meter, MonthSwipe, Seg, SheetHead, sheet, undoToast, useLongPress, useSheet, Yen } from '../ui/kit';
import { Columns } from '../ui/charts';
import { go, useNav, type LedgerSeg } from '../ui/nav';
import { EntrySheet } from './EntrySheet';

export function Ledger() {
  const nav = useNav();
  const { month, ledger } = nav;
  const cur = thisMonth();
  return (
    <div className="screen">
      <header className="topbar">
        <button className="icon-btn" onClick={() => go({ month: addMonths(month, -1) })} aria-label="前の月" style={{ marginLeft: -12 }}>
          <Icon name="left" size={20} />
        </button>
        <span className="month-btn num">{fmtMonth(month)}</span>
        <button className="icon-btn" onClick={() => go({ month: addMonths(month, 1) })} aria-label="次の月" disabled={month >= cur}>
          <Icon name="right" size={20} />
        </button>
        <span className="spacer" />
        {month !== cur && (
          <button className="link" onClick={() => go({ month: cur })} style={{ paddingRight: 8 }}>
            今月へ
          </button>
        )}
      </header>
      <div className="ledger">
        <div className="seg-wrap">
          <Seg<LedgerSeg>
            label="表示の切り替え"
            value={ledger}
            onChange={(v) => go({ ledger: v })}
            options={[
              { value: 'list', label: '明細' },
              { value: 'analysis', label: '分析' },
              { value: 'budget', label: '予算' },
              { value: 'couple', label: '夫婦' },
            ]}
          />
        </div>
        <MonthSwipe monthKey={month} onPrev={() => go({ month: addMonths(month, -1) })} onNext={() => go({ month: addMonths(month, 1) })} canNext={month < cur}>
          {ledger === 'list' && <TxList month={month} />}
          {ledger === 'analysis' && <Analysis month={month} />}
          {ledger === 'budget' && <BudgetView month={month} />}
          {ledger === 'couple' && <Couple month={month} />}
        </MonthSwipe>
      </div>
    </div>
  );
}

/* ───────── 明細 ───────── */

function TxList({ month }: { month: string }) {
  const d = useData();
  const { me } = useLocal();
  const { filter } = useNav();
  const partner = partnerOf(d.household, me);
  const s = monthSummary(d, month);
  const [open, setOpen] = useState<string | null>(null);
  const list = useMemo(() => {
    let l = txOfMonth(d.tx, month);
    if (filter === 'shared') l = l.filter((t) => t.scope === 'shared' && t.kind !== 'transfer');
    if (filter === 'me') l = l.filter((t) => t.scope === 'personal' && t.owner === me);
    if (filter === 'partner') l = l.filter((t) => t.scope === 'personal' && t.owner === partner);
    if (filter === 'card') l = l.filter((t) => t.method === 'card');
    return l.slice().sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
  }, [d.tx, month, filter, me, partner]);
  const groups = useMemo(() => {
    const g: { date: string; items: Tx[]; total: number }[] = [];
    for (const t of list) {
      let cur = g[g.length - 1];
      if (!cur || cur.date !== t.date) g.push((cur = { date: t.date, items: [], total: 0 }));
      cur.items.push(t);
      if (t.kind === 'expense') cur.total += t.amount;
    }
    return g;
  }, [list]);

  return (
    <div style={{ minHeight: 0, display: 'grid', gridTemplateRows: 'auto auto minmax(0,1fr)' }}>
      <div className="sumline">
        <div>
          <span className="min">収入</span>
          <span className="v">
            <Yen v={s.income} />
          </span>
        </div>
        <div>
          <span className="min">支出</span>
          <span className="v">
            <Yen v={s.expense} />
          </span>
        </div>
        <div>
          <span className="min">収支</span>
          <span className="v">
            <Yen v={s.net} sign tone="auto" />
          </span>
        </div>
      </div>
      <div className="chips" role="group" aria-label="絞り込み" style={{ paddingBottom: 4 }}>
        {(
          [
            ['all', 'すべて'],
            ['shared', '共通'],
            ['me', '自分'],
            ['partner', memberName(d.household, partner)],
            ['card', 'カード払い'],
          ] as const
        ).map(([v, l]) => (
          <button key={v} type="button" className="chip" style={{ height: 32 }} aria-pressed={filter === v} onClick={() => go({ filter: v })}>
            {l}
          </button>
        ))}
      </div>
      <div className="scroll" style={{ paddingBottom: 16 }}>
        {groups.length === 0 && (
          <div className="empty">
            <p>この月の明細はありません</p>
            <button className="btn quiet" onClick={() => sheet.open(<EntrySheet preset={month !== thisMonth() ? { date: `${month}-01` } : undefined} />, { label: '入力' })}>
              <Icon name="plus" size={20} />
              記録する
            </button>
          </div>
        )}
        {groups.map((g) => (
          <section key={g.date} aria-label={fmtDay(g.date)}>
            <div className="day-h">
              <span>
                {fmtDay(g.date)}({weekday(g.date)}){g.date === today() ? ' · 今日' : ''}
              </span>
              {g.total > 0 && <span className="num">{yen(g.total)}</span>}
            </div>
            {g.items.map((t) => (
              <TxRow key={t.id} t={t} open={open === t.id} onToggle={() => setOpen(open === t.id ? null : t.id)} />
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}

function TxRow({ t, open, onToggle }: { t: Tx; open: boolean; onToggle: () => void }) {
  const d = useData();
  const { me } = useLocal();
  const edit = () => sheet.open(<EntrySheet tx={t} />, { label: '明細を編集' });
  const lp = useLongPress(edit);
  const title = t.memo || categoryName(d.household, t.category);
  const meta = txMeta(t, d.household, d.card, d.account, me);
  return (
    <>
      <button
        type="button"
        className="row txrow tap"
        aria-expanded={open}
        {...lp}
        onClick={() => {
          if (lp.consumed()) return;
          onToggle();
        }}
      >
        <div className="main">
          <div className="t">
            {title}
            {t.private && <span className="min"> · 非公開</span>}
          </div>
          <div className="s">{meta}</div>
        </div>
        <span className={'v amt num' + (t.kind === 'income' ? ' in' : t.kind === 'transfer' ? ' tr' : '')}>
          {t.kind === 'income' ? '+' : t.kind === 'transfer' ? '' : ''}
          {yen(t.amount)}
        </span>
      </button>
      {open && (
        <div className="tx-detail">
          <button className="btn quiet" style={{ height: 36 }} onClick={edit}>
            <Icon name="edit" size={18} />
            編集
          </button>
          <button
            className="btn quiet"
            style={{ height: 36 }}
            onClick={() => {
              const { id: _id, createdAt: _c, updatedAt: _u, recurringId: _r, importKey: _i, ...rest } = t;
              void _id, _c, _u, _r, _i;
              const ch = save('tx', { ...rest, id: uid(), date: today() });
              undoToast(`${yen(t.amount)} を今日の日付で複製しました`, () => undo([ch]));
            }}
          >
            今日で複製
          </button>
          {t.scope === 'personal' && t.owner === me && t.kind !== 'transfer' && (
            <button
              className="btn quiet"
              style={{ height: 36 }}
              aria-pressed={!!t.private}
              onClick={() => {
                const ch = save('tx', { ...t, private: t.private ? undefined : true });
                undoToast(t.private ? 'パートナーと共有します' : '非公開にしました。パートナーの端末には表示されません', () => undo([ch]));
              }}
            >
              <Icon name="lock" size={18} />
              {t.private ? '共有する' : '非公開'}
            </button>
          )}
          <span className="spacer" style={{ flex: 1 }} />
          <button
            className="btn danger"
            style={{ height: 36, padding: '0 8px' }}
            onClick={() => {
              const ch = remove('tx', t.id);
              undoToast('明細を削除しました', () => undo([ch]));
            }}
          >
            削除
          </button>
        </div>
      )}
    </>
  );
}

/* ───────── 分析 ───────── */

function Analysis({ month }: { month: string }) {
  const d = useData();
  const { focusCategory } = useNav();
  const [kind, setKind] = useState<'expense' | 'income'>('expense');
  const isCur = month === thisMonth();
  const untilDay = isCur ? Number(today().slice(8, 10)) : undefined;
  const rows = useMemo(() => byCategory(d, month, kind, untilDay).filter((r) => r.amount || r.prev || r.lastYear), [d, month, kind, untilDay]);
  const total = rows.reduce((s, r) => s + r.amount, 0);
  const prev = rows.reduce((s, r) => s + r.prev, 0);
  const ly = rows.reduce((s, r) => s + r.lastYear, 0);
  const fixedIds = new Set(d.household.categories.filter((c) => c.fixed).map((c) => c.id));
  const fixed = txOfMonth(d.tx, month).filter((t) => t.kind === 'expense' && (t.recurringId || fixedIds.has(t.category))).reduce((s, t) => s + t.amount, 0);
  const months = monthRange(addMonths(month, -11), month);
  const series = useMemo(() => months.map((m) => monthSummary(d, m)[kind]), [d, month, kind]); // eslint-disable-line react-hooks/exhaustive-deps
  const peak = Math.max(1, ...rows.map((r) => Math.max(r.amount, r.prev)));

  return (
    <div className="scroll" style={{ paddingBottom: 24 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 16px 8px' }}>
        <Seg
          label="支出と収入"
          value={kind}
          onChange={setKind}
          options={[
            { value: 'expense', label: '支出' },
            { value: 'income', label: '収入' },
          ]}
          className="narrow"
        />
        <span style={{ flex: 1 }} />
        <span className="hero-value num" style={{ fontSize: 17, fontWeight: 600 }}>
          {yen(total)}
        </span>
      </div>
      <div className="sumline">
        <Delta label={isCur ? '前月の同じ日まで' : '前月比'} cur={total} base={prev} good={kind === 'income' ? 'up' : 'down'} />
        <Delta label={isCur ? '前年の同じ日まで' : '前年同月比'} cur={total} base={ly} good={kind === 'income' ? 'up' : 'down'} />
        {kind === 'expense' ? (
          <div>
            <span className="min">固定費 / 変動費</span>
            <span className="num" style={{ fontSize: 13 }}>
              {total ? pct(fixed / total) : '—'} / {total ? pct(1 - fixed / total) : '—'}
            </span>
          </div>
        ) : (
          <div />
        )}
      </div>
      <div style={{ height: 120, padding: '4px 16px 0' }}>
        <Columns
          labels={months.map((m) => String(Number(m.slice(5))))}
          series={[{ name: kind === 'expense' ? '支出' : '収入', color: kind === 'expense' ? 'var(--neutral-c)' : 'var(--s1-c)', values: series }]}
          readoutLabel={(i) => (
            <>
              <span className="muted">{fmtMonth(months[i])}</span>
              <span className="num">{yen(series[i])}</span>
            </>
          )}
        />
      </div>
      <div className="section-h">
        <span>カテゴリー別</span>
        <span className="legend">
          <span>
            <i style={{ background: 'var(--s1-c)' }} />
            今月
          </span>
          <span>
            <i className="ln" style={{ background: 'var(--text-2)' }} />
            {untilDay ? '前月の同じ日まで' : '前月'}
          </span>
        </span>
      </div>
      {rows.length === 0 && <div className="empty">この月の記録はありません</div>}
      {rows.map((r) => (
        <CategoryLine key={r.id} r={r} peak={peak} kind={kind} month={month} partial={!!untilDay} open={focusCategory === r.id} onToggle={() => go({ focusCategory: focusCategory === r.id ? undefined : r.id })} />
      ))}
    </div>
  );
}

function Delta({ label, cur, base, good }: { label: string; cur: number; base: number; good: 'up' | 'down' }) {
  const diff = cur - base;
  const up = diff > 0;
  const bad = (good === 'down' && up) || (good === 'up' && !up && diff !== 0);
  return (
    <div>
      <span className="min">{label}</span>
      {base ? (
        <span className={'cmp' + (diff === 0 ? '' : bad ? ' up' : ' down')}>
          {diff === 0 ? '±0' : `${up ? '+' : '−'}${yen(Math.abs(diff))}`}
          <span className="pct"> {up ? '+' : diff < 0 ? '−' : ''}{pct(Math.abs(diff / base))}</span>
        </span>
      ) : (
        <span className="cmp muted">—</span>
      )}
    </div>
  );
}

function CategoryLine({ r, peak, kind, month, partial, open, onToggle }: { r: CategoryRow; peak: number; kind: 'expense' | 'income'; month: string; partial: boolean; open: boolean; onToggle: () => void }) {
  const d = useData();
  const { me } = useLocal();
  const items = open ? txOfMonth(d.tx, month).filter((t) => t.kind === kind && t.category === r.id).sort((a, b) => b.date.localeCompare(a.date)) : [];
  const diff = r.amount - r.prev;
  const over = r.budget > 0 && r.amount > r.budget;
  return (
    <>
      <button type="button" className="row two tap" onClick={onToggle} aria-expanded={open}>
        <div className="main" style={{ display: 'grid', gap: 4 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <span className="t">{r.name}</span>
            <span className={'num' + (over ? ' danger-text' : '')} style={{ fontWeight: 500 }}>
              {yen(r.amount)}
            </span>
          </div>
          <div style={{ position: 'relative', height: 8 }}>
            <span style={{ position: 'absolute', left: 0, top: 0, height: 8, width: `${(r.amount / peak) * 100}%`, borderRadius: '0 4px 4px 0', background: over ? 'var(--danger)' : 'var(--s1-c)' }} />
            {r.prev > 0 && <span style={{ position: 'absolute', top: -2, height: 12, width: 2, borderRadius: 1, left: `calc(${(r.prev / peak) * 100}% - 1px)`, background: 'var(--text-2)' }} />}
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }} className="s">
            <span>
              {pct(r.share)}
              {r.budget > 0 && (over ? <span className="danger-text">{` · 予算を${yen(r.amount - r.budget)}超過`}</span> : ` · 予算 ${yen(r.budget)}`)}
            </span>
            <span className={'cmp' + (diff === 0 || !r.prev ? '' : (kind === 'expense') === diff > 0 ? ' up' : ' down')}>{r.prev ? `${partial ? '前月同日' : '前月'}比 ${diff >= 0 ? '+' : '−'}${yen(Math.abs(diff))}` : '前月 —'}</span>
          </div>
        </div>
      </button>
      {open &&
        items.map((t) => (
          <button key={t.id} type="button" className="row tap" style={{ paddingLeft: 32 }} onClick={() => sheet.open(<EntrySheet tx={t} />, { label: '明細を編集' })}>
            <div className="main">
              <div className="t" style={{ fontSize: 13 }}>
                {fmtDay(t.date)} {t.memo || r.name}
              </div>
              <div className="s" style={{ fontSize: 11 }}>
                {txMeta(t, d.household, d.card, d.account, me)}
              </div>
            </div>
            <span className="v num" style={{ fontSize: 13 }}>
              {yen(t.amount)}
            </span>
          </button>
        ))}
    </>
  );
}

/* ───────── 予算と固定費 ───────── */

function BudgetView({ month }: { month: string }) {
  const d = useData();
  const isCur = month === thisMonth();
  const pace = budgetPace(d, month, today(), isCur ? scheduledExpense(d.recurring) : 0);
  const b = budgetFor(d.budget, month);
  const rows = byCategory(d, month, 'expense');
  const withBudget = rows.filter((r) => r.budget > 0);
  const others = rows.filter((r) => !r.budget && r.amount > 0);
  const fixed = d.recurring.filter((r) => r.active).sort((a, b) => a.day - b.day);
  const fixedTotal = monthlyFixed(d.recurring, month);
  return (
    <div className="scroll" style={{ paddingBottom: 24 }}>
      <div style={{ padding: '4px 16px 0', display: 'grid', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
          <span className="label">月の予算</span>
          <span style={{ flex: 1 }} />
          <button className="link" style={{ minHeight: 32 }} onClick={() => sheet.open(<BudgetSheet month={month} />, { label: '予算を編集', tall: true })}>
            {b ? '編集' : '予算を決める'}
          </button>
        </div>
        {b ? (
          <>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
              <span className="hero-value num">
                {yen(pace.spent)}
              </span>
              <span className="label num">/ {yen(pace.budget)}</span>
              <span style={{ flex: 1 }} />
              <span className={'num' + (pace.spent > pace.budget ? ' danger-text' : '')} style={{ fontWeight: 600 }}>
                {pct(pace.ratio)}
              </span>
            </div>
            <Meter ratio={pace.ratio} over={pace.spent > pace.budget} />
            <div className="goal-sub">
              <span>{pace.remaining >= 0 ? `残り ${yen(pace.remaining)}` : `${yen(-pace.remaining)} 超過`}</span>
              {isCur && <span>月末の見込み {yen(pace.forecast)}</span>}
            </div>
          </>
        ) : (
          <p className="label">予算を決めると、ホームで使いすぎのペースが分かり、超えたときに知らせます。</p>
        )}
      </div>
      {withBudget.length > 0 && <div className="section-h">カテゴリー別の予算</div>}
      {withBudget.map((r) => (
        <div key={r.id} className="row two" style={{ display: 'grid', gap: 4, alignContent: 'center' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
            <span>{r.name}</span>
            <span className="num">
              <span className={r.amount > r.budget ? 'danger-text' : ''}>{yen(r.amount)}</span>
              <span className="muted" style={{ fontSize: 13 }}>
                {' '}
                / {yen(r.budget)}
              </span>
            </span>
          </div>
          <Meter ratio={r.amount / r.budget} over={r.amount > r.budget} />
        </div>
      ))}
      {others.length > 0 && withBudget.length > 0 && (
        <div className="row">
          <span className="label">予算なしのカテゴリー</span>
          <span style={{ flex: 1 }} />
          <span className="num label">{yen(others.reduce((s, r) => s + r.amount, 0))}</span>
        </div>
      )}
      <div className="section-h">
        <span>
          毎月の固定費 <span className="num">{yen(fixedTotal)}</span>
        </span>
        <button className="link" onClick={() => sheet.open(<RecurringSheet />, { label: '定期の支出・収入を追加', tall: true })}>
          追加
        </button>
      </div>
      {fixed.length === 0 && <p className="form-note">家賃・通信費・積立などを登録すると、支払日に自動で明細になります。</p>}
      {fixed.map((r) => (
        <button key={r.id} type="button" className="row tap" onClick={() => sheet.open(<RecurringSheet r={r} />, { label: '定期の支出・収入', tall: true })}>
          <div className="main">
            <div className="t">{r.name}</div>
            <div className="s">
              毎月{r.day >= 31 ? '月末' : r.day + '日'} · {r.kind === 'transfer' ? '振替' : categoryName(d.household, r.category)}
              {r.kind === 'income' ? ' · 収入' : ''}
            </div>
          </div>
          <span className={'v num' + (r.kind === 'income' ? ' accent-text' : '')}>{yen(r.amount)}</span>
        </button>
      ))}
    </div>
  );
}

export function BudgetSheet({ month }: { month: string }) {
  const d = useData();
  const { close } = useSheet();
  const existing = d.budget.find((b) => b.id === month) || d.budget.find((b) => b.id === 'default');
  const [scope, setScope] = useState<'default' | 'month'>(d.budget.some((b) => b.id === month) ? 'month' : 'default');
  const [total, setTotal] = useState(existing?.total ? String(existing.total) : '');
  const [cats, setCats] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(existing?.byCategory || {}).map(([k, v]) => [k, String(v)])));
  const avg = useMemo(() => {
    const r: Record<string, number> = {};
    for (let i = 1; i <= 3; i++) for (const c of byCategory(d, addMonths(thisMonth(), -i))) r[c.id] = (r[c.id] || 0) + c.amount / 3;
    return r;
  }, [d]);
  const catSum = Object.values(cats).reduce((s, v) => s + parseAmount(v), 0);
  const commit = () => {
    const byCategory: Record<string, number> = {};
    for (const [k, v] of Object.entries(cats)) if (parseAmount(v) > 0) byCategory[k] = parseAmount(v);
    const rec: Omit<Budget, 'createdAt' | 'updatedAt'> = { id: scope === 'month' ? month : 'default', total: parseAmount(total) || catSum, byCategory };
    const ch = [save('budget', rec)];
    if (scope === 'default') {
      const m = d.budget.find((b) => b.id === month);
      if (m) ch.push(remove('budget', m.id)!);
    }
    close();
    undoToast('予算を保存しました', () => undo(ch));
  };
  return (
    <>
      <SheetHead title="予算" />
      <div className="sheet-body">
        <div className="seg-wrap">
          <Seg
            label="適用する月"
            value={scope}
            onChange={setScope}
            options={[
              { value: 'default', label: '毎月の予算' },
              { value: 'month', label: `${fmtMonth(month, false)}だけ` },
            ]}
          />
        </div>
        <label className="field">
          <span className="fl">月の予算</span>
          <input inputMode="numeric" enterKeyHint="done" value={commas(total)} placeholder={catSum ? commas(catSum) : '例 300,000'} onChange={(e) => setTotal(e.target.value.replace(/[^\d]/g, ''))} />
          <span className="suffix">円</span>
        </label>
        <p className="form-note">空欄のときはカテゴリー別の合計を月の予算にします。右の灰色の数字は直近3か月の平均です。</p>
        <div className="section-h">カテゴリー別(任意)</div>
        {d.household.categories
          .filter((c) => c.kind === 'expense' && !c.hidden)
          .map((c) => (
            <label key={c.id} className="field">
              <span className="fl">{c.name}</span>
              <span className="label num" style={{ flex: 1, textAlign: 'right' }}>
                {avg[c.id] ? yen(Math.round(avg[c.id] / 100) * 100) : ''}
              </span>
              <input className="inline-amount" style={{ flex: 'none' }} inputMode="numeric" enterKeyHint="next" value={commas(cats[c.id])} placeholder="—" onChange={(e) => setCats({ ...cats, [c.id]: e.target.value.replace(/[^\d]/g, '') })} aria-label={`${c.name}の予算`} />
            </label>
          ))}
      </div>
      <div className="sheet-foot">
        <button className="btn primary" onClick={commit}>
          保存
        </button>
      </div>
    </>
  );
}

/* ───────── 定期の支出・収入 ───────── */

export function RecurringSheet({ r }: { r?: Recurring }) {
  const d = useData();
  const { me } = useLocal();
  const { close } = useSheet();
  const partner = partnerOf(d.household, me);
  const [f, setF] = useState<Omit<Recurring, 'createdAt' | 'updatedAt'>>(
    r || {
      id: uid(),
      name: '',
      kind: 'expense',
      amount: 0,
      category: 'housing',
      day: 27,
      scope: 'shared',
      owner: me,
      paidBy: me,
      method: 'bank',
      startMonth: thisMonth(),
      active: true,
    },
  );
  const [err, setErr] = useState('');
  const set = (p: Partial<typeof f>) => setF({ ...f, ...p });
  const assets = d.account.filter((a) => a.type !== 'loan' && !a.archived);
  const pay = f.method === 'card' ? `card:${f.cardId}` : f.accountId ? `acc:${f.accountId}` : 'cash';
  const commit = () => {
    if (!f.name.trim() || !f.amount) return setErr('名前と金額を入力してください');
    if (f.kind === 'transfer' && (!f.fromAccountId || !f.toAccountId)) return setErr('移動元と移動先を選んでください');
    const ch = save('recurring', { ...f, name: f.name.trim(), category: f.kind === 'transfer' ? 'transfer' : f.category });
    close();
    undoToast(r ? '定期の設定を更新しました' : `${f.name}を登録しました。支払日に自動で記録します`, () => undo([ch]));
  };
  return (
    <>
      <SheetHead title={r ? '定期の支出・収入' : '定期の支出・収入を追加'} />
      <div className="sheet-body">
        <div className="seg-wrap">
          <Seg
            label="種類"
            value={f.kind}
            onChange={(kind) => set({ kind, category: kind === 'income' ? 'salary' : kind === 'transfer' ? 'transfer' : 'housing' })}
            options={[
              { value: 'expense', label: '支出' },
              { value: 'income', label: '収入' },
              { value: 'transfer', label: '積立・振替' },
            ]}
          />
        </div>
        <label className="field">
          <span className="fl">名前</span>
          <input value={f.name} placeholder="例 家賃" onChange={(e) => set({ name: e.target.value })} maxLength={30} />
        </label>
        <label className="field">
          <span className="fl">金額</span>
          <input inputMode="numeric" value={commas(f.amount || '')} placeholder="0" onChange={(e) => set({ amount: parseAmount(e.target.value) })} />
          <span className="suffix">円</span>
        </label>
        <label className="field">
          <span className="fl">毎月の日</span>
          <select value={f.day} onChange={(e) => set({ day: Number(e.target.value) })}>
            {Array.from({ length: 31 }, (_, i) => (
              <option key={i + 1} value={i + 1}>
                {i === 30 ? '月末' : `${i + 1}日`}
              </option>
            ))}
          </select>
        </label>
        {f.kind === 'transfer' ? (
          <>
            <label className="field">
              <span className="fl">移動元</span>
              <select value={f.fromAccountId || ''} onChange={(e) => set({ fromAccountId: e.target.value })}>
                <option value="">選択</option>
                {assets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="fl">移動先</span>
              <select value={f.toAccountId || ''} onChange={(e) => set({ toAccountId: e.target.value })}>
                <option value="">選択</option>
                {assets.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          </>
        ) : (
          <>
            <label className="field">
              <span className="fl">カテゴリー</span>
              <select value={f.category} onChange={(e) => set({ category: e.target.value })}>
                {d.household.categories
                  .filter((c) => c.kind === f.kind && !c.hidden)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </label>
            <label className="field">
              <span className="fl">区分</span>
              <select value={f.scope === 'shared' ? 'shared' : f.owner} onChange={(e) => (e.target.value === 'shared' ? set({ scope: 'shared' }) : set({ scope: 'personal', owner: e.target.value, paidBy: e.target.value }))}>
                <option value="shared">共通</option>
                <option value={me}>自分</option>
                <option value={partner}>{memberName(d.household, partner)}</option>
              </select>
            </label>
            <label className="field">
              <span className="fl">{f.kind === 'income' ? '受け取る人' : '支払う人'}</span>
              <select value={f.paidBy} onChange={(e) => set({ paidBy: e.target.value })}>
                <option value={me}>自分</option>
                <option value={partner}>{memberName(d.household, partner)}</option>
              </select>
            </label>
            <label className="field">
              <span className="fl">支払方法</span>
              <select
                value={pay}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v.startsWith('card:')) set({ method: 'card', cardId: v.slice(5), accountId: undefined });
                  else if (v.startsWith('acc:')) set({ method: 'bank', accountId: v.slice(4), cardId: undefined });
                  else set({ method: 'cash', accountId: undefined, cardId: undefined });
                }}
              >
                <option value="cash">現金</option>
                {assets
                  .filter((a) => a.type === 'bank' || a.type === 'cash')
                  .map((a) => (
                    <option key={a.id} value={`acc:${a.id}`}>
                      {a.name}
                    </option>
                  ))}
                {f.kind === 'expense' &&
                  d.card.map((c) => (
                    <option key={c.id} value={`card:${c.id}`}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </label>
          </>
        )}
        <label className="field">
          <span className="fl">開始する月</span>
          <input type="month" value={f.startMonth} onChange={(e) => e.target.value && set({ startMonth: e.target.value })} />
        </label>
        <label className="field">
          <span className="fl">終了する月</span>
          <input type="month" value={f.endMonth || ''} onChange={(e) => set({ endMonth: e.target.value || undefined })} />
        </label>
        {err && <p className="form-error">{err}</p>}
        <p className="form-note">支払日を過ぎると、その月の明細が自動で作られます。過去の月は開始月までさかのぼって作ります。</p>
      </div>
      <div className="sheet-foot">
        {r && (
          <button
            className="btn danger"
            style={{ flex: 'none' }}
            onClick={() => {
              const ch = remove('recurring', r.id);
              close();
              undoToast(`${r.name}の定期登録を削除しました(作成済みの明細は残ります)`, () => undo([ch]));
            }}
          >
            削除
          </button>
        )}
        <button className="btn primary" onClick={commit}>
          保存
        </button>
      </div>
    </>
  );
}

/* ───────── 夫婦 ───────── */

function Couple({ month }: { month: string }) {
  const d = useData();
  const { me } = useLocal();
  const partner = partnerOf(d.household, me);
  const monthTx = txOfMonth(d.tx, month);
  const flows = memberFlows(monthTx, d.household);
  const sharedTotal = monthTx.filter((t) => t.kind === 'expense' && t.scope === 'shared').reduce((s, t) => s + t.amount, 0);
  const funds = sharedFundIds(d.account, d.card);
  const bal = balances(d.tx, d.settlement, d.household, funds);
  const plan = settlementPlan(bal);
  const monthBal = balances(monthTx, [], d.household, funds);
  const name = (id: string) => (id === me ? '自分' : memberName(d.household, id));
  const advances = monthTx.filter((t) => t.kind === 'expense' && ((t.scope === 'personal' && t.paidBy !== t.owner) || t.scope === 'shared'));
  const settlements = d.settlement.slice().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);
  const cols = [me, partner];
  return (
    <div className="scroll" style={{ paddingBottom: 24 }}>
      <div className="settle" aria-label="精算">
        <span className="label">これまでの精算額(全期間)</span>
        {plan ? (
          <>
            <div className="big num">
              {name(plan.from)} → {name(plan.to)} <span style={{ marginLeft: 4 }}>{yen(plan.amount)}</span>
            </div>
            <button
              className="btn primary"
              onClick={() => {
                const ch = save('settlement', { id: uid(), date: today(), from: plan.from, to: plan.to, amount: plan.amount });
                undoToast('精算を記録しました', () => undo([ch]));
              }}
            >
              精算を記録する
            </button>
          </>
        ) : (
          <div className="big">精算は不要です</div>
        )}
        <span className="label">
          {fmtMonth(month, false)}分だけなら {(() => {
            const p = settlementPlan(monthBal);
            return p ? `${name(p.from)} → ${name(p.to)} ${yen(p.amount)}` : '精算なし';
          })()}
        </span>
      </div>

      <div className="section-h">
        <span>{fmtMonth(month, false)}の内訳</span>
        <span className="num">共通の支出 {yen(sharedTotal)}</span>
      </div>
      <div className="cols2">
        {cols.map((id, i) => (
          <div key={id} style={{ display: 'contents' }}>
            {i === 1 && <span className="divider" />}
            <div style={{ display: 'grid', gap: 2, minWidth: 0 }}>
              <span style={{ fontWeight: 600, fontSize: 15 }}>{name(id)}</span>
              <div className="kv">
                <span className="k">収入</span>
                <span className="v">{yen(flows[id]?.income || 0)}</span>
              </div>
              <div className="kv">
                <span className="k">個人の支出</span>
                <span className="v">{yen(flows[id]?.personal || 0)}</span>
              </div>
              <div className="kv">
                <span className="k">共通の負担分</span>
                <span className="v">{yen(flows[id]?.sharedBurden || 0)}</span>
              </div>
              <div className="kv">
                <span className="k">実際に払った</span>
                <span className="v">{yen(flows[id]?.paid || 0)}</span>
              </div>
              <div className="kv">
                <span className="k">立て替え</span>
                <span className="v">
                  <Yen v={monthBal[id] || 0} sign tone="auto" />
                </span>
              </div>
            </div>
          </div>
        ))}
      </div>
      <p className="form-note">
        共通の支出は既定で {d.household.defaultSplit[me] ?? 50}:{d.household.defaultSplit[partner] ?? 50}(自分:{memberName(d.household, partner)})で分けます。明細ごとに入力画面で変えられます。
      </p>

      <div className="section-h">立て替え・共通払いの明細</div>
      {advances.length === 0 && <p className="form-note">この月はありません</p>}
      {advances.slice(0, 30).map((t) => (
        <button key={t.id} type="button" className="row tap" onClick={() => sheet.open(<EntrySheet tx={t} />, { label: '明細を編集' })}>
          <div className="main">
            <div className="t">{t.memo || categoryName(d.household, t.category)}</div>
            <div className="s">
              {fmtDay(t.date)} · {name(t.paidBy)}が支払い · {t.scope === 'shared' ? `共通 ${(t.split || d.household.defaultSplit)[me] ?? 50}:${(t.split || d.household.defaultSplit)[partner] ?? 50}` : `${name(t.owner)}の分`}
            </div>
          </div>
          <span className="v num">{yen(t.amount)}</span>
        </button>
      ))}
      {settlements.length > 0 && <div className="section-h">精算の記録</div>}
      {settlements.map((s) => (
        <div key={s.id} className="row">
          <div className="main">
            <div className="t">
              {name(s.from)} → {name(s.to)}
            </div>
            <div className="s">{fmtDay(s.date)}</div>
          </div>
          <span className="v num">{yen(s.amount)}</span>
          <button
            className="icon-btn"
            aria-label="この精算の記録を取り消す"
            onClick={() => {
              const ch = remove('settlement', s.id);
              undoToast('精算の記録を削除しました', () => undo([ch]));
            }}
          >
            <Icon name="close" size={18} />
          </button>
        </div>
      ))}
    </div>
  );
}
