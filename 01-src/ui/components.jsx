import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDownToLine, ArrowDownToDot, ArrowLeft, ArrowRight, ArrowUpRight, AudioLines, Box, BookOpen, Bot, BriefcaseBusiness,
  ChartNoAxesCombined, Check, ChevronDown, ChevronLeft, ChevronRight, CircleHelp, CircleX, Clapperboard, Clipboard,
  CodeXml, Database, Download, Ellipsis, ExternalLink, File, FileCode2, FileText, Files, Film, FlaskConical, Folder,
  FolderOpen, GitBranch, Globe, Grid2X2, HardDrive, History, Image as ImageIcon, LayoutTemplate, Layers3,
  Link2, List, LoaderCircle, Menu, MessageSquare, Mouse, Plus, Plug, Puzzle, RefreshCw, Search, Send, Settings2,
  SlidersHorizontal, Sparkles, Split, SquareLibrary, Star, Terminal, Trash2, Type, Upload, WandSparkles, WifiOff,
  Workflow, X, Zap, Play, Save, PanelRight, CircleDot, Square, Clock3, Archive, CircleCheck, Code, ArrowUpFromLine,
  LockKeyhole, ShieldCheck, Copy, Eye, Laptop, FolderInput, PanelLeft, Blocks, Pencil, Maximize, ArrowDown, PanelTop, Route,
} from 'lucide-react';
import { PURPOSES, TYPES } from '../shared/catalog.mjs';

const icons = {
  'arrow-in': ArrowDownToDot, 'arrow-out': ArrowUpFromLine, left: ArrowLeft, right: ArrowRight, arrow: ArrowUpRight,
  audio: AudioLines, box: Box, book: BookOpen, bot: Bot, briefcase: BriefcaseBusiness, chart: ChartNoAxesCombined,
  check: Check, down: ChevronDown, back: ChevronLeft, chevron: ChevronRight, help: CircleHelp, error: CircleX,
  clapper: Clapperboard, clipboard: Clipboard, code: CodeXml, database: Database, download: Download,
  more: Ellipsis, external: ExternalLink, file: File, 'file-code': FileCode2, text: FileText, files: Files,
  film: Film, flask: FlaskConical, folder: Folder, 'folder-open': FolderOpen, branch: GitBranch, github: GitBranch,
  globe: Globe, grid: Grid2X2, disk: HardDrive, history: History, image: ImageIcon, layout: LayoutTemplate, layers: Layers3,
  link: Link2, list: List, loading: LoaderCircle, menu: Menu, message: MessageSquare, mouse: Mouse,
  plus: Plus, plug: Plug, puzzle: Puzzle, refresh: RefreshCw, search: Search, send: Send, settings: Settings2,
  sliders: SlidersHorizontal, sparkles: Sparkles, split: Split, library: SquareLibrary, star: Star, terminal: Terminal,
  trash: Trash2, type: Type, upload: Upload, wand: WandSparkles, offline: WifiOff, workflow: Workflow, close: X,
  zap: Zap, play: Play, save: Save, panel: PanelRight, dot: CircleDot, stop: Square, clock: Clock3, archive: Archive,
  success: CircleCheck, braces: Code, lock: LockKeyhole, shield: ShieldCheck, copy: Copy, eye: Eye, laptop: Laptop,
  'folder-input': FolderInput, 'panel-left': PanelLeft, package: Blocks, pencil: Pencil, maximize: Maximize,
  lower: ArrowDown, tab: PanelTop, route: Route, 'file-download': ArrowDownToLine,
};

export function Icon({ name, size = 18, ...props }) {
  if (name === 'github') return <img aria-hidden="true" alt="" src="/assets/github-mark.png" width={size} height={size} {...props} />;
  const Glyph = icons[name] || File;
  return <Glyph aria-hidden="true" size={size} strokeWidth={1.8} {...props} />;
}

export function TypeIcon({ type, size = 40 }) {
  const item = TYPES[type] ?? { icon: 'file', tone: 'sand' };
  return <span className={'type-icon tone-' + item.tone} style={{ '--tile-size': size }}>
    <Icon size={Math.round(size * 0.49)} name={item.icon} />
  </span>;
}

const ART_TYPES = new Set(['skill', 'mcp', 'script', 'shot', 'motion', 'prompt', 'template', 'plugin']);

