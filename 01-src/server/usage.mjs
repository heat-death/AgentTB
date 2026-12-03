import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { inside, lexicalChild } from './files.mjs';
import { insist, record, safeId, textValue } from './errors.mjs';

const materials = new Set(['resource','prompt','rule','agent','knowledge','dataset','evaluation','shot','motion','audio','media','font','model3d','template','library','engine','model','connection','workflow']);
const parentTypes = new Set(['skill','mcp','plugin','script','api','automation','command','hook']);
const states = ['independent', 'dependent', 'unknown'];
const result = (mode, reason, providers = []) => ({ mode, reason, providers });
export const usageSignature = (info) => JSON.stringify([info.mode, [...info.providers].sort()]);

export function providerKey(value) {
  return typeof value === 'string' && value.startsWith('flow:') ? 'flow:' + safeId(value.slice(5)) : safeId(value);
}

export class ToolUsage {
  constructor(store) {
    this.store = store;
    this.headers = new Map();
  }

  index() {
    const byId = new Map(this.store.list('asset').map((a) => [a.id, a]));
    const packages = new Map(this.store.list('package').map((p) => [p.id, p]));
    const peers = new Map();
    for (const asset of byId.values()) {
      if (!peers.has(asset.packageId)) peers.set(asset.packageId, []);
      peers.get(asset.packageId).push(asset);
    }
    const flows = new Map(this.store.list('flow').map((f) => [f.id, f]));
    return { byId, packages, peers, flows, suggestions: new Map(), names: new Map() };
  }

  // Read only a bounded local entry, including the owner's overlay. Resolve links before reading.
  header(asset, pkg) {
    if (!asset.file || !pkg) return '';
    const edit = asset.overlays?.[asset.file];
    const root = edit ? join(this.store.root, 'edits') : pkg.mode === 'link' ? pkg.source.root :
      pkg.snapshot ? join(this.store.root, 'objects', pkg.snapshot) : '';
    if (!root) return '';
    let fd;
    try {
      const base = realpathSync(root);
      const path = realpathSync(lexicalChild(base, edit ? safeId(edit.id) + '.txt' : asset.file));
      if (!inside(base, path)) return '';
      const info = statSync(path);
      if (!info.isFile()) return '';
      const key = [path, info.mtimeMs, info.ctimeMs, info.size].join('|');
      const cached = this.headers.get(asset.id);
      if (cached?.key === key) return cached.text;
      fd = openSync(path, 'r');
      const buf = Buffer.alloc(Math.min(info.size, 32768));
      const used = readSync(fd, buf, 0, buf.length, 0);
      const text = buf.toString('utf8', 0, used).replace(/^\uFEFF/, '');
      this.headers.set(asset.id, { key, text });
      return text;
    } catch { return ''; }
    finally { if (fd !== undefined) closeSync(fd); }
  }

  suggest(asset, ctx) {
    if (ctx.suggestions.has(asset.id)) return ctx.suggestions.get(asset.id);
    let value = this.inspect(asset, ctx);
    const saved = asset.usageEvidence;
    const pkg = ctx.packages.get(asset.packageId);
    if (saved && (saved.missingRequired && !saved.declaration && value.mode !== 'dependent' ||
        value.mode === 'unknown' && !pkg?.snapshot && pkg?.mode !== 'link')) value = saved;
    ctx.suggestions.set(asset.id, value);
    return value;
  }

  remember(context = this.index()) {
    for (const asset of context.byId.values()) {
      if (asset.type !== 'skill' || asset.archived) continue;
      const info = this.suggest(asset, context);
      if (info.declaration && info.providers.length && !info.missingRequired &&
          JSON.stringify(asset.usageEvidence) !== JSON.stringify(info)) {
        asset.usageEvidence = info;
        this.store.put('asset', asset.id, asset);
      }
    }
  }

