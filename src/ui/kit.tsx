/**
 * 操作部品: シート、横スワイプ、元に戻す通知、金額、セグメント。
 * 動かすのは transform と opacity だけ。指に追従し、途中でやめられる。
 */
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { yen } from '../domain/money';
import { Icon } from './icons';

const EASE = 'cubic-bezier(.22, 1, .36, 1)';
const calm = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ───────── 指の追跡(最初の8pxで縦横を決める) ───────── */
interface DragHandlers {
  start?: (d: number, e: PointerEvent) => boolean | void;
  move: (d: number) => void;
  end: (d: number, v: number) => void;
}

export function useDrag(ref: React.RefObject<HTMLElement | null>, axis: 'x' | 'y', h: DragHandlers, enabled = true) {
  const hr = useRef(h);
  hr.current = h;
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    let id: number | null = null;
    let x0 = 0,
      y0 = 0,
      t0 = 0,
      last = 0,
      v = 0,
      d = 0,
      locked = false;
    const down = (e: PointerEvent) => {
      if (id !== null || (e.pointerType === 'mouse' && e.button !== 0)) return;
      id = e.pointerId;
      x0 = e.clientX;
      y0 = e.clientY;
      locked = false;
      d = v = 0;
      last = axis === 'x' ? x0 : y0;
      t0 = e.timeStamp;
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      const dx = e.clientX - x0,
        dy = e.clientY - y0;
      if (!locked) {
        if (Math.hypot(dx, dy) < 8) return;
        const horizontal = Math.abs(dx) > Math.abs(dy);
        if (horizontal !== (axis === 'x') || hr.current.start?.(axis === 'x' ? dx : dy, e) === false) {
          id = null;
          return;
        }
        locked = true;
        try {
          el.setPointerCapture(id);
        } catch {
          /* 無視 */
        }
      }
      const now = axis === 'x' ? e.clientX : e.clientY,
        dt = e.timeStamp - t0;
      if (dt > 0) v = 0.6 * ((now - last) / dt) + 0.4 * v;
      last = now;
      t0 = e.timeStamp;
      d = axis === 'x' ? dx : dy;
      hr.current.move(d);
    };
    const finish = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      id = null;
      if (!locked) return;
      locked = false;
      if (e.timeStamp - t0 > 80) v = 0;
      if (e.type === 'pointerup') {
        const stop = (ev: Event) => {
          ev.stopPropagation();
          ev.preventDefault();
        };
        el.addEventListener('click', stop, { capture: true, once: true });
        setTimeout(() => el.removeEventListener('click', stop, { capture: true }), 60);
      }
      const cancel = e.type === 'pointercancel';
      hr.current.end(cancel ? 0 : d, cancel ? 0 : v);
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', finish);
    el.addEventListener('pointercancel', finish);
    return () => {
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', finish);
      el.removeEventListener('pointercancel', finish);
    };
  }, [ref, axis, enabled]);
}

/* ───────── キーボードの高さ ───────── */
export function watchViewport() {
  const vv = window.visualViewport;
  const root = document.documentElement;
  if (!vv) return;
  const update = () => {
    const zoomed = vv.scale > 1.01;
    const kb = zoomed ? 0 : Math.max(0, window.innerHeight - vv.height);
    root.style.setProperty('--kb', (kb > 80 ? kb : 0) + 'px');
    if (!zoomed && (window.scrollY || vv.offsetTop > 0)) window.scrollTo(0, 0);
  };
  vv.addEventListener('resize', update);
  vv.addEventListener('scroll', update);
  update();
}

/* ───────── シート(1枚だけ。重ねない) ───────── */
interface SheetState {
  node: ReactNode;
  tall?: boolean;
  label: string;
  onClose?: () => void;
  key: number;
}

interface SheetApi {
  open: (node: ReactNode, opts: { label: string; tall?: boolean; onClose?: () => void }) => void;
  close: () => void;
  replace: (node: ReactNode, opts: { label: string; tall?: boolean; onClose?: () => void }) => void;
}

