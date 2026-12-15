/**
 * 入力シート。最多操作なので、金額 → カテゴリー → 保存 の最短2タップを守る。
 * 支払方法・共有区分・払った人は前回の値で埋まっている。キーボードは出さず独自のテンキーを使う。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { classify, normalizeKey, rankCategories, TRANSFER_CATEGORY } from '../domain/categories';
import { addDays, fmtShort, today, ymOf } from '../domain/dates';
import { budgetFor, sharedFundIds } from '../domain/ledger';
import { num, yen } from '../domain/money';
import type { PayMethod, Scope, Split, Tx, TxKind } from '../domain/types';
import { memberName, partnerOf, remove, save, store, uid, undo, updateHousehold, useData, useLocal } from '../store/app';
import { getLocal, setLocal, type LastEntry } from '../store/local';
import { Icon } from '../ui/icons';
import { Seg, toast, undoToast, useSheet } from '../ui/kit';

interface Props {
  tx?: Tx;
  preset?: Partial<Tx>;
}

interface Form {
  kind: TxKind;
  amount: string;
  category: string;
  scope: Scope;
  owner: string;
  paidBy: string;
  split?: Split;
  method: PayMethod;
  accountId?: string;
  cardId?: string;
  fromAccountId?: string;
  toAccountId?: string;
  date: string;
  memo: string;
  private?: boolean;
}

const DRAFT_TTL = 30 * 60 * 1000;

/** 前回の入力がないとき(初回や別の端末)は、直近90日で一番多い支払方法を使う */
function frequentMethod(list: Tx[], kind: TxKind): Pick<Form, 'method' | 'accountId' | 'cardId'> {
  const since = addDays(today(), -90);
  const count = new Map<string, { n: number; v: Pick<Form, 'method' | 'accountId' | 'cardId'> }>();
  for (const t of list) {
    if (t.kind !== kind || t.date < since) continue;
    const k = `${t.method}|${t.accountId || ''}|${t.cardId || ''}`;
    const c = count.get(k) || { n: 0, v: { method: t.method, accountId: t.accountId, cardId: t.cardId } };
    c.n++;
    count.set(k, c);
  }
  let best: { n: number; v: Pick<Form, 'method' | 'accountId' | 'cardId'> } | undefined;
  for (const c of count.values()) if (!best || c.n > best.n) best = c;
  return best?.v || { method: 'cash' };
}