  inspect(asset, ctx) {
    const pkg = ctx.packages.get(asset.packageId);
    const peers = ctx.peers.get(asset.packageId) || [];
    const required = (asset.dependencies || []).filter((id) => parentTypes.has(ctx.byId.get(id)?.type));
    if (required.length) return { ...result('dependent', '执行设置声明了必须就绪的工具', required), requireAll: true };

    if (asset.type === 'hook' || asset.type === 'command') {
      const plugins = peers.filter((p) => p.type === 'plugin' && this.declaresComponent(p, asset, ctx));
      if (plugins.length) return result('dependent', '插件清单或标准组件目录注册了此入口', plugins.map((p) => p.id));
    }
    if (asset.type === 'skill' && asset.subtype === 'playbook' && asset.file) return result('independent', '已登记的操作手册可单独读取');
    if (asset.type === 'skill') {
      const text = this.header(asset, pkg);
      const front = /^---\s*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
      let meta;
      try { if (front) meta = parseYaml(front[1]); } catch { /* incomplete metadata remains reviewable */ }
      const body = text.slice(front?.[0].length || 0);
      const instructions = [meta?.compatibility, meta?.description, asset.compatibility?.detail, asset.description, body].filter(Boolean).join('\n');
      const requiredLines = instructions.split(/\r?\n/).filter((line) =>
        /mcp|plugin|\bcli\b|插件|命令行工具/i.test(line) &&
        /requires?\b|required\b|must\b|only (?:via|through|with)|必须|依赖|仅(?:通过|可用|用于)|需要|专用/i.test(line) &&
        !/optional|if available|does not require|do not require|not required|无需|可选|按需|不需要|不依赖|不必/i.test(line));
      if (requiredLines.length) {
        const declaration = createHash('sha256').update(requiredLines.join('\n')).digest('hex');
        const providers = new Set();
        let unresolved = false;
        for (const line of requiredLines) {
          const candidates = [...ctx.byId.values()].filter((p) => {
            if (p.id === asset.id || !['mcp', 'plugin', 'script', 'command'].includes(p.type)) return false;
            const names = ['mcp', 'plugin'].includes(p.type) ? this.serverNames(p, ctx) : [p.name];
            return names.some((name) => {
              const term = name.trim().toLowerCase();
              if (term.length < 2 || /^(?:\.?mcp|cli|plugin|插件|命令行)$/.test(term)) return false;
              const escaped = term.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
              return new RegExp('(?:^|[^a-z0-9])' + escaped + '(?:$|[^a-z0-9])', 'i').test(line);
            });
          });
          const local = candidates.filter((p) => p.packageId === asset.packageId);
          const matches = local.length ? local : candidates;
          if (matches.length === 1) providers.add(matches[0].id);
          else unresolved = true;
        }
        const prior = asset.usageEvidence;
        if (prior?.declaration === declaration && prior.providers.length && prior.providers.some((id) => !providers.has(id))) {
          return { ...prior, reason: '此前关联的提供方已变化，请复核实际入口', missingRequired: true };
        }
        if (!providers.size) return result('unknown', '说明提到外部工具，库内尚未核实对应的提供方');
        return { ...result('dependent', unresolved ? '部分提供方尚待关联' : '使用说明明确指定了必需的提供方', [...providers]),
          declaration, requireAll: true, missingRequired: unresolved };
      }
      const optionalProvider = /独立(?:使用|运行)|(?:无需|可选|不依赖).{0,20}MCP|MCP.{0,12}可选|optional.{0,16}MCP|MCP.{0,14}optional|without (?:an? |the )?MCP/i.test(instructions);
      if (meta?.name && meta?.description && body.trim() && (optionalProvider || !/mcp__|\bMCP\b/i.test(instructions))) {
        return result('independent', 'Skill 有独立的指令正文和用途说明');
      }
    }
    if (asset.runner && !(asset.type === 'skill' && asset.runner.kind === 'mcp')) return result('independent', '已配置可直接调用的执行入口');
    if (materials.has(asset.type) && (asset.file || asset.description)) return result('independent', '可按条目单独引用或读取');
    if (asset.type === 'script' && /\.(?:py|[mc]?js|sh|ps1|cmd|bat)$/i.test(asset.file || '')) return result('independent', '有单独登记的脚本入口文件');
    if ((asset.type === 'mcp' || asset.type === 'plugin' || asset.type === 'api') &&
        (asset.file || asset.origins?.some((o) => o.installed) || asset.compatibility?.kind === 'native' && asset.compatibility.evidence && asset.compatibility.hosts?.length)) {
      return result('independent', '有独立登记的服务、扩展或宿主原生入口');
    }
    return result('unknown', '现有资料不足以确认独立用法');
  }

  serverNames(asset, ctx) {
    if (!ctx.names.has(asset.id)) {
      let names = [asset.name];
      try {
        const doc = JSON.parse(this.header(asset, ctx.packages.get(asset.packageId)));
        names = names.concat(Object.keys(doc.mcpServers || doc.mcp_servers || {}));
        if (typeof doc.name === 'string') names.push(doc.name);
      } catch { /* Some servers are configured directly in their runner. */ }
      ctx.names.set(asset.id, names.filter(Boolean));
    }
    return ctx.names.get(asset.id);
  }

