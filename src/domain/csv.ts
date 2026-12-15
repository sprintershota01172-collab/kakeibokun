/**
 * CSVの入出力。銀行・カード会社の明細CSVは列名がばらばらなので、
 * 見出しから日付・金額・内容の列を推定する。Shift_JIS にも対応する。
 */
import { classify, looksLikeCardPayment, normalizeKey } from './categories';
import type { Household, Tx } from './types';

/** RFC 4180 に沿ったCSVの分解(引用符、改行入りの値に対応) */
export function parseCSV(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',' || c === '\t') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}

export function decodeBytes(buf: ArrayBuffer): string {
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(buf);
  // 文字化け(置換文字)が多ければ Shift_JIS とみなす
  const bad = (utf8.match(/�/g) || []).length;
  if (bad > 2) {
    try {
      return new TextDecoder('shift_jis').decode(buf);
    } catch {
      return utf8;
    }
  }
  return utf8;
}

const esc = (v: unknown) => {
  const s = v === undefined || v === null ? '' : String(v);
  // 表計算ソフトでの数式実行を防ぐ
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function toCSV(rows: unknown[][]): string {
  return '﻿' + rows.map((r) => r.map(esc).join(',')).join('\r\n') + '\r\n';
}

const KIND_LABEL = { expense: '支出', income: '収入', transfer: '振替' } as const;

export function exportTx(tx: Tx[], h: Household, names: { account: (id?: string) => string; card: (id?: string) => string }): string {
  const cat = (id: string) => h.categories.find((c) => c.id === id)?.name || (id === 'transfer' ? '振替' : id);
  const mem = (id: string) => h.members.find((m) => m.id === id)?.name || '';
  const rows: unknown[][] = [['日付', '種別', '金額', 'カテゴリー', 'メモ', '区分', '本人', '支払った人', '支払方法', '口座', 'カード', '移動元', '移動先', 'ID']];
  for (const t of tx.slice().sort((a, b) => a.date.localeCompare(b.date))) {
    rows.push([
      t.date,
      KIND_LABEL[t.kind],
      t.amount,
      cat(t.category),
      t.memo || '',
      t.kind === 'transfer' ? '' : t.scope === 'shared' ? '共通' : '個人',
      t.scope === 'personal' ? mem(t.owner) : '',
      mem(t.paidBy),
      { cash: '現金', bank: '口座', card: 'カード', other: 'その他' }[t.method],
      names.account(t.accountId),
      names.card(t.cardId),
      names.account(t.fromAccountId),
      names.account(t.toAccountId),
      t.id,
    ]);
  }
  return toCSV(rows);
}

export interface ColumnGuess {
  header: number;
  date: number;
  amount: number;
  /** 出金・入金が別の列のとき */
  out?: number;
  in?: number;
  desc: number;
  kind?: number;
  category?: number;
}

const has = (s: string, words: string[]) => words.some((w) => s.includes(w));

export function guessColumns(rows: string[][]): ColumnGuess | null {
  for (let h = 0; h < Math.min(rows.length, 10); h++) {
    const cols = rows[h].map((c) => c.normalize('NFKC').trim().toLowerCase());
    const find = (words: string[]) => cols.findIndex((c) => has(c, words));
    const date = find(['日付', '利用日', 'ご利用日', '取引日', '年月日', 'date', '日時']);
    if (date < 0) continue;
    const out = find(['出金', 'お引出', '支払金額', 'お支払', '引出', 'debit']);
    const inn = find(['入金', 'お預入', '預入', 'credit']);
    let amount = find(['金額', '利用金額', 'ご利用金額', 'amount', '支払額']);
    const desc = find(['内容', '摘要', '利用店', 'ご利用店', '店名', '取引内容', 'お取引内容', 'メモ', 'description', '利用先', '加盟店']);
    const kind = find(['種別', '収支']);
    const category = find(['カテゴリ', '項目', '分類']);
    if (amount < 0 && out < 0) continue;
    if (amount < 0) amount = out;
    return { header: h, date, amount, out: out >= 0 && inn >= 0 ? out : undefined, in: out >= 0 && inn >= 0 ? inn : undefined, desc: desc >= 0 ? desc : -1, kind: kind >= 0 ? kind : undefined, category: category >= 0 ? category : undefined };
  }
  return null;
}

export function parseDate(s: string): string | null {
  const n = s.normalize('NFKC').trim();
  let m = n.match(/^(\d{4})[/\-.年](\d{1,2})[/\-.月](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = n.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = n.match(/^(\d{2})[/\-.](\d{1,2})[/\-.](\d{1,2})$/);
  if (m) return `20${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  return null;
}

function parseNum(s: string): number | null {
  const n = s.normalize('NFKC').replace(/[,¥円\s]/g, '').replace(/^\((.*)\)$/, '-$1');
  if (!n || !/^-?\d+(\.\d+)?$/.test(n)) return null;
  return Math.round(Number(n));
}

export interface ImportRow {
  date: string;
  amount: number;
  kind: 'expense' | 'income' | 'transfer';
  memo: string;
  category: string;
  importKey: string;
  duplicate: boolean;
}

/** 重複判定のキー: 日付 + 金額 + 内容 + 同じ内容の何件目か */
export function importKeyOf(date: string, amount: number, memo: string, nth: number): string {
  return `${date}|${amount}|${normalizeKey(memo)}|${nth}`;
}

/**
 * 明細CSVを取り込み用の行に変換する。
 * source='card' のとき金額はすべて支出(マイナスは返金=収入)。
 * source='bank' のとき、カード会社への支払いに見える出金は振替にする(二重計上の防止)。
 */
export function toImportRows(rows: string[][], g: ColumnGuess, h: Household, existing: Tx[], source: 'bank' | 'card'): ImportRow[] {
  const keys = new Set(existing.map((t) => t.importKey).filter(Boolean));
  const seen: Record<string, number> = {};
  const out: ImportRow[] = [];
  for (const r of rows.slice(g.header + 1)) {
    const date = parseDate(r[g.date] || '');
    if (!date) continue;
    let amount: number | null;
    if (g.out !== undefined && g.in !== undefined) {
      const o = parseNum(r[g.out] || '');
      const i = parseNum(r[g.in] || '');
      amount = o ? o : i ? -i : null;
    } else amount = parseNum(r[g.amount] || '');
    if (amount === null || amount === 0) continue;
    const memo = (g.desc >= 0 ? r[g.desc] : '').trim();
    const kindText = g.kind !== undefined ? (r[g.kind] || '') : '';
    let kind: ImportRow['kind'];
    if (/収入|入金/.test(kindText)) kind = 'income';
    else if (/振替/.test(kindText)) kind = 'transfer';
    else if (/支出|出金/.test(kindText)) kind = 'expense';
    else kind = amount > 0 ? 'expense' : 'income';
    // 銀行CSVで「収入」がプラス表記のもの(種別列あり)にも対応
    const abs = Math.abs(amount);
    if (source === 'bank' && kind === 'expense' && looksLikeCardPayment(memo)) kind = 'transfer';
    const catName = g.category !== undefined ? (r[g.category] || '').trim() : '';
    const byName = h.categories.find((c) => c.name === catName && c.kind === (kind === 'income' ? 'income' : 'expense'));
    const category = kind === 'transfer' ? 'transfer' : byName?.id || classify(memo, h, kind) || (kind === 'income' ? 'other_income' : 'other');
    const base = `${date}|${abs}|${normalizeKey(memo)}`;
    seen[base] = (seen[base] || 0) + 1;
    const importKey = importKeyOf(date, abs, memo, seen[base]);
    out.push({ date, amount: abs, kind, memo, category, importKey, duplicate: keys.has(importKey) || isLikelyDuplicate(existing, date, abs, memo) });
  }
  return out;
}

/** 手入力済みの明細と同じ日・同じ金額のものは重複の可能性が高い */
function isLikelyDuplicate(existing: Tx[], date: string, amount: number, memo: string): boolean {
  const k = normalizeKey(memo);
  return existing.some((t) => t.date === date && t.amount === amount && (!t.memo || !k || normalizeKey(t.memo) === k || t.importKey === undefined));
}
