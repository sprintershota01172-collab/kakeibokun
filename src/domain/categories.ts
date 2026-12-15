import type { Category, Household, Tx } from './types';

export const DEFAULT_CATEGORIES: Category[] = [
  { id: 'food', name: '食費', kind: 'expense', sort: 0 },
  { id: 'daily', name: '日用品', kind: 'expense', sort: 1 },
  { id: 'housing', name: '住宅費', kind: 'expense', fixed: true, sort: 2 },
  { id: 'utility', name: '光熱費', kind: 'expense', fixed: true, sort: 3 },
  { id: 'telecom', name: '通信費', kind: 'expense', fixed: true, sort: 4 },
  { id: 'car', name: '車関連', kind: 'expense', sort: 5 },
  { id: 'insurance', name: '保険', kind: 'expense', fixed: true, sort: 6 },
  { id: 'fun', name: '娯楽', kind: 'expense', sort: 7 },
  { id: 'travel', name: '旅行', kind: 'expense', sort: 8 },
  { id: 'medical', name: '医療', kind: 'expense', sort: 9 },
  { id: 'other', name: 'その他', kind: 'expense', sort: 10 },
  { id: 'salary', name: '給与', kind: 'income', sort: 20 },
  { id: 'bonus', name: 'ボーナス', kind: 'income', sort: 21 },
  { id: 'side', name: '副収入', kind: 'income', sort: 22 },
  { id: 'other_income', name: 'その他収入', kind: 'income', sort: 23 },
];

export const TRANSFER_CATEGORY = 'transfer';

/** 店名・内容のキーワードからカテゴリーを推定する辞書。上から順に判定 */
const RULES: [RegExp, string][] = [
  [/(給与|給料|賞与|ボーナス)/, 'salary'],
  [/(セブン|ローソン|ファミリーマート|ファミマ|ミニストップ|イオン|西友|ライフ|まいばすけっと|成城石井|業務スーパー|オーケー|コープ|生協|スーパー|マルエツ|サミット|ヤオコー|イトーヨーカドー|ベーカリー|パン|弁当|食品|精肉|鮮魚|青果|スタバ|スターバックス|ドトール|タリーズ|マクドナルド|吉野家|すき家|松屋|ガスト|サイゼリヤ|レストラン|食堂|居酒屋|カフェ|cafe|uber ?eats|出前館)/i, 'food'],
  [/(マツモトキヨシ|マツキヨ|ウエルシア|ツルハ|スギ薬局|サンドラッグ|ココカラ|ダイソー|セリア|キャンドゥ|無印|ニトリ|カインズ|コーナン|ホームセンター|ドラッグ|日用品)/i, 'daily'],
  [/(病院|クリニック|医院|歯科|薬局|調剤|診療)/, 'medical'],
  [/(家賃|管理費|住宅ローン|修繕積立|不動産)/, 'housing'],
  [/(電力|電気|東京ガス|大阪ガス|ガス|水道)/, 'utility'],
  [/(docomo|ドコモ|\bau\b|kddi|softbank|ソフトバンク|楽天モバイル|ahamo|povo|linemo|\buq\b|ワイモバイル|ymobile|nuro|光回線|インターネット|プロバイダ)/i, 'telecom'],
  [/(eneos|エネオス|出光|コスモ石油|昭和シェル|ガソリン|駐車場|パーキング|タイムズ|車検|オートバックス|イエローハット|\betc\b|高速)/i, 'car'],
  [/(生命|損保|保険|共済)/, 'insurance'],
  [/(jal|ana|航空|ホテル|旅館|じゃらん|楽天トラベル|一休|booking|airbnb|新幹線|\bjr\b|旅行)/i, 'travel'],
  [/(netflix|spotify|amazon ?prime|disney|u-next|hulu|apple ?(music|tv|one)|icloud|映画|シネマ|カラオケ|ゲーム|書店|本屋|tsutaya|ジム|チケット)/i, 'fun'],
];

/** キーワードの学習用に、メモを正規化する */
export function normalizeKey(memo: string): string {
  return memo
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\-ー・()（）「」]/g, '')
    .replace(/\d+/g, '')
    .slice(0, 24);
}

/**
 * メモからカテゴリーを推定する。
 * 1. その世帯で過去に同じメモへ付けたカテゴリー(学習)
 * 2. 辞書
 */
export function classify(memo: string, household: Pick<Household, 'learned' | 'categories'>, kind: 'expense' | 'income'): string | null {
  const m = memo.trim();
  if (!m) return null;
  const key = normalizeKey(m);
  const learned = household.learned[key];
  const valid = (id: string) => household.categories.some((c) => c.id === id && c.kind === kind && !c.hidden);
  if (learned && valid(learned)) return learned;
  const n = m.normalize('NFKC');
  for (const [re, cat] of RULES) {
    if (re.test(n) && valid(cat)) return cat;
  }
  return null;
}

/** カード会社の引き落とし・口座振替に見える行か(二重計上の防止) */
export function looksLikeCardPayment(text: string): boolean {
  const n = text.normalize('NFKC');
  return /(カード|card|ｶｰﾄﾞ|jcb|visa|ビザ|三井住友カード|楽天カード|イオンカード|セゾン|エポス|オリコ|アメックス|amex|ライフカード|dカード|paypayカード|ビューカード)/i.test(n)
    && !/(年会費)/.test(n);
}

/** よく使う順にカテゴリーを並べる(直近90日の回数) */
export function rankCategories(cats: Category[], txs: Tx[], kind: 'expense' | 'income', since: string): Category[] {
  const count: Record<string, number> = {};
  for (const t of txs) {
    if (t.deleted || t.kind !== kind || t.date < since) continue;
    count[t.category] = (count[t.category] || 0) + 1;
  }
  return cats
    .filter((c) => c.kind === kind && !c.hidden)
    .slice()
    .sort((a, b) => (count[b.id] || 0) - (count[a.id] || 0) || a.sort - b.sort);
}
