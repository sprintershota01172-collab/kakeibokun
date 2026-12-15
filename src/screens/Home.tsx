import { useMemo } from 'react';
import { addDays, addMonths, fmtMonth, fmtShort, monthRange, thisMonth, today } from '../domain/dates';
import { balances, budgetPace, byCategory, cardBills, monthSummary, netWorth, netWorthHistory, settlementPlan, sharedFundIds } from '../domain/ledger';
import { pct, yen } from '../domain/money';
import { scheduledExpense } from '../domain/recurring';
import { memberName, useData, useLocal } from '../store/app';
import { setLocal } from '../store/local';
import { BarRows, Columns, Lines, PaceChart } from '../ui/charts';
import { Icon } from '../ui/icons';
import { Pager, sheet, Yen } from '../ui/kit';
import { go, useNav } from '../ui/nav';
import { EntrySheet } from './EntrySheet';
import { SettingsSheet } from './Settings';
import { BudgetSheet } from './Ledger';
import { SyncPill } from './SyncPill';

const CHARTS = ['収支', 'カテゴリー', '資産', '貯蓄'];

export function Home() {
  const d = useData();
  const { month } = useNav();
  const local = useLocal();
  const cur = thisMonth();
  const isCur = month === cur;
  const now = today();

  const s = useMemo(() => monthSummary(d, month), [d, month]);
  const pace = useMemo(() => budgetPace(d, month, now, isCur ? scheduledExpense(d.recurring, now) : 0), [d, month, now, isCur]);
  const nw = useMemo(() => netWorth(d, isCur ? now : `${month}-31`), [d, month, now, isCur]);
  const cats = useMemo(() => byCategory(d, month), [d, month]);

  const months6 = monthRange(addMonths(month, -5), month);
  const flows = useMemo(() => months6.map((m) => monthSummary(d, m)), [d, month]); // eslint-disable-line react-hooks/exhaustive-deps
  const months12 = monthRange(addMonths(month, -11), month);
  const nets12 = useMemo(() => months12.map((m) => monthSummary(d, m).net), [d, month]); // eslint-disable-line react-hooks/exhaustive-deps
  const history = useMemo(() => netWorthHistory(d, 12, isCur ? now : `${month}-31`), [d, month, now, isCur]);

  // 資産の見込み: 直近3か月の平均収支を積み上げる(点線)
  const forecast = useMemo(() => {
    const avg = [1, 2, 3].map((i) => monthSummary(d, addMonths(cur, -i)).net).reduce((a, b) => a + b, 0) / 3;
    const last = history[history.length - 1]?.net ?? 0;
    return [1, 2, 3, 4, 5, 6].map((i) => last + avg * i);
  }, [d, cur, history]);

  const notice = useNotice();
  const page = Math.min(local.homeChart ?? 0, CHARTS.length - 1);
  const label = isCur ? '今月' : fmtMonth(month, false);
  const over = pace.budget > 0 && pace.spent > pace.budget;

  return (
    <div className="screen">
      <header className="topbar">
        <button className="icon-btn" onClick={() => go({ month: addMonths(month, -1) })} aria-label="前の月" style={{ marginLeft: -12 }}>
          <Icon name="left" size={20} />
        </button>
        <span className="month-btn num">{fmtMonth(month)}</span>
        <button className="icon-btn" onClick={() => go({ month: addMonths(month, 1) })} aria-label="次の月" disabled={isCur}>
          <Icon name="right" size={20} />
        </button>
        <span className="spacer" />
        <SyncPill />
        <button className="icon-btn" aria-label="設定" onClick={() => sheet.open(<SettingsSheet />, { label: '設定', tall: true })}>
          <Icon name="gear" />
        </button>
      </header>

      <div className="home">
        <section className="hero" aria-label={`${label}の収支`}>
          <div className="hero-top">
            <span className="label">{label}の収支</span>
            <span className="label">
              貯蓄率 <span className="num" style={{ color: 'var(--text)', fontWeight: 500 }}>{isNaN(s.savingsRate) ? '—' : pct(s.savingsRate)}</span>
            </span>
          </div>
          <div className="hero-value">
            <Yen v={s.net} sign tone={s.net < 0 ? 'neg' : undefined} />
          </div>
          <div className="trio">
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
              <span className="min">貯蓄・投資へ</span>
              <span className="v">
                <Yen v={s.saved} />
              </span>
            </div>
          </div>
        </section>

        <section className="pace" aria-label="予算の消化">
          {pace.budget > 0 ? (
            <div className="pace-head">
              <span className="label">予算の</span>
              <span className={'big num' + (over ? ' danger-text' : '')}>{pct(pace.ratio)}</span>
              <span className="spacer" style={{ flex: 1 }} />
              <span className="label num" style={{ whiteSpace: 'nowrap' }}>
                {pace.remaining >= 0 ? (
                  <>
                    残り <span style={{ color: 'var(--text)' }}>{yen(pace.remaining)}</span>
                    {isCur && pace.daysLeft > 0 && (
                      <>
                        {' '}
                        · 1日 <span style={{ color: 'var(--text)' }}>{yen(pace.perDay)}</span>
                      </>
                    )}
                  </>
                ) : (
                  <span className="danger-text">{yen(-pace.remaining)} 超過</span>
                )}
              </span>
            </div>
          ) : (
            <div className="pace-head">
              <span className="label">予算は未設定です</span>
              <span className="spacer" style={{ flex: 1 }} />
              <button className="link" style={{ margin: '-10px 0' }} onClick={() => sheet.open(<BudgetSheet month={month} />, { label: '予算' })}>
                予算を決める
              </button>
            </div>
          )}
          <div className="pace-chart">
            {pace.spent > 0 || pace.budget > 0 ? (
              <PaceChart cumulative={pace.cumulative} dayIndex={pace.dayIndex} budget={pace.budget} forecast={pace.forecast} />
            ) : (
              <p className="chart-empty">支出を記録すると、月末の見込みが出ます</p>
            )}
          </div>
        </section>

        <button className="trio" style={{ padding: '0 16px', textAlign: 'left' }} onClick={() => go({ tab: 'assets', assets: 'assets' })} aria-label="資産を見る">
          <div>
            <span className="min">総資産</span>
            <span className="v">
              <Yen v={nw.assets} />
            </span>
          </div>
          <div>
            <span className="min">現金・預金</span>
            <span className="v">
              <Yen v={nw.cash} />
            </span>
          </div>
          <div>
            <span className="min">投資</span>
            <span className="v">
              <Yen v={nw.invest} />
            </span>
          </div>
        </button>

        <section className="home-charts" aria-label="グラフ">
          <div className="chart-tabs" role="group" aria-label="グラフの切り替え">
            {CHARTS.map((c, i) => (
              <button key={c} type="button" aria-pressed={page === i} onClick={() => setLocal({ homeChart: i })}>
                {c}
              </button>
            ))}
          </div>
          <Pager index={page} onChange={(i) => setLocal({ homeChart: i })}>
            <div className="chart-page" style={{ gridTemplateRows: 'minmax(0,1fr)' }}>
              {!d.tx.length ? <p className="chart-empty">記録すると、月ごとの収入と支出を比べられます</p> : <Columns
                labels={months6.map((m) => `${Number(m.slice(5))}月`)}
                series={[
                  { name: '収入', color: 'var(--s1-c)', values: flows.map((f) => f.income) },
                  { name: '支出', color: 'var(--neutral-c)', values: flows.map((f) => f.expense) },
                ]}
                readoutLabel={(i) => (
                  <>
                    <span className="muted">{Number(months6[i].slice(5))}月</span>
                    <span className="legend">
                      <span>
                        <i style={{ background: 'var(--s1-c)' }} />
                        収入 <span className="num" style={{ color: 'var(--text)', fontSize: 13 }}>{yen(flows[i].income)}</span>
                      </span>
                      <span>
                        <i style={{ background: 'var(--neutral-c)' }} />
                        支出 <span className="num" style={{ color: 'var(--text)', fontSize: 13 }}>{yen(flows[i].expense)}</span>
                      </span>
                    </span>
                  </>
                )}
              />}
            </div>
            <div className="chart-page" style={{ gridTemplateRows: 'minmax(0,1fr)', overflow: 'hidden' }}>
              {!s.expense ? <p className="chart-empty">この月の支出はまだありません</p> : <BarRows rows={cats} total={s.expense || 1} onPick={(id) => go({ tab: 'ledger', ledger: 'analysis', focusCategory: id === '_rest' ? undefined : id })} max={5} />}
            </div>
            <div className="chart-page" style={{ gridTemplateRows: 'minmax(0,1fr)' }}>
              {!d.account.length ? <p className="chart-empty">資産タブで口座を登録すると、資産の推移が出ます</p> : <Lines zero={false}
                labels={[...history.map((p) => `${Number(p.month.slice(5))}月`), ...[1, 2, 3, 4, 5, 6].map((i) => `${Number(addMonths(month, i).slice(5))}月`)]}
                series={[{ name: '純資産', color: 'var(--accent)', values: [...history.map((p) => p.net), ...(isCur ? forecast : [])], forecastFrom: history.length - 1 }]}
                xTicks={[0, history.length - 1, history.length + (isCur ? 5 : -1)].filter((i) => i >= 0)}
                readout={(i) =>
                  i < 0 ? (
                    <>
                      <span className="muted">純資産</span>
                      <span className="num">{yen(nw.net)}</span>
                      <span className="legend">
                        <span>
                          <i className="ln" style={{ background: 'var(--accent)' }} />
                          実績
                        </span>
                        <span style={{ color: 'var(--accent)' }}>
                          <i className="dash" />
                          <span className="muted">見込み</span>
                        </span>
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="muted">{i < history.length ? fmtMonth(history[i].month) : fmtMonth(addMonths(month, i - history.length + 1)) + '(見込み)'}</span>
                      <span className="num">{yen(i < history.length ? history[i].net : forecast[i - history.length])}</span>
                    </>
                  )
                }
              />}
            </div>
            <div className="chart-page" style={{ gridTemplateRows: 'minmax(0,1fr)' }}>
              {!d.tx.length ? <p className="chart-empty">毎月いくら残せたかがここに出ます</p> : <Columns
                labels={months12.map((m) => `${Number(m.slice(5))}`)}
                series={[{ name: '収支', color: 'var(--s1-c)', values: nets12 }]}
                readoutLabel={(i) => (
                  <>
                    <span className="muted">{fmtMonth(months12[i])}の収支</span>
                    <span className="num">{yen(nets12[i], { sign: true })}</span>
                    <span className="muted">12か月計</span>
                    <span className="num">{yen(nets12.reduce((a, b) => a + b, 0), { sign: true })}</span>
                  </>
                )}
              />}
            </div>
          </Pager>
        </section>

        {notice && (
          <button className={'notice' + (notice.warn ? ' warn' : '')} onClick={notice.run}>
            <Icon name={notice.icon} size={20} />
            <span className="msg">{notice.text}</span>
            <Icon name="right" size={18} />
          </button>
        )}
      </div>
    </div>
  );
}