const SheetCtx = createContext<SheetApi>({ open: () => {}, close: () => {}, replace: () => {} });
export const useSheet = () => useContext(SheetCtx);

let externalSheet: SheetApi | null = null;
export const sheet = {
  open: (...a: Parameters<SheetApi['open']>) => externalSheet?.open(...a),
  close: () => externalSheet?.close(),
};

export function SheetHost({ children, appRef }: { children: ReactNode; appRef: React.RefObject<HTMLElement | null> }) {
  const [state, setState] = useState<SheetState | null>(null);
  const [isOpen, setOpen] = useState(false);
  const el = useRef<HTMLDivElement>(null);
  const scrim = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  const seq = useRef(0);
  const stateRef = useRef(state);
  stateRef.current = state;

  const close = useCallback(() => {
    setOpen(false);
    hideToast();
    const s = stateRef.current;
    if (document.activeElement instanceof HTMLElement && el.current?.contains(document.activeElement)) document.activeElement.blur();
    if (opener.current instanceof HTMLElement) opener.current.focus({ preventScroll: true });
    s?.onClose?.();
    setTimeout(() => {
      setState((cur) => (cur === s ? null : cur));
    }, calm() ? 0 : 340);
  }, []);

  const open = useCallback<SheetApi['open']>((node, opts) => {
    opener.current = document.activeElement;
    hideToast();
    setState({ node, ...opts, key: ++seq.current });
    requestAnimationFrame(() => setOpen(true));
  }, []);

  const replace = useCallback<SheetApi['replace']>((node, opts) => {
    setState({ node, ...opts, key: ++seq.current });
    setOpen(true);
  }, []);

  const api = useRef<SheetApi>({ open, close, replace });
  api.current = { open, close, replace };
  externalSheet = api.current;

  useEffect(() => {
    if (appRef.current) appRef.current.inert = isOpen;
  }, [isOpen, appRef]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing && stateRef.current) close();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [close]);

  // シートの上部(つまみと見出し)を下に引くと閉じる
  const grab = useRef<HTMLDivElement>(null);
  useDrag(grab, 'y', {
    start() {
      if (el.current) el.current.style.transition = 'none';
      if (scrim.current) scrim.current.style.transition = 'none';
    },
    move(d) {
      const y = d > 0 ? d : d * 0.15;
      if (el.current) el.current.style.transform = `translateY(${y}px)`;
      if (scrim.current && el.current) scrim.current.style.opacity = String(1 - Math.max(0, y) / el.current.offsetHeight);
    },
    end(d, v) {
      const s = el.current;
      if (!s) return;
      if (scrim.current) {
        scrim.current.style.transition = '';
        scrim.current.style.opacity = '';
      }
      if (d > 0 && (d > s.offsetHeight * 0.3 || v > 0.5)) {
        s.style.transition = '';
        s.style.transform = '';
        close();
        return;
      }
      s.style.transition = `transform 260ms ${EASE}`;
      s.style.transform = 'translateY(0)';
      setTimeout(() => {
        s.style.transition = '';
        s.style.transform = '';
      }, 270);
    },
  });

  return (
    <SheetCtx.Provider value={api.current}>
      {children}
      <div ref={scrim} className={'scrim' + (isOpen ? ' open' : '')} onClick={close} />
      <div
        ref={el}
        className={'sheet' + (isOpen ? ' open' : '') + (state?.tall ? ' tall' : '')}
        role="dialog"
        aria-modal="true"
        aria-label={state?.label}
        inert={!isOpen}
      >
        <div ref={grab}>
          <div className="sheet-grab" aria-hidden="true" />
        </div>
        {state && <SheetFrame key={state.key}>{state.node}</SheetFrame>}
      </div>
    </SheetCtx.Provider>
  );
}

