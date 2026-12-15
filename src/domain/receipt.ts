/**
 * レシート画像の読み取り(端末内で処理。画像は外部に送らない)。
 * 文字認識は Tesseract.js、結果から合計金額・日付・店名を推定する。
 */

export interface ReceiptGuess {
  amount?: number;
  date?: string;
  store?: string;
  text: string;
}

const Z2H = (s: string) => s.normalize('NFKC');

/** 認識した文字列から合計・日付・店名を取り出す */
export function parseReceipt(raw: string, now = new Date()): ReceiptGuess {
  const text = Z2H(raw);
  const lines = text
    .split(/\r?\n/)
    // 日本語の OCR は文字の間に空白が入りやすいので、和文どうしの間の空白は詰める
    .map((l) => l.replace(/\s+/g, ' ').replace(/(?<=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}ー々]) (?=[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}ー々])/gu, '').trim())
    .filter(Boolean);
  const money = (l: string): number | undefined => {
    const m = l.replace(/[oO]/g, '0').match(/[¥\\]?\s*(\d{1,3}(?:[,.]\d{3})+|\d+)\s*円?\s*$/);
    if (!m) return undefined;
    const v = Number(m[1].replace(/[,.]/g, ''));
    return v > 0 && v < 10_000_000 ? v : undefined;
  };
  let amount: number | undefined;
  // 「合計」の行を最優先。小計・お預り・お釣りは除く
  for (const l of lines) {
    if (/(合\s*計|ご請求|お買上|お支払|総額|total)/i.test(l) && !/(小\s*計|預|釣|税率|対象|点数)/.test(l)) {
      const v = money(l);
      if (v) {
        amount = v;
        break;
      }
    }
  }
  if (!amount) {
    const vals = lines.filter((l) => !/(預|釣|tel|電話|no\.|登録番号)/i.test(l)).map(money).filter((v): v is number => !!v);
    if (vals.length) amount = Math.max(...vals);
  }
  let date: string | undefined;
  for (const l of lines) {
    let m = l.match(/(20\d{2})\s*[年/.\-]\s*(\d{1,2})\s*[月/.\-]\s*(\d{1,2})/);
    if (m) {
      date = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
      break;
    }
    m = l.match(/R\s*(\d{1,2})\s*[年/.]\s*(\d{1,2})\s*[月/.]\s*(\d{1,2})/);
    if (m) {
      date = `${2018 + Number(m[1])}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
      break;
    }
  }
  if (date) {
    const d = new Date(date + 'T12:00:00');
    if (isNaN(d.getTime()) || d > now || now.getTime() - d.getTime() > 400 * 86400000) date = undefined;
  }
  // 店名: 先頭付近の、数字や記号が少ない行
  const store = lines.slice(0, 6).find((l) => l.length >= 2 && l.length <= 24 && !/\d{3,}|領収|レシート|receipt|tel|電話|〒|様/i.test(l) && /[\p{L}]/u.test(l));
  return { amount, date, store, text };
}

export async function readReceipt(file: File, onProgress?: (p: number) => void): Promise<ReceiptGuess> {
  const base = new URL('./ocr/', document.baseURI).href;
  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker('jpn', 1, {
    workerPath: base + 'worker.min.js',
    corePath: base,
    langPath: base,
    gzip: true,
    workerBlobURL: false,
    logger: (m: { status: string; progress: number }) => {
      if (m.status === 'recognizing text') onProgress?.(m.progress);
    },
  });
  try {
    const img = await downscale(file);
    const { data } = await worker.recognize(img);
    return parseReceipt(data.text);
  } finally {
    await worker.terminate();
  }
}

/** 大きな写真は認識が遅いので長辺1600pxに縮める */
async function downscale(file: File): Promise<Blob | File> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    if (scale >= 1) return file;
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('画像を変換できません'))), 'image/jpeg', 0.9));
  } catch {
    return file;
  }
}
