import { useMemo, useState } from 'react';
import { fmtDay, fmtMonth, fmtShort, fmtShortY, ymOf, today } from '../domain/dates';
import { accountBalance, ACCOUNT_TYPE_LABEL, ASSET_GROUPS, cardBills, netWorth, netWorthHistory, payMonthOf } from '../domain/ledger';
import { commas, parseAmount, pct, yen } from '../domain/money';
import type { Account, AccountType, Card } from '../domain/types';
import { memberName, partnerOf, remove, save, uid, undo, useData, useLocal } from '../store/app';
import { Lines } from '../ui/charts';
import { Icon } from '../ui/icons';
import { Seg, SheetHead, sheet, undoToast, useSheet, Yen } from '../ui/kit';
import { go, useNav, type AssetsSeg } from '../ui/nav';

const GROUP_COLOR: Record<string, string> = { cash: 'var(--s1-c)', invest: 'var(--s2-c)', other: 'var(--s3-c)' };

export function Assets() {
  const { assets } = useNav();
  return (
    <div className="screen">
      <header className="topbar">
        <h1>資産</h1>
        <button className="link" style={{ paddingRight: 8 }} onClick={() => (assets === 'cards' ? sheet.open(<CardSheet />, { label: 'カードを追加', tall: true }) : sheet.open(<AccountSheet />, { label: '口座を追加', tall: true }))}>
          <Icon name="plus" size={18} />
          {assets === 'cards' ? 'カードを追加' : '口座を追加'}
        </button>
      </header>
      <div className="tabpage">
        <div className="seg-wrap">
          <Seg<AssetsSeg>
            label="表示の切り替え"
            value={assets}
            onChange={(v) => go({ assets: v })}
            options={[
              { value: 'assets', label: '資産・負債' },
              { value: 'cards', label: 'クレジットカード' },
            ]}
          />
        </div>
        {assets === 'assets' ? <AssetList /> : <CardList />}
      </div>
    </div>
  );
}

