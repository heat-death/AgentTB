import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Icon } from './components.jsx';
import { bytes, safeCopy } from './api.js';

const languages = {
  md: 'Markdown', markdown: 'Markdown', mdx: 'MDX', js: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript',
  jsx: 'JavaScript · JSX', ts: 'TypeScript', tsx: 'TypeScript · JSX', json: 'JSON', jsonc: 'JSONC',
  py: 'Python', yaml: 'YAML', yml: 'YAML', toml: 'TOML', html: 'HTML', css: 'CSS',
  ps1: 'PowerShell', sh: 'Shell', bat: '批处理', cmd: '批处理',
};

export function FileTextSurface({ path, content, editing, dirty, busy, canSave, previewRef, onChange, onSave, onCancel, onCopied, onError }) {
  const [wrap, setWrap] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const [position, setPosition] = useState({ line: 1, column: 1 });
  const editor = useRef(null);
  const metrics = useMemo(() => ({
    lines: content.split('\n').length,
    size: new TextEncoder().encode(content).byteLength,
  }), [content]);
  const first = Math.max(0, Math.floor(scrollTop / 22));
  const numbers = Math.max(0, Math.min(metrics.lines - first, 40));
  const language = languages[path.split('.').at(-1).toLowerCase()] || '纯文本';

  useEffect(() => {
    setScrollTop(0);
    setPosition({ line: 1, column: 1 });
    if (editing) editor.current?.focus({ preventScroll: true });
  }, [editing, path]);

  function cursor(element) {
    const offset = element.selectionStart;
    const before = element.value.slice(0, offset);
    setPosition({
      line: before.split('\n').length,
      column: offset - before.lastIndexOf('\n'),
    });
  }

  async function copy() {
    try { await safeCopy(content); onCopied(); } catch (error) { onError(error.message); }
  }

  return <section className={'file-text-surface' + (editing ? ' file-text-editing' : '')} aria-label="文件工作区">
    <header className="file-text-toolbar">
      <div className="file-text-name"><Icon name="file-code" size={16} /><strong title={path}>{path}</strong></div>
      <div className="file-text-actions">
        <Button icon="list" aria-pressed={wrap} onClick={() => setWrap(!wrap)}>自动换行</Button>
        <Button icon="copy" onClick={copy}>复制内容</Button>
        {editing && <>
          <Button disabled={busy} onClick={onCancel}>取消修改</Button>
          <Button icon="save" variant="primary" busy={busy} disabled={!canSave} onClick={onSave}>保存本地修改</Button>
        </>}
      </div>
    </header>
    <div className={'file-text-scroll' + (wrap ? ' file-text-wrap' : '')}>
      {!wrap && <div className="file-line-gutter" aria-hidden="true">
        <div style={{ transform: 'translateY(' + (first * 22 - scrollTop) + 'px)' }}>
          {Array.from({ length: numbers }, (_, index) => <div key={first + index}>{first + index + 1}</div>)}
        </div>
      </div>}
      {editing ? <textarea ref={editor} aria-label="编辑文件内容" spellCheck="false" autoCapitalize="off" autoCorrect="off"
        wrap={wrap ? 'soft' : 'off'} value={content} readOnly={busy}
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
        onChange={(event) => { onChange(event.currentTarget.value); cursor(event.currentTarget); }}
        onSelect={(event) => cursor(event.currentTarget)}
        onKeyDown={(event) => {
          if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return;
          event.preventDefault();
          if (canSave && !busy) onSave();
        }} /> : <pre ref={previewRef} tabIndex={0} aria-label="文件预览"
        onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}>{content || '文件为空'}</pre>}
    </div>
    <footer className="file-text-status">
      <span>{language}</span><span>{metrics.lines} 行 · {bytes(metrics.size)}</span>
      {editing && <span>行 {position.line} · 列 {position.column}</span>}
      {dirty && <span className="file-unsaved-marker">未保存</span>}
      {editing && <kbd className="file-save-key">Ctrl / ⌘ + S</kbd>}
    </footer>
  </section>;
}