export function TypeArt({ type, size = 48 }) {
  if (!ART_TYPES.has(type)) return <TypeIcon type={type} size={size} />;
  return <img className="type-art" src={'/assets/types/' + type + '.webp'} alt="" aria-hidden="true"
    width={size} height={size} loading="lazy" decoding="async" />;
}

export function Brand() {
  return <span className="brand">
    <span className="brand-mark"><Icon name="layers" size={22} /></span>
    <span className="brand-name">Agent<span>TB</span></span>
  </span>;
}

export function IconButton({ icon, label, className = '', ...props }) {
  return <button type="button" className={'icon-button ' + className} aria-label={label} title={label} {...props}>
    <Icon name={icon} size={17} />
  </button>;
}

export function Button({ icon, variant = 'default', className = '', busy = false, children, ...props }) {
  return <button type="button" className={'button button-' + variant + ' ' + className} {...props} disabled={Boolean(props.disabled || busy)}>
    {busy ? <Icon name="loading" size={16} className="spin" /> : icon && <Icon name={icon} size={16} />}
    {children}
  </button>;
}

export function Field({ label, hint, children, className = '' }) {
  return <label className={'field ' + className}><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}

export function Switch({ checked, onChange, label, disabled }) {
  return <button type="button" className={'switch' + (checked ? ' on' : '')} role="switch" title={label}
    aria-label={label} aria-checked={Boolean(checked)} disabled={disabled} onClick={() => onChange(!checked)}><span /></button>;
}

export function Blank({ icon = 'folder', title, description, action }) {
  return <div className="blank">
    <span className="blank-icon"><Icon name={icon} size={24} /></span>
    <h3>{title}</h3>
    {description && <p>{description}</p>}
    {action}
  </div>;
}

export function Notice({ title, children, variant = 'info' }) {
  return <div className={'notice notice-' + variant} role={variant === 'error' ? 'alert' : 'status'}>
    <Icon name={variant === 'error' ? 'error' : variant === 'success' ? 'success' : 'help'} size={17} />
    <div>{title && <strong>{title}</strong>}{children && <div>{children}</div>}</div>
  </div>;
}

export function Segments({ tabs, value, onChange, label }) {
  return <div className="segments" role="tablist" aria-label={label}>
    {tabs.map((tab) => <button key={tab.id} type="button" role="tab" aria-selected={value === tab.id}
      className={value === tab.id ? 'selected' : ''} onClick={() => onChange(tab.id)}>
      {tab.icon && <Icon name={tab.icon} size={15} />}{tab.label}
    </button>)}
  </div>;
}

export function overlayKeys(event, element, close) {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close();
  } else if (event.key === 'Tab' && element) {
    const focusable = [...element.querySelectorAll('button:not(:disabled),[href],input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex="0"]')]
      .filter((child) => child.offsetParent !== null);
    if (!focusable.length) { event.preventDefault(); element.focus(); return; }
    if (!element.contains(document.activeElement) || document.activeElement === element) {
      event.preventDefault();
      (event.shiftKey ? focusable.at(-1) : focusable[0]).focus();
    } else if (event.shiftKey && document.activeElement === focusable[0]) {
      event.preventDefault();
      focusable.at(-1).focus();
    } else if (!event.shiftKey && document.activeElement === focusable.at(-1)) {
      event.preventDefault();
      focusable[0].focus();
    }
  }
}

const drawerWidthKey = 'agenttb_asset_drawer_width';

function savedDrawerWidth() {
  try {
    const width = Number(localStorage.getItem(drawerWidthKey));
    return Number.isFinite(width) && width > 0 ? width : 565;
  } catch { return 565; }
}