function AssetList() {
  const d = useData();
  const now = today();
  const nw = useMemo(() => netWorth(d, now), [d, now]);
  const hist = useMemo(() => netWorthHistory(d, 12, now), [d, now]);
  const parts = ASSET_GROUPS.map((g) => ({ ...g, value: nw[g.key] })).filter((g) => g.value > 0);
  const total = parts.reduce((s, g) => s + g.value, 0) || 1;
  const balances = useMemo(() => new Map(d.account.map((a) => [a.id, accountBalance(a, d, now)])), [d, now]);
  const active = d.account.filter((a) => !a.archived);

  return (
    <div className="scroll" style={{ paddingBottom: 24 }}>
      <div className="big-figure">
        <span className="label">純資産</span>
        <span className="hero-value">
          <Yen v={nw.net} tone={nw.net < 0 ? 'neg' : undefined} />
        </span>
      </div>
      <div className="trio" style={{ padding: '8px 16px 0' }}>
        <div>
          <span className="min">総資産</span>
          <span className="v">
            <Yen v={nw.assets} />
          </span>
        </div>
        <div>
          <span className="min">総負債</span>
          <span className="v">
            <Yen v={nw.liabilities} tone={nw.liabilities ? 'neg' : undefined} />
          </span>
        </div>
        <div>
          <span className="min">投資の損益</span>
          <span className="v">
            {nw.principal ? (
              <>
                <Yen v={nw.gain} sign tone="auto" />
              </>
            ) : (
              <span className="muted">—</span>
            )}
          </span>
        </div>
      </div>
      {parts.length > 0 && (
        <>
          <div className="stack" style={{ margin: '12px 16px 0' }} role="img" aria-label={'資産の構成: ' + parts.map((p) => `${p.label} ${pct(p.value / total)}`).join('、')}>
            {parts.map((p) => (
              <i key={p.key} style={{ width: `${(p.value / total) * 100}%`, background: GROUP_COLOR[p.key] }} />
            ))}
          </div>
          <div className="legend-row legend">
            {parts.map((p) => (
              <span key={p.key}>
                <i style={{ background: GROUP_COLOR[p.key] }} />
                {p.label} <span className="num" style={{ color: 'var(--text)' }}>{pct(p.value / total)}</span>
              </span>
            ))}
          </div>
        </>
      )}
      <div className="chart-box">
        <Lines zero={false}
          labels={hist.map((p) => `${Number(p.month.slice(5))}月`)}
          series={[
            { name: '総資産', color: 'var(--s1-c)', values: hist.map((p) => p.assets) },
            { name: '純資産', color: 'var(--s2-c)', values: hist.map((p) => p.net) },
          ]}
          readout={(i) =>
            i < 0 ? (
              <span className="legend">
                <span>
                  <i className="ln" style={{ background: 'var(--s1-c)' }} />
                  総資産
                </span>
                <span>
                  <i className="ln" style={{ background: 'var(--s2-c)' }} />
                  純資産
                </span>
                <span className="muted">月末時点・過去12か月</span>
              </span>
            ) : (
              <>
                <span className="muted">{fmtMonth(hist[i].month)}</span>
                <span>
                  <span className="muted">総資産 </span>
                  <span className="num">{yen(hist[i].assets)}</span>
                </span>
                <span>
                  <span className="muted">純資産 </span>
                  <span className="num">{yen(hist[i].net)}</span>
                </span>
              </>
            )
          }
        />
      </div>

      {active.length === 0 && (
        <div className="onboard">
          <p className="t">口座を登録して総資産を管理</p>
          <p className="label">銀行・現金・NISA・投資信託・株式・ローンを登録し、残高を入力します。カードの引き落としや明細から、次に確認するまでの残高を自動で見積もります。</p>
          <button className="btn primary" onClick={() => sheet.open(<AccountSheet />, { label: '口座を追加', tall: true })}>
            口座を追加
          </button>
        </div>
      )}

      {[...ASSET_GROUPS, { key: 'loan' as const, label: 'ローン', types: ['loan'] as AccountType[] }].map((g) => {
        const list = active.filter((a) => g.types.includes(a.type));
        if (!list.length) return null;
        const sum = list.reduce((s, a) => s + (balances.get(a.id)?.value || 0), 0);
        return (
          <section key={g.key}>
            <div className="section-h">
              <span>{g.label}</span>
              <span className={'num' + (g.key === 'loan' ? ' danger-text' : '')}>{g.key === 'loan' ? '−' : ''}{yen(sum)}</span>
            </div>
            {list.map((a) => {
              const b = balances.get(a.id)!;
              const gain = b.principal !== undefined ? b.value - b.principal : undefined;
              return (
                <button key={a.id} type="button" className="row two tap" onClick={() => sheet.open(<AccountSheet account={a} />, { label: a.name, tall: true })}>
                  <div className="main">
                    <div className="t">{a.name}</div>
                    <div className="s">
                      {ACCOUNT_TYPE_LABEL[a.type]}
                      {a.owner !== 'shared' ? ` · ${memberName(d.household, a.owner)}` : ''} · {b.asOf ? `${fmtShortY(b.asOf)}確認${b.estimated ? '・以降は推定' : ''}` : '残高未入力'}
                    </div>
                  </div>
                  <div className="v">
                    <div className={'num' + (a.type === 'loan' ? ' danger-text' : '')}>{a.type === 'loan' ? '−' : ''}{yen(b.value)}</div>
                    {gain !== undefined && b.principal ? (
                      <div className={'s num ' + (gain >= 0 ? 'accent-text' : 'danger-text')}>
                        {gain >= 0 ? '+' : '−'}
                        {yen(Math.abs(gain))} ({pct(gain / b.principal, 1)})
                      </div>
                    ) : null}
                  </div>
                </button>
              );
            })}
          </section>
        );
      })}
      {nw.cardUnpaid > 0 && (
        <>
          <div className="section-h">
            <span>クレジットカード未払金</span>
            <span className="num danger-text">−{yen(nw.cardUnpaid)}</span>
          </div>
          <button type="button" className="row tap" onClick={() => go({ assets: 'cards' })}>
            <div className="main">
              <div className="s">利用済みで、まだ引き落とされていない額</div>
            </div>
            <Icon name="right" size={18} />
          </button>
        </>
      )}
    </div>
  );
}

