import { useState } from 'react';
import { hashSecret, unb64 } from '../sync/crypto';
import { getLocal } from '../store/local';
import { Icon } from '../ui/icons';

/** アプリロック(4〜6桁の暗証番号)。画面を隠すためのもので、端末内のデータ自体は暗号化しない */
export function LockScreen({ onUnlock }: { onUnlock: () => void }) {
  const [pin, setPin] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = getLocal().lock!;
  const len = lock.length || 4;

  const tryPin = async (p: string) => {
    setBusy(true);
    const h = await hashSecret(p, unb64(lock.salt), lock.iterations);
    setBusy(false);
    if (h === lock.hash) onUnlock();
    else {
      setErr('暗証番号が違います');
      setPin('');
    }
  };
  const press = (k: string) => {
    if (busy) return;
    setErr('');
    const next = k === 'del' ? pin.slice(0, -1) : (pin + k).slice(0, len);
    setPin(next);
    if (next.length === len && k !== 'del') void tryPin(next);
  };

  return (
    <div className="lock" role="dialog" aria-modal="true" aria-label="ロック中">
      <span />
      <div style={{ display: 'grid', gap: 16, justifyItems: 'center' }}>
        <Icon name="lock" size={28} />
        <p style={{ fontSize: 17, fontWeight: 600 }}>暗証番号を入力</p>
        <div className="pin-dots" aria-hidden="true">
          {Array.from({ length: len }, (_, i) => (
            <i key={i} className={i < pin.length ? 'on' : ''} />
          ))}
        </div>
        <p className="label danger-text" style={{ minHeight: 18 }} role="alert">
          {err}
        </p>
      </div>
      <div className="keypad" style={{ gridTemplateColumns: 'repeat(3, 72px)', gridAutoRows: '56px', gap: 12 }}>
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((k) => (
          <button key={k} type="button" onClick={() => press(k)}>
            {k}
          </button>
        ))}
        <span />
        <button type="button" onClick={() => press('0')}>
          0
        </button>
        <button type="button" className="fn" onClick={() => press('del')} aria-label="1文字消す">
          <Icon name="del" />
        </button>
      </div>
      <span />
    </div>
  );
}