/** ホーム下部の「知らせ」。最も大事な1つだけ出す */
function useNotice(): { text: string; icon: 'alert' | 'card' | 'user' | 'plus' | 'info'; warn?: boolean; run: () => void } | null {
  const d = useData();
  const { me } = useLocal();
  const now = today();
  return useMemo(() => {
    const ym = thisMonth();
    const pace = budgetPace(d, ym, now);
    if (pace.budget && pace.spent > pace.budget) {
      return { text: `今月の予算を ${yen(pace.spent - pace.budget)} 超えています`, icon: 'alert', warn: true, run: () => go({ tab: 'ledger', ledger: 'budget', month: ym }) };
    }
    const soon = d.card
      .filter((c) => !c.archived)
      .flatMap((c) => cardBills(c, d.tx, d.statement, d.household).map((b) => ({ ...b, name: c.name })))
      .filter((b) => b.payDate >= now && b.payDate <= addDays(now, 7) && b.amount > 0)
      .sort((a, b) => a.payDate.localeCompare(b.payDate))[0];
    if (soon) return { text: `${fmtShort(soon.payDate)} ${soon.name}の引き落とし ${yen(soon.amount)}`, icon: 'card', run: () => go({ tab: 'assets', assets: 'cards' }) };
    const plan = settlementPlan(balances(d.tx, d.settlement, d.household, sharedFundIds(d.account, d.card)));
    if (plan && plan.amount >= 1) {
      const who = (id: string) => (id === me ? '自分' : memberName(d.household, id));
      return { text: `精算: ${who(plan.from)} → ${who(plan.to)} ${yen(plan.amount)}`, icon: 'user', run: () => go({ tab: 'ledger', ledger: 'couple' }) };
    }
    if (!d.tx.length) return { text: '最初の支出を記録しましょう', icon: 'plus', run: () => sheet.open(<EntrySheet />, { label: '入力' }) };
    if (!d.account.length) return { text: '口座を登録すると総資産が分かります', icon: 'info', run: () => go({ tab: 'assets', assets: 'assets' }) };
    return null;
  }, [d, me, now]);
}