/* ───────── 口座 ───────── */

const TYPES: AccountType[] = ['bank', 'cash', 'nisa', 'fund', 'stock_jp', 'stock_us', 'other_asset', 'loan'];

export function AccountSheet({ account }: { account?: Account }) {
  const d = useData();
  const { me } = useLocal();
  const { close } = useSheet();
  const partner = partnerOf(d.household, me);
  const [mode, setMode] = useState<'update' | 'edit'>(account ? 'update' : 'edit');
  const [f, setF] = useState<Omit<Account, 'createdAt' | 'updatedAt'>>(account || { id: uid(), name: '', type: 'bank', owner: 'shared', sort: d.account.length });
  const now = today();
  const bal = account ? accountBalance(account, d, now) : undefined;
  const invest = ['nisa', 'fund', 'stock_jp', 'stock_us'].includes(f.type);
  const [value, setValue] = useState(bal ? String(Math.round(bal.value)) : '');
  const [principal, setPrincipal] = useState(bal?.principal !== undefined ? String(Math.round(bal.principal)) : '');
  const [date, setDate] = useState(now);
  const [err, setErr] = useState('');
  const history = d.valuation.filter((v) => v.accountId === f.id).sort((a, b) => b.date.localeCompare(a.date));

  const record = () => {
    if (value === '') return setErr('残高を入力してください');
    const ch = save('valuation', { id: uid(), accountId: f.id, date, value: parseAmount(value), principal: invest && principal !== '' ? parseAmount(principal) : undefined });
    undoToast(`${f.name}の残高を記録しました`, () => undo([ch]));
    close();
  };
  const commit = () => {
    if (!f.name.trim()) return setErr('名前を入力してください');
    const ch = [save('account', { ...f, name: f.name.trim() })];
    if (!account && value !== '') ch.push(save('valuation', { id: uid(), accountId: f.id, date: now, value: parseAmount(value), principal: invest && principal !== '' ? parseAmount(principal) : undefined }));
    close();
    undoToast(account ? '口座を更新しました' : `${f.name}を追加しました`, () => undo(ch));
  };

  return (
    <>
      <SheetHead title={account ? account.name : '口座を追加'} />
      <div className="sheet-body">
        {account && (
          <div className="seg-wrap">
            <Seg
              label="操作"
              value={mode}
              onChange={setMode}
              options={[
                { value: 'update', label: '残高を記録' },
                { value: 'edit', label: '設定' },
              ]}
            />
          </div>
        )}
        {mode === 'update' && account ? (
          <>
            <p className="form-note" style={{ paddingTop: 0 }}>
              現在の見積もり <span className="num" style={{ color: 'var(--text)' }}>{yen(bal!.value)}</span>
              {bal!.asOf ? `(${fmtDay(bal!.asOf)}に確認${bal!.estimated ? '、以降の入出金を反映' : ''})` : ''}
            </p>
            <label className="field">
              <span className="fl">{f.type === 'loan' ? '残りの借入額' : invest ? '評価額' : '残高'}</span>
              <input inputMode="numeric" enterKeyHint="done" value={commas(value)} onChange={(e) => setValue(e.target.value.replace(/[^\d]/g, ''))} autoFocus={false} />
              <span className="suffix">円</span>
            </label>
            {invest && (
              <label className="field">
                <span className="fl">元本(入金額)</span>
                <input inputMode="numeric" value={commas(principal)} placeholder="任意" onChange={(e) => setPrincipal(e.target.value.replace(/[^\d]/g, ''))} />
                <span className="suffix">円</span>
              </label>
            )}
            <label className="field">
              <span className="fl">確認した日</span>
              <input type="date" value={date} max={now} onChange={(e) => e.target.value && setDate(e.target.value)} />
            </label>
            {err && <p className="form-error">{err}</p>}
            {history.length > 0 && <div className="section-h">記録の履歴</div>}
            {history.slice(0, 24).map((v) => (
              <div key={v.id} className="row">
                <div className="main">
                  <div className="t num">{fmtDay(v.date)}</div>
                  {v.principal !== undefined && <div className="s num">元本 {yen(v.principal)}</div>}
                </div>
                <span className="v num">{yen(v.value)}</span>
                <button
                  className="icon-btn"
                  aria-label="この記録を削除"
                  onClick={() => {
                    const ch = remove('valuation', v.id);
                    undoToast('残高の記録を削除しました', () => undo([ch]));
                  }}
                >
                  <Icon name="close" size={18} />
                </button>
              </div>
            ))}
          </>
        ) : (
          <>
            <label className="field">
              <span className="fl">名前</span>
              <input value={f.name} placeholder="例 三井住友 普通" onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={30} />
            </label>
            <label className="field">
              <span className="fl">種類</span>
              <select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value as AccountType })}>
                {TYPES.map((t) => (
                  <option key={t} value={t}>
                    {ACCOUNT_TYPE_LABEL[t]}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="fl">名義</span>
              <select value={f.owner} onChange={(e) => setF({ ...f, owner: e.target.value })}>
                <option value="shared">共通</option>
                <option value={me}>自分</option>
                <option value={partner}>{memberName(d.household, partner)}</option>
              </select>
            </label>
            {(f.type === 'bank' || f.type === 'other_asset') && (
              <div className="field">
                <span className="fl">貯蓄用の口座</span>
                <span style={{ flex: 1 }} />
                <button type="button" role="switch" aria-checked={!!f.savings} aria-label="貯蓄用の口座" className="switch" onClick={() => setF({ ...f, savings: !f.savings })} />
              </div>
            )}
            {!account && (
              <>
                <label className="field">
                  <span className="fl">{f.type === 'loan' ? '残りの借入額' : invest ? '今の評価額' : '今の残高'}</span>
                  <input inputMode="numeric" value={commas(value)} placeholder="あとで入力できます" onChange={(e) => setValue(e.target.value.replace(/[^\d]/g, ''))} />
                  <span className="suffix">円</span>
                </label>
                {invest && (
                  <label className="field">
                    <span className="fl">元本(入金額)</span>
                    <input inputMode="numeric" value={commas(principal)} placeholder="任意" onChange={(e) => setPrincipal(e.target.value.replace(/[^\d]/g, ''))} />
                    <span className="suffix">円</span>
                  </label>
                )}
              </>
            )}
            {err && <p className="form-error">{err}</p>}
            <p className="form-note">貯蓄用の口座と投資の口座への振替は「今月の貯蓄額」に数えます。金融機関との自動連携は今後の拡張に対応できる構造にしています(現在は手入力)。</p>
          </>
        )}
      </div>
      <div className="sheet-foot">
        {account && mode === 'edit' && (
          <button
            className="btn danger"
            style={{ flex: 'none' }}
            onClick={() => {
              const ch = save('account', { ...account, archived: true });
              close();
              undoToast(`${account.name}を非表示にしました`, () => undo([ch]));
            }}
          >
            非表示
          </button>
        )}
        <button className="btn primary" onClick={mode === 'update' && account ? record : commit}>
          {mode === 'update' && account ? '残高を記録' : account ? '保存' : '追加'}
        </button>
      </div>
    </>
  );
}