export function Overlay({ title, subtitle, icon, onClose, children, drawer = false, wide = false, footer, busy = false, className = '', resizable = false }) {
  const dialog = useRef(null);
  const drag = useRef(null);
  const [preferredWidth, setPreferredWidth] = useState(savedDrawerWidth);
  const [viewport, setViewport] = useState(() => window.innerWidth);
  const canResize = drawer && resizable && viewport >= 740;
  const maxWidth = Math.min(1180, viewport - 200);
  const constrain = (width) => Math.max(440, Math.min(maxWidth, Math.round(width)));
  const width = constrain(preferredWidth);

  useEffect(() => {
    if (!resizable) return;
    const measure = () => setViewport(window.innerWidth);
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [resizable]);

  function saveWidth(next) {
    const value = constrain(next);
    setPreferredWidth(value);
    try { localStorage.setItem(drawerWidthKey, String(value)); } catch {}
  }
  const dismiss = useRef(null);
  dismiss.current = () => { if (!busy) onClose(); };
  useEffect(() => {
    const panel = dialog.current;
    const previous = document.activeElement;
    const topDialog = () => Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]')).at(-1);
    panel?.focus({ preventScroll: true });
    function keys(event) {
      if (topDialog() === panel) overlayKeys(event, panel, () => dismiss.current());
    }
    function keepFocus(event) {
      if (topDialog() === panel && !panel.contains(event.target)) panel.focus({ preventScroll: true });
    }
    document.addEventListener('keydown', keys, true);
    document.addEventListener('focusin', keepFocus);
    return () => {
      document.removeEventListener('keydown', keys, true);
      document.removeEventListener('focusin', keepFocus);
      if (previous?.isConnected) previous.focus?.({ preventScroll: true });
    };
  }, []);
  return createPortal(<div className={'overlay' + (drawer ? ' overlay-drawer' : '')} onMouseDown={(event) => {
    if (event.target === event.currentTarget && !busy) onClose();
  }}>
    <div className={(drawer ? 'drawer' : 'dialog') + (wide ? ' dialog-wide' : '') + ' ' + className} ref={dialog}
      role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} style={canResize ? { width } : undefined}>
      <div className="dialog-heading">
        {icon}
        <div className="dialog-titles"><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>
        <IconButton icon="close" label="关闭" onClick={onClose} disabled={busy} />
      </div>
      <div className="dialog-body">{children}</div>
      {footer && <div className="dialog-footer">{footer}</div>}
      {canResize && <div className="drawer-width-handle"
        role="separator" aria-label="调整详情面板宽度" aria-orientation="vertical"
        aria-valuemin={440} aria-valuemax={maxWidth} aria-valuenow={width} tabIndex={0}
        title="拖动或按左右方向键调整宽度，双击恢复"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          drag.current = { x: event.clientX, width };
          event.currentTarget.setPointerCapture(event.pointerId);
          event.currentTarget.focus({ preventScroll: true });
        }}
        onPointerMove={(event) => {
          if (drag.current) setPreferredWidth(constrain(drag.current.width + drag.current.x - event.clientX));
        }}
        onPointerUp={(event) => {
          if (drag.current) saveWidth(drag.current.width + drag.current.x - event.clientX);
          drag.current = null;
        }}
        onLostPointerCapture={() => { drag.current = null; }}
        onDoubleClick={() => saveWidth(565)}
        onKeyDown={(event) => {
          const step = event.shiftKey ? 96 : 24;
          const next = { ArrowLeft: width + step, ArrowRight: width - step, Home: 440, End: maxWidth }[event.key];
          if (next === undefined) return;
          event.preventDefault();
          saveWidth(next);
        }} />}
    </div>
  </div>, document.body);
}

export function TypeSelector({ value, onChange, automatic = false, customOptions = [], ...props }) {
  return <select value={value} onChange={(event) => onChange(event.target.value)} {...props}>
    {automatic && <option value="">自动识别</option>}
    {Object.entries(TYPES).filter(([key])=>key!=='resource' || value==='resource').map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}
    {!!customOptions.length && <optgroup label="自定义小类">{customOptions.map((o)=><option key={o.value} value={o.value}>{o.label}</option>)}</optgroup>}
  </select>;
}

export function PurposeChooser({ values = [], onChange }) {
  return <div className="tag-editor">
    {Object.entries(PURPOSES).map(([key, item]) => <button type="button" key={key} aria-pressed={values.includes(key)}
      onClick={() => onChange(values.includes(key) ? values.filter((entry) => entry !== key) : [...values, key])}>{item.label}</button>)}
  </div>;
}

export const STATUS_TEXT = {
  success: '成功', failed: '失败', denied: '已拒绝', skipped: '已跳过', running: '运行中', queued: '排队中',
  cancelled: '已停止', interrupted: '已中断', current: '已同步', available: '可更新', updated: '已更新',
};

export function Status({ status, text }) {
  const color = ['success', 'current', 'updated'].includes(status) ? 'green' :
    ['failed', 'denied', 'interrupted'].includes(status) ? 'red' : ['queued', 'running', 'available'].includes(status) ? 'yellow' : 'gray';
  return <span className={'status status-' + color}><i />{text || STATUS_TEXT[status] || status}</span>;
}