export function EntrySheet({ tx, preset }: Props) {
  const d = useData();
  const local = useLocal();
  const me = local.me;
  const partner = partnerOf(d.household, me);
  const { close } = useSheet();
  const editing = !!tx;

  const initial = useMemo<Form>(() => {
    if (tx) {
      return { ...tx, amount: String(tx.amount), memo: tx.memo || '' };
    }
    const draft = getLocal().draft;
    if (draft && Date.now() - draft.at < DRAFT_TTL && !preset) return draft.value as Form;
    const last: Partial<LastEntry> = getLocal().last || {};
    const kind: TxKind = preset?.kind || last.kind || 'expense';
    return {
      kind,
      amount: '',
      category: kind === 'transfer' ? TRANSFER_CATEGORY : last.kind === kind && last.category ? last.category : kind === 'income' ? 'salary' : 'food',
      scope: last.scope || 'shared',
      owner: me,
      paidBy: me,
      ...(last.method ? { method: last.method, accountId: last.accountId, cardId: last.cardId } : frequentMethod(d.tx, kind)),
      fromAccountId: last.fromAccountId,
      toAccountId: last.toAccountId,
      date: today(),
      memo: '',
      ...(preset as Partial<Form>),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [f, setF] = useState<Form>(initial);
  const [panel, setPanel] = useState<'none' | 'date' | 'split' | 'cats'>('none');
  const [memoFocus, setMemoFocus] = useState(false);
  const [ocr, setOcr] = useState<string | null>(null);
  const [error, setError] = useState('');
  const touchedCat = useRef(editing);
  const fileRef = useRef<HTMLInputElement>(null);
  const set = (p: Partial<Form>) => {
    setError('');
    setF((cur) => ({ ...cur, ...p }));
  };

  // 入力途中の自動保存(新規のみ)
  useEffect(() => {
    if (editing) return;
    if (!f.amount && !f.memo) {
      if (getLocal().draft) setLocal({ draft: undefined });
      return;
    }
    const t = setTimeout(() => setLocal({ draft: { at: Date.now(), value: f } }), 300);
    return () => clearTimeout(t);
  }, [f, editing]);

  const since = addDays(today(), -90);
  const cats = useMemo(() => (f.kind === 'transfer' ? [] : rankCategories(d.household.categories, d.tx, f.kind, since)), [d.household.categories, d.tx, f.kind, since]);
  const top = cats.slice(0, 7);
  const showCats = top.some((c) => c.id === f.category) ? top : [...top.slice(0, 6), ...cats.filter((c) => c.id === f.category)];

  const assets = d.account.filter((a) => !a.archived && a.type !== 'loan');
  const banks = assets.filter((a) => a.type === 'bank' || a.type === 'cash');
  const cards = d.card.filter((c) => !c.archived);

  const amount = Number(f.amount || 0);
  const last = getLocal().last;

  const key = (k: string) => {
    setError('');
    setF((cur) => {
      if (k === 'del') return { ...cur, amount: cur.amount.slice(0, -1) };
      const next = (cur.amount === '0' ? '' : cur.amount) + k;
      if (next.replace(/^0+/, '').length > 10) return cur;
      return { ...cur, amount: next.replace(/^0+(?=\d)/, '') };
    });
  };

  const onMemo = (memo: string) => {
    const p: Partial<Form> = { memo };
    if (!touchedCat.current && f.kind !== 'transfer') {
      const c = classify(memo, d.household, f.kind === 'income' ? 'income' : 'expense');
      if (c) p.category = c;
    }
    set(p);
  };

  const setKind = (kind: TxKind) => {
    if (kind === f.kind) return;
    const p: Partial<Form> = { kind };
    if (kind === 'transfer') {
      p.category = TRANSFER_CATEGORY;
      p.fromAccountId = f.fromAccountId || banks[0]?.id;
      p.toAccountId = f.toAccountId || assets.find((a) => a.id !== p.fromAccountId)?.id;
    } else {
      const ranked = rankCategories(d.household.categories, d.tx, kind, since);
      p.category = ranked[0]?.id || (kind === 'income' ? 'salary' : 'food');
      if (kind === 'income' && f.method === 'card') p.method = 'bank';
    }
    touchedCat.current = false;
    set(p);
    setPanel('none');
  };

  const methodValue = f.method === 'card' ? `card:${f.cardId}` : f.method === 'bank' || (f.method === 'cash' && f.accountId) ? `acc:${f.accountId}` : f.method;
  const pickMethod = (v: string) => {
    if (v.startsWith('card:')) set({ method: 'card', cardId: v.slice(5), accountId: undefined });
    else if (v.startsWith('acc:')) {
      const a = d.account.find((x) => x.id === v.slice(4));
      set({ method: a?.type === 'cash' ? 'cash' : 'bank', accountId: a?.id, cardId: undefined });
    } else set({ method: v as PayMethod, accountId: undefined, cardId: undefined });
  };

  const funds = useMemo(() => sharedFundIds(d.account, d.card), [d.account, d.card]);
  const methodRow = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // 選ばれている支払方法が横スクロールの外に隠れないように
    const el = methodRow.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    const row = methodRow.current;
    if (el && row && el.offsetLeft + el.offsetWidth > row.clientWidth) row.scrollLeft = el.offsetLeft - 16;
  }, [f.kind]);
  const fromShared = f.scope === 'shared' && ((!!f.accountId && funds.has(f.accountId)) || (f.method === 'card' && !!f.cardId && funds.has(f.cardId)));
  // よく使う支払方法を先頭に(直近90日の回数順。同数なら カード → 現金 → 口座)
  const methods = useMemo(() => {
    const list: { value: string; label: string }[] = [
      ...(f.kind === 'expense' ? cards.map((c) => ({ value: `card:${c.id}`, label: c.name })) : []),
      { value: 'cash', label: '現金' },
      ...banks.map((a) => ({ value: `acc:${a.id}`, label: a.name })),
    ];
    const since = addDays(today(), -90);
    const count: Record<string, number> = {};
    for (const t of d.tx) {
      if (t.kind !== f.kind || t.date < since) continue;
      const k = t.method === 'card' ? `card:${t.cardId}` : t.accountId ? `acc:${t.accountId}` : t.method;
      count[k] = (count[k] || 0) + 1;
    }
    return list.map((m, i) => ({ m, i, n: count[m.value] || 0 })).sort((a, b) => b.n - a.n || a.i - b.i).map((x) => x.m);
  }, [d.tx, cards, banks, f.kind]);

  const commit = () => {
    if (!amount) {
      setError('金額を入力してください');
      return;
    }
    if (f.kind === 'transfer' && (!f.fromAccountId || !f.toAccountId || f.fromAccountId === f.toAccountId)) {
      setError('移動元と移動先の口座を選んでください');
      return;
    }
    const base: Omit<Tx, 'createdAt' | 'updatedAt'> = {
      ...(tx || {}),
      id: tx?.id || uid(),
      kind: f.kind,
      date: f.date,
      amount,
      category: f.kind === 'transfer' ? TRANSFER_CATEGORY : f.category,
      memo: f.memo.trim() || undefined,
      scope: f.kind === 'transfer' ? 'shared' : f.scope,
      owner: f.scope === 'personal' ? f.owner : me,
      paidBy: f.paidBy,
      split: f.scope === 'shared' ? f.split : undefined,
      method: f.kind === 'transfer' ? 'bank' : f.method,
      accountId: f.kind === 'transfer' ? undefined : f.accountId,
      cardId: f.kind === 'transfer' || f.method !== 'card' ? undefined : f.cardId,
      fromAccountId: f.kind === 'transfer' ? f.fromAccountId : undefined,
      toAccountId: f.kind === 'transfer' ? f.toAccountId : undefined,
      private: f.private || undefined,
    };
    const changes = [save('tx', base)];
    // 自動分類の学習
    if (base.memo && f.kind !== 'transfer') {
      const k = normalizeKey(base.memo);
      if (k && d.household.learned[k] !== base.category) {
        const learned = { ...d.household.learned, [k]: base.category };
        const keys = Object.keys(learned);
        if (keys.length > 600) delete learned[keys[0]];
        updateHousehold({ learned });
      }
    }
    setLocal({
      draft: undefined,
      last: { kind: f.kind, category: base.category, method: base.method, accountId: base.accountId, cardId: base.cardId, scope: base.scope, paidBy: base.paidBy, memo: base.memo, amount, fromAccountId: base.fromAccountId, toAccountId: base.toAccountId },
    });
    close();
    const label = f.kind === 'transfer' ? '振替' : d.household.categories.find((c) => c.id === base.category)?.name || '';
    const alert = f.kind === 'expense' ? budgetAlert(base) : null;
    if (alert) toast(alert, { warn: true, ms: 4000 });
    else if (!editing) undoToast(`${label} ${yen(amount)} を記録しました`, () => undo(changes));
  };

  const budgetAlert = (t: Omit<Tx, 'createdAt' | 'updatedAt'>): string | null => {
    const ym = ymOf(t.date);
    const b = budgetFor(store.list('budget'), ym);
    if (!b) return null;
    const monthTx = store.list('tx').filter((x) => x.kind === 'expense' && x.date.startsWith(ym));
    const total = monthTx.reduce((s, x) => s + x.amount, 0);
    const before = total - t.amount + (tx && tx.kind === 'expense' && tx.date.startsWith(ym) ? tx.amount : 0);
    const catBudget = b.byCategory[t.category] || 0;
    if (catBudget) {
      const cat = monthTx.filter((x) => x.category === t.category).reduce((s, x) => s + x.amount, 0);
      if (cat > catBudget && cat - t.amount <= catBudget) {
        const name = d.household.categories.find((c) => c.id === t.category)?.name;
        return `${name}が予算を ${yen(cat - catBudget)} 超えました`;
      }
    }
    if (b.total) {
      if (total > b.total && before <= b.total) return `今月の予算を ${yen(total - b.total)} 超えました`;
      if (total >= b.total * 0.8 && before < b.total * 0.8) return `今月の予算の80%を使いました(残り ${yen(b.total - total)})`;
    }
    return null;
  };

  const del = () => {
    if (!tx) return;
    const ch = remove('tx', tx.id);
    close();
    undoToast('明細を削除しました', () => undo([ch]));
  };

  const reuse = () => {
    if (!last) return;
    touchedCat.current = true;
    set({
      kind: last.kind,
      amount: last.amount ? String(last.amount) : f.amount,
      category: last.category,
      method: last.method,
      accountId: last.accountId,
      cardId: last.cardId,
      scope: last.scope,
      paidBy: last.paidBy,
      memo: last.memo || '',
      fromAccountId: last.fromAccountId,
      toAccountId: last.toAccountId,
    });
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setOcr('読み取り中…');
    try {
      const { readReceipt } = await import('../domain/receipt');
      const r = await readReceipt(file, (p) => setOcr(`読み取り中… ${Math.round(p * 100)}%`));
      const p: Partial<Form> = {};
      if (r.amount) p.amount = String(r.amount);
      if (r.date) p.date = r.date;
      if (r.store) {
        p.memo = r.store;
        const c = classify(r.store, d.household, 'expense');
        if (c && !touchedCat.current) p.category = c;
      }
      set({ kind: 'expense', ...p });
      setOcr(r.amount ? null : '金額を読み取れませんでした。入力してください');
    } catch {
      setOcr('読み取りに失敗しました。金額を入力してください');
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const split = f.split || d.household.defaultSplit;
  const mine = split[me] ?? 50;
  const dateLabel = f.date === today() ? '今日' : f.date === addDays(today(), -1) ? '昨日' : fmtShort(f.date);
  const short = (s: string) => (s.length > 5 ? s.slice(0, 4) + '…' : s);

  return (
    <div className="entry">
      <div className="entry-top">
        <Seg
          label="種類"
          value={f.kind}
          onChange={setKind}
          options={[
            { value: 'expense', label: '支出' },
            { value: 'income', label: '収入' },
            { value: 'transfer', label: '振替' },
          ]}
        />
        <span className="spacer" />
        <button type="button" className={'chip' + (panel === 'date' ? '' : ' ghost')} aria-pressed={panel === 'date'} onClick={() => setPanel(panel === 'date' ? 'none' : 'date')} aria-label={`日付 ${f.date}`}>
          {dateLabel}
        </button>
        {editing ? (
          <button type="button" className="icon-btn danger-text" onClick={del} aria-label="この明細を削除">
            <Icon name="del" size={22} />
          </button>
        ) : (
          <button type="button" className="icon-btn" onClick={close} aria-label="閉じる">
            <Icon name="close" size={22} />
          </button>
        )}
      </div>

      <div className="entry-amount">
        <div className="entry-hint">
          {ocr ? (
            <span className="label">{ocr}</span>
          ) : error ? (
            <span className="label danger-text">{error}</span>
          ) : !editing && last && !f.amount ? (
            <button type="button" className="chip ghost" onClick={reuse}>
              前回と同じ
            </button>
          ) : null}
        </div>
        <output className={'entry-value num' + (f.amount ? '' : ' empty')} aria-live="polite" aria-label="金額">
          <span className="cur">¥</span>
          {f.amount ? num(amount) : '0'}
        </output>
      </div>

      {panel === 'date' && (
        <div className="entry-row chips">
          {[0, -1, -2].map((n) => {
            const v = addDays(today(), n);
            return (
              <button key={n} type="button" className="chip" aria-pressed={f.date === v} onClick={() => (set({ date: v }), setPanel('none'))}>
                {n === 0 ? '今日' : n === -1 ? '昨日' : 'おととい'}
              </button>
            );
          })}
          <label className="chip" style={{ position: 'relative' }}>
            日付を選ぶ
            <input type="date" value={f.date} max="2100-12-31" onChange={(e) => e.target.value && set({ date: e.target.value })} style={{ position: 'absolute', inset: 0, opacity: 0 }} aria-label="日付を選ぶ" />
          </label>
        </div>
      )}

      {f.kind === 'transfer' ? (
        <div className="entry-transfer">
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
          {assets.length < 2 && <p className="form-note">振替には口座が2つ以上必要です。資産タブで口座を追加してください。</p>}
        </div>
      ) : panel === 'cats' ? (
        <div className="entry-cats all">
          {cats.map((c) => (
            <button key={c.id} type="button" className="chip" aria-pressed={f.category === c.id} onClick={() => ((touchedCat.current = true), set({ category: c.id }), setPanel('none'))}>
              {c.name}
            </button>
          ))}
        </div>
      ) : (
        <div className="entry-cats">
          {showCats.map((c) => (
            <button key={c.id} type="button" className="chip" aria-pressed={f.category === c.id} onClick={() => ((touchedCat.current = true), set({ category: c.id }))}>
              {c.name}
            </button>
          ))}
          <button type="button" className="chip ghost" onClick={() => setPanel('cats')}>
            すべて
          </button>
        </div>
      )}

      {f.kind !== 'transfer' && (
        <>
          <div className="entry-row">
            <Seg
              label="区分"
              value={f.scope}
              onChange={(scope) => set({ scope, paidBy: scope === 'personal' ? f.owner : f.paidBy })}
              options={[
                { value: 'shared', label: '共通' },
                { value: 'personal', label: '個人' },
              ]}
            />
            {f.scope === 'shared' ? (
              <button type="button" className={'chip' + (panel === 'split' ? '' : ' ghost')} aria-pressed={panel === 'split'} onClick={() => setPanel(panel === 'split' ? 'none' : 'split')} aria-label="負担の割合">
                <span className="num">
                  {mine}:{100 - mine}
                </span>
              </button>
            ) : (
              <Seg
                label="誰の"
                className="who"
                value={f.owner}
                onChange={(owner) => set({ owner })}
                options={[
                  { value: me, label: '自分' },
                  { value: partner, label: short(memberName(d.household, partner)) },
                ]}
              />
            )}
            <span className="spacer" />
            {fromShared ? (
              <span className="min">2人の共通口座から</span>
            ) : (
              <>
                <span className="min">{f.kind === 'income' ? '受取' : '支払'}</span>
                <Seg
                  label={f.kind === 'income' ? '受け取った人' : '支払った人'}
                  className="who"
                  value={f.paidBy}
                  onChange={(paidBy) => set({ paidBy })}
                  options={[
                    { value: me, label: '自分' },
                    { value: partner, label: short(memberName(d.household, partner)) },
                  ]}
                />
              </>
            )}
          </div>
          {panel === 'split' && f.scope === 'shared' && (
            <div className="entry-row split">
              <span className="label">自分</span>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={mine}
                onChange={(e) => set({ split: { [me]: Number(e.target.value), [partner]: 100 - Number(e.target.value) } })}
                aria-label="自分の負担割合"
              />
              <span className="label">{short(memberName(d.household, partner))}</span>
              <button type="button" className="chip ghost" onClick={() => setPanel('none')}>
                決定
              </button>
            </div>
          )}
          <div className="entry-row chips" role="group" aria-label="支払方法" ref={methodRow}>
            {methods.map((m) => (
              <button key={m.value} type="button" className="chip" aria-pressed={methodValue === m.value} onClick={() => pickMethod(m.value)}>
                {m.label}
              </button>
            ))}
          </div>
        </>
      )}

      <div className="entry-memo">
        <input
          className="input-box"
          type="text"
          value={f.memo}
          placeholder={f.kind === 'transfer' ? 'メモ' : 'メモ・店名(入力すると分類を提案)'}
          onChange={(e) => onMemo(e.target.value)}
          onFocus={() => setMemoFocus(true)}
          onBlur={() => setMemoFocus(false)}
          enterKeyHint="done"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) (e.target as HTMLInputElement).blur();
          }}
          maxLength={60}
          aria-label="メモ"
        />
      </div>

      {!memoFocus && (
        <div className="keypad" role="group" aria-label="テンキー">
          {['7', '8', '9'].map((k) => (
            <button key={k} type="button" onClick={() => key(k)}>
              {k}
            </button>
          ))}
          <button type="button" className="fn" onClick={() => key('del')} aria-label="1文字消す">
            <Icon name="del" />
          </button>
          {['4', '5', '6'].map((k) => (
            <button key={k} type="button" onClick={() => key(k)}>
              {k}
            </button>
          ))}
          <button type="button" className="fn" onClick={() => fileRef.current?.click()} aria-label="レシートを読み取る" disabled={f.kind !== 'expense'}>
            <Icon name="camera" />
          </button>
          {['1', '2', '3'].map((k) => (
            <button key={k} type="button" onClick={() => key(k)}>
              {k}
            </button>
          ))}
          <button type="button" className="save" onClick={commit}>
            {editing ? '更新' : '保存'}
          </button>
          {['0', '00', '000'].map((k) => (
            <button key={k} type="button" onClick={() => key(k)}>
              {k}
            </button>
          ))}
        </div>
      )}
      {memoFocus && (
        <div className="sheet-foot">
          <button type="button" className="btn primary" onMouseDown={(e) => e.preventDefault()} onClick={commit}>
            {editing ? '更新' : '保存'}
          </button>
        </div>
      )}
      <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => void onFile(e.target.files?.[0])} />
    </div>
  );
}