/* ───────── カード ───────── */

function CardList() {
  const d = useData();
  const { me } = useLocal();
  const now = today();
  const cards = d.card.filter((c) => !c.archived);
  const info = useMemo(
    () =>
      cards.map((c) => {
        const bills = cardBills(c, d.tx, d.statement, d.household);
        const next = bills.find((b) => b.payDate >= now);
        const curPm = payMonthOf(c, now);
        const current = bills.find((b) => b.payMonth === curPm);
        return { c, next, current, bills };
      }),
    [cards, d, now],
  );
  const due = info.reduce((s, x) => s + (x.next?.amount || 0), 0);
  const monthUse = d.tx.filter((t) => t.method === 'card' && t.kind === 'expense' && ymOf(t.date) === ymOf(now)).reduce((s, t) => s + t.amount, 0);
  if (!cards.length)
    return (
      <div className="scroll">
        <div className="onboard">
          <p className="t">カードを登録して引き落としを管理</p>
          <p className="label">締め日と支払日を登録すると、カードで記録した支出から請求額と引き落とし日を自動で計算します。支出は使った日に計上し、口座からの引き落としは振替として扱うので二重に数えません。</p>
          <button className="btn primary" onClick={() => sheet.open(<CardSheet />, { label: 'カードを追加', tall: true })}>
            カードを追加
          </button>
        </div>
      </div>
    );
  return (
    <div className="scroll" style={{ paddingBottom: 24 }}>
      <div className="trio" style={{ padding: '0 16px', gridTemplateColumns: '1fr 1fr' }}>
        <div>
          <span className="min">次回の引き落とし合計</span>
          <span className="v" style={{ fontSize: 17, fontWeight: 600 }}>
            <Yen v={due} />
          </span>
        </div>
        <div>
          <span className="min">今月のカード利用額</span>
          <span className="v" style={{ fontSize: 17, fontWeight: 600 }}>
            <Yen v={monthUse} />
          </span>
        </div>
      </div>
      <div className="section-h">カード</div>
      {info.map(({ c, next, current }) => (
        <button key={c.id} type="button" className="row two tap" onClick={() => sheet.open(<CardSheet card={c} />, { label: c.name, tall: true })}>
          <div className="main">
            <div className="t">
              {c.name}
              {c.owner !== 'shared' && <span className="label"> · {c.owner === me ? '自分' : memberName(d.household, c.owner)}</span>}
            </div>
            <div className="s">
              {next ? `${fmtShort(next.payDate)}に引き落とし` : '引き落とし予定なし'} · 締め{c.closingDay >= 31 ? '月末' : c.closingDay + '日'}
              {current && current !== next ? ` · 次の締めまで ${yen(current.amount)}` : ''}
            </div>
          </div>
          <div className="v">
            <div className="num">{next ? yen(next.amount) : '—'}</div>
            {next && <div className="s">{next.confirmed !== undefined ? '確定' : '推定'}</div>}
          </div>
        </button>
      ))}
    </div>
  );
}