function SheetFrame({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

/** シートの見出し。閉じるボタンと右側の操作 */
export function SheetHead({ title, right, onBack }: { title: ReactNode; right?: ReactNode; onBack?: () => void }) {
  const { close } = useSheet();
  return (
    <div className="sheet-head">
      {onBack && (
        <button className="icon-btn" style={{ marginLeft: -12 }} onClick={onBack} aria-label="戻る">
          <Icon name="left" />
        </button>
      )}
      <h2>{title}</h2>
      {right}
      <button className="icon-btn" onClick={close} aria-label="閉じる">
        <Icon name="close" size={22} />
      </button>
    </div>
  );
}

/* ───────── 通知と「元に戻す」 ───────── */
type ToastState = { msg: string; action?: { label: string; run: () => void }; warn?: boolean; id: number } | null;
let toastState: ToastState = null;
const toastSubs = new Set<() => void>();
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let toastSeq = 0;

export function toast(msg: string, opts: { action?: { label: string; run: () => void }; warn?: boolean; ms?: number } = {}) {
  toastState = { msg, action: opts.action, warn: opts.warn, id: ++toastSeq };
  toastSubs.forEach((f) => f());
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, opts.ms ?? (opts.action ? 5000 : 2600));
}

export function undoToast(msg: string, restore: () => void) {
  toast(msg, { action: { label: '元に戻す', run: restore } });
}

export function hideToast() {
  if (!toastState) return;
  toastState = null;
  toastSubs.forEach((f) => f());
}

export function ToastHost() {
  const [, force] = useState(0);
  const last = useRef<ToastState>(null);
  useEffect(() => {
    const f = () => force((n) => n + 1);
    toastSubs.add(f);
    return () => {
      toastSubs.delete(f);
    };
  }, []);
  if (toastState) last.current = toastState;
  const s = last.current;
  return (
    <div className={'toast' + (toastState ? ' open' : '') + (s?.warn ? ' warn' : '')} role="status" aria-live="polite" inert={!toastState}>
      <span className="msg">{s?.msg}</span>
      {s?.action && (
        <button
          onClick={() => {
            const a = s.action!;
            hideToast();
            a.run();
          }}
        >
          {s.action.label}
        </button>
      )}
    </div>
  );
}

/* ───────── 横スワイプのページ送り ───────── */
export function Pager({ index, onChange, children, className = '' }: { index: number; onChange: (i: number) => void; children: ReactNode[]; className?: string }) {
  const outer = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const count = children.length;
  const place = (px: number, ms: number) => {
    const t = track.current;
    if (!t) return;
    t.style.transition = ms && !calm() ? `transform ${ms}ms ${EASE}` : 'none';
    t.style.transform = `translateX(calc(${-100 * index}% + ${px}px))`;
  };
  useLayoutEffect(() => place(0, 340));
  useDrag(outer, 'x', {
    start: (d, e) => e.clientX - d > 20,
    move(d) {
      const edge = (index === 0 && d > 0) || (index === count - 1 && d < 0);
      place(edge ? d * 0.25 : d, 0);
    },
    end(d, v) {
      const w = outer.current?.clientWidth || 1;
      if (d < 0 && (d < -w * 0.3 || v < -0.5) && index < count - 1) onChange(index + 1);
      else if (d > 0 && (d > w * 0.3 || v > 0.5) && index > 0) onChange(index - 1);
      else place(0, 300);
    },
  });
  return (
    <div ref={outer} className={'pager ' + className} style={{ overflow: 'hidden', touchAction: 'pan-y', minHeight: 0, minWidth: 0 }}>
      <div ref={track} style={{ display: 'flex', height: '100%', willChange: 'transform' }}>
        {children.map((c, i) => (
          <div key={i} style={{ flex: '0 0 100%', minWidth: 0, minHeight: 0, height: '100%' }} inert={i !== index} aria-hidden={i !== index}>
            {c}
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * 月を横スワイプで切り替える領域。指に追従し、離すと隣の月が反対側から入ってくる。
 * 一覧の縦スクロールとは最初の8pxの向きで区別する。
 */
export function MonthSwipe({ onPrev, onNext, canNext, children, monthKey }: { onPrev: () => void; onNext: () => void; canNext: boolean; children: ReactNode; monthKey: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const dir = useRef(0);
  const set = (x: number, ms: number, opacity = 1) => {
    const el = inner.current;
    if (!el) return;
    el.style.transition = ms && !calm() ? `transform ${ms}ms ${EASE}, opacity ${ms}ms` : 'none';
    el.style.transform = x ? `translateX(${x}px)` : '';
    el.style.opacity = String(opacity);
  };
  useLayoutEffect(() => {
    if (!dir.current) return;
    const w = ref.current?.clientWidth || 300;
    set(dir.current * w * 0.3, 0, 0);
    requestAnimationFrame(() => set(0, 260, 1));
    dir.current = 0;
  }, [monthKey]);
  useDrag(ref, 'x', {
    start: (d, e) => e.clientX - d > 20 && (d > 0 || canNext),
    move(d) {
      set(d, 0, 1 - Math.min(0.5, Math.abs(d) / 600));
    },
    end(d, v) {
      const w = ref.current?.clientWidth || 300;
      if (d < 0 && (d < -w * 0.25 || v < -0.4) && canNext) {
        dir.current = 1;
        set(-w * 0.3, 140, 0);
        setTimeout(onNext, calm() ? 0 : 120);
      } else if (d > 0 && (d > w * 0.25 || v > 0.4)) {
        dir.current = -1;
        set(w * 0.3, 140, 0);
        setTimeout(onPrev, calm() ? 0 : 120);
      } else set(0, 240, 1);
    },
  });
  return (
    <div ref={ref} style={{ minHeight: 0, overflow: 'hidden', touchAction: 'pan-y', display: 'grid' }}>
      <div ref={inner} style={{ minHeight: 0, display: 'grid', willChange: 'transform' }}>
        {children}
      </div>
    </div>
  );
}

/* ───────── 長押し ───────── */
export function useLongPress(cb: () => void, ms = 450) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fired = useRef(false);
  const start = useRef<{ x: number; y: number } | null>(null);
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  return {
    onPointerDown: (e: React.PointerEvent) => {
      fired.current = false;
      start.current = { x: e.clientX, y: e.clientY };
      clear();
      timer.current = setTimeout(() => {
        fired.current = true;
        cb();
      }, ms);
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (start.current && Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > 8) clear();
    },
    onPointerUp: clear,
    onPointerCancel: clear,
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    /** 長押しの直後のクリックを無視するために使う */
    consumed: () => {
      const f = fired.current;
      fired.current = false;
      return f;
    },
  };
}

/* ───────── 表示部品 ───────── */
export function Yen({ v, sign, tone, className = '' }: { v: number; sign?: boolean; tone?: 'auto' | 'neg' | 'pos'; className?: string }) {
  const s = yen(v, { sign });
  const neg = s.startsWith('−');
  const plus = s.startsWith('+');
  const digits = s.replace(/^[−+]?¥/, '');
  const cls = tone === 'auto' ? (v < 0 ? ' neg' : v > 0 ? ' pos' : '') : tone === 'neg' ? ' neg' : tone === 'pos' ? ' pos' : '';
  return (
    <span className={'yen' + cls + (className ? ' ' + className : '')}>
      {neg ? '−' : plus ? '+' : ''}
      <span className="cur">¥</span>
      {digits}
    </span>
  );
}

export function Seg<T extends string>({ value, options, onChange, label, className = '' }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string; className?: string }) {
  return (
    <div className={'seg ' + className} role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className="switch" onClick={() => onChange(!on)} />;
}

export function Meter({ ratio, over }: { ratio: number; over?: boolean }) {
  const w = Math.max(0, Math.min(1, isFinite(ratio) ? ratio : 0));
  return (
    <div className={'meter' + (over ? ' over' : '')} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(w * 100)}>
      <i style={{ width: `${w * 100}%` }} />
    </div>
  );
}