  declaresComponent(plugin, entry, ctx) {
    const prefix = plugin.scope ? plugin.scope + '/' : '';
    if (!entry.file?.startsWith(prefix)) return false;
    const path = entry.file.slice(prefix.length);
    const standard = /(?:^|\/)\.(?:claude|codex|cursor)-plugin\/plugin\.json$/i.test(plugin.file || '');
    if (standard && (entry.type === 'hook' ? path === 'hooks/hooks.json' : /^commands\/[^/]+\.md$/i.test(path))) return true;
    try {
      const doc = JSON.parse(this.header(plugin, ctx.packages.get(plugin.packageId)));
      const declared = doc[entry.type === 'hook' ? 'hooks' : 'commands'];
      return [declared].flat().some((value) => typeof value === 'string' &&
        (posix.normalize(value) === path || entry.type === 'command' && path.startsWith(posix.normalize(value).replace(/\/$/, '') + '/')));
    } catch { return false; }
  }

  effective(asset, ctx) {
    return asset.usageChoice || this.suggest(asset, ctx);
  }

  target(key, ctx) {
    return key.startsWith('flow:') ? ctx.flows.get(key.slice(5)) : ctx.byId.get(key);
  }

  providerReady(id, actor, ctx, visited, execute) {
    const parent = this.target(id, ctx);
    if (!parent || parent.archived || !parent.enabled || visited.has(id)) return false;
    if (actor?.role !== 'owner' && parent.scopes !== null && !parent.scopes?.includes(actor?.id)) return false;
    if (id.startsWith('flow:')) return true;
    const pkg = ctx.packages.get(parent.packageId);
    if (!pkg || pkg.filesRemoved && !pkg.snapshot) return false;
    const external = parent.runner?.kind === 'builtin' || ['http','mcp'].includes(parent.runner?.kind) && parent.runner?.url;
    if (!external) {
      if (!pkg.snapshot && pkg.mode !== 'link') return false;
      if (parent.file && !parent.overlays?.[parent.file] && !existsSync(lexicalChild(
        pkg.mode === 'link' ? pkg.source.root : join(this.store.root,'objects',pkg.snapshot), parent.file))) return false;
    }
    if (execute && parent.runner && !parent.trusted) return false;
    return this.allowed(parent, actor, ctx, new Set([...visited, id]), execute);
  }

  allowed(asset, actor, ctx, visited = new Set([asset.id]), execute = false) {
    const info = this.effective(asset, ctx);
    if (info.mode !== 'dependent') return true;
    if (info.missingRequired) return false;
    const ready = (id) => this.providerReady(id, actor, ctx, visited, execute);
    return info.providers.length > 0 && (info.requireAll ? info.providers.every(ready) : info.providers.some(ready));
  }

  view(asset, actor, ctx) {
    const suggested = this.suggest(asset, ctx);
    const info = this.effective(asset, ctx);
    const providers = info.providers.map((id) => {
      const target = this.target(id, ctx);
      const ready = this.providerReady(id, actor, ctx, new Set([asset.id]), false);
      if (!ready && actor.role !== 'owner') return null;
      return { id, name: target?.name || '提供方已移除', kind: id.startsWith('flow:') ? 'flow' : 'asset', ready, archived: !!target?.archived, missing: !target };
    }).filter(Boolean);
    const conflict = !!asset.usageChoice && asset.usageChoice.basis !== usageSignature(suggested) &&
      (info.mode !== suggested.mode || usageSignature(info) !== usageSignature(suggested));
    return { mode: info.mode, providers, ready: this.allowed(asset, actor, ctx),
      ...(actor.role === 'owner' && { manual: !!asset.usageChoice, reason: info.reason, suggested, conflict, pinned: !!asset.usagePinned }) };
  }

  setChoice(asset, input, ctx) {
    if (input === null) { delete asset.usageChoice; return; }
    insist(record(input) && states.includes(input.mode), '请选择有效的独立性判定');
    insist(Array.isArray(input.providers) && input.providers.length <= 100, '提供方清单无效');
    const providers = [...new Set(input.providers.map(providerKey))];
    insist(input.mode !== 'dependent' || providers.length || this.effective(asset, ctx).mode === 'dependent',
      '请至少选择一个提供方');
    const seen = new Set();
    const reachesSelf = (id) => {
      if (id === asset.id) return true;
      if (seen.has(id) || id.startsWith('flow:')) return false;
      seen.add(id);
      const parent = ctx.byId.get(id);
      return parent && this.effective(parent, ctx).providers.some(reachesSelf);
    };
    for (const id of providers) {
      const target = this.target(id, ctx);
      insist(target && !target.archived || this.effective(asset, ctx).providers.includes(id), '提供方已失效，请刷新后选择');
      insist(!reachesSelf(id), '提供方不能构成循环引用');
    }
    asset.usageChoice = { mode: input.mode, providers, reason: textValue(input.reason, 400) || '所有者手动确认',
      basis: usageSignature(this.suggest(asset, ctx)) };
  }
}