export function CardSheet({ card }: { card?: Card }) {
  const d = useData();
  const { me } = useLocal();
  const { close } = useSheet();
  const partner = partnerOf(d.household, me);
  const [mode, setMode] = useState<'bills' | 'edit'>(card ? 'bills' : 'edit');
  const [f, setF] = useState<Omit<Card, 'createdAt' | 'updatedAt'>>(card || { id: uid(), name: '', owner: 'shared', closingDay: 15, payDay: 10, payMonthOffset: 1, sort: d.card.length });
  const [err, setErr] = useState('');
  const [confirming, setConfirming] = useState<string | null>(null);
  const [amount, setAmount] = useState('');
  const now = today();
  const bills = card ? cardBills(card, d.tx, d.statement, d.household).slice(-8).reverse() : [];
  const banks = d.account.filter((a) => a.type === 'bank' && !a.archived);
  const name = (id: string) => (id === me ? '自分' : memberName(d.household, id));

  const commit = () => {
    if (!f.name.trim()) return setErr('名前を入力してください');
    const ch = save('card', { ...f, name: f.name.trim() });
    close();
    undoToast(card ? 'カードを更新しました' : `${f.name}を追加しました`, () => undo([ch]));
  };

  return (
    <>
      <SheetHead title={card ? card.name : 'カードを追加'} />
      <div className="sheet-body">
        {card && (
          <div className="seg-wrap">
            <Seg
              label="表示"
              value={mode}
              onChange={setMode}
              options={[
                { value: 'bills', label: '請求' },
                { value: 'edit', label: '設定' },
              ]}
            />
          </div>
        )}
        {mode === 'bills' && card ? (
          <>
            {bills.length === 0 && <p className="form-note">このカードで記録した支出はまだありません。入力画面の支払方法でカードを選ぶと、ここに請求が表示されます。</p>}
            {bills.map((b) => {
              const parts = Object.entries(b.byMember).filter(([, v]) => v);
              const tot = parts.reduce((s, [, v]) => s + v, 0) || 1;
              return (
                <div key={b.payMonth} className="row two" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 4, alignContent: 'center', padding: '8px 16px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <span>
                      {fmtDay(b.payDate)}
                      {b.payDate < now ? ' 引落済' : ''}
                    </span>
                    <span className="num" style={{ fontWeight: 600 }}>
                      {yen(b.amount)}
                    </span>
                  </div>
                  <div className="goal-sub">
                    <span>
                      {fmtShort(b.from)}〜{fmtShort(b.to)}の利用 · {b.count}件{b.confirmed !== undefined ? ` · 確定(推定 ${yen(b.estimated)})` : ' · 推定'}
                    </span>
                    <button
                      className="link"
                      style={{ margin: '-10px 0' }}
                      onClick={() => {
                        setConfirming(b.payMonth);
                        setAmount(String(b.confirmed ?? b.estimated));
                      }}
                    >
                      確定額を入力
                    </button>
                  </div>
                  {parts.length > 1 && (
                    <div className="goal-sub">
                      <span>
                        負担 {parts.map(([id, v]) => `${name(id)} ${pct(v / tot)} ${yen(v)}`).join(' · ')}
                      </span>
                    </div>
                  )}
                  {confirming === b.payMonth && (
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <input className="input-box" inputMode="numeric" value={commas(amount)} onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ''))} aria-label="確定した請求額" />
                      <button
                        className="btn primary"
                        onClick={() => {
                          const existing = d.statement.find((s) => s.cardId === card.id && s.payMonth === b.payMonth);
                          const ch = save('statement', { id: existing?.id || uid(), cardId: card.id, payMonth: b.payMonth, amount: parseAmount(amount) });
                          setConfirming(null);
                          undoToast('請求額を確定しました', () => undo([ch]));
                        }}
                      >
                        確定
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </>
        ) : (
          <>
            <label className="field">
              <span className="fl">名前</span>
              <input value={f.name} placeholder="例 楽天カード" onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={30} />
            </label>
            <label className="field">
              <span className="fl">名義</span>
              <select value={f.owner} onChange={(e) => setF({ ...f, owner: e.target.value })}>
                <option value="shared">家族カード・共通</option>
                <option value={me}>自分</option>
                <option value={partner}>{memberName(d.household, partner)}</option>
              </select>
            </label>
            <label className="field">
              <span className="fl">締め日</span>
              <select value={f.closingDay} onChange={(e) => setF({ ...f, closingDay: Number(e.target.value) })}>
                {Array.from({ length: 31 }, (_, i) => (
                  <option key={i} value={i + 1}>
                    {i === 30 ? '月末' : `${i + 1}日`}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="fl">支払日</span>
              <select value={`${f.payMonthOffset}:${f.payDay}`} onChange={(e) => {
                const [o, day] = e.target.value.split(':').map(Number);
                setF({ ...f, payMonthOffset: o, payDay: day });
              }}>
                {[1, 2].flatMap((o) =>
                  Array.from({ length: 31 }, (_, i) => (
                    <option key={`${o}:${i + 1}`} value={`${o}:${i + 1}`}>
                      {o === 1 ? '翌月' : '翌々月'}
                      {i === 30 ? '末日' : `${i + 1}日`}
                    </option>
                  )),
                )}
              </select>
            </label>
            <label className="field">
              <span className="fl">引き落とし口座</span>
              <select value={f.accountId || ''} onChange={(e) => setF({ ...f, accountId: e.target.value || undefined })}>
                <option value="">未設定</option>
                {banks.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
            {err && <p className="form-error">{err}</p>}
            <p className="form-note">引き落とし口座を設定すると、支払日にその口座の残高見積もりから請求額を差し引きます(支出には数えません)。土日祝による引き落とし日のずれは反映しません。</p>
          </>
        )}
      </div>
      {mode === 'edit' && (
        <div className="sheet-foot">
          {card && (
            <button
              className="btn danger"
              style={{ flex: 'none' }}
              onClick={() => {
                const ch = save('card', { ...card, archived: true });
                close();
                undoToast(`${card.name}を非表示にしました`, () => undo([ch]));
              }}
            >
              非表示
            </button>
          )}
          <button className="btn primary" onClick={commit}>
            {card ? '保存' : '追加'}
          </button>
        </div>
      )}
    </>
  );
}

