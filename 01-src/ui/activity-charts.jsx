import React, { useState } from 'react';
import { STATUS_TEXT } from './components.jsx';
import './activity-charts.css';

const day = 24 * 60 * 60 * 1000;
export const eventWindows = { day, week: day * 7, month: day * 30, all: 0 };
const charts = [
  { key: 'success', label: '成功' },
  { key: 'failed', label: '失败' },
  { key: 'denied', label: '已拒绝' },
  { key: 'other', label: '其他结果' },
];
const categories = [{ key: 'call', label: '实际调用' }, { key: 'library', label: '工具库操作' }];
const outcome = ({ status }) => ['success', 'failed', 'denied'].includes(status) ? status : 'other';
const hasDuration = (item) => item.category === 'call' && Number.isFinite(item.duration) && item.duration >= 0;
const formatCount = new Intl.NumberFormat('zh-CN');
const hourLabel = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dateLabel = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' });
const fullLabel = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const millis = ({ time }) => Date.parse(time);
const durationLabel = (ms) => ms >= 1000 ? (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + ' 秒' : ms + ' 毫秒';
const number = (value) => formatCount.format(value);

function groupBy(records, key) {
  const result = new Map();
  for (const record of records) {
    const label = key(record);
    result.set(label, (result.get(label) || 0) + 1);
  }
  return [...result].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'));
}

export function ActivityStats({ items }) {
  const calls = items.filter((item) => item.category === 'call');
  const completed = calls.filter((item) => ['success', 'failed', 'denied', 'cancelled', 'interrupted'].includes(item.status));
  const durations = calls.filter(hasDuration).map((item) => item.duration).sort((a, b) => a - b);
  const p95 = durations[Math.ceil(durations.length * .95) - 1];
  const values = [
    ['记录总数', number(items.length)],
    ['实际调用', number(calls.length)],
    ['调用成功率', completed.length ? Math.round(completed.filter((item) => item.status === 'success').length * 100 / completed.length) + '%' : '—'],
    ['调用 P95 耗时', p95 === undefined ? '—' : durationLabel(p95), '记录中 95% 的调用耗时位于此值以内'],
  ];
  return <dl className="activity-summary">{values.map(([label, value, hint]) =>
    <div key={label}><dt title={hint}>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

function Timeline({ items, period, cutoff, capturedAt, mixed, selection, choose }) {
  const [mode, setMode] = useState('outcome');
  const labels = mode === 'category' && mixed ? categories : charts;
  const metric = mode === 'category' && mixed ? (record) => record.category : outcome;
  const dates = items.map(millis).filter(Number.isFinite);
  const end = dates.reduce((latest, date) => Math.max(latest, date), capturedAt);
  const start = cutoff || dates.reduce((oldest, date) => Math.min(oldest, date), end - 3600000);
  const count = period === 'week' ? 7 : period === 'month' ? 10 : 8;
  const step = (end - start) / count;
  const buckets = Array.from({ length: count }, (_, index) => {
    const lo = start + index * step;
    const hi = index === count - 1 ? end + 1 : start + (index + 1) * step;
    const values = labels.map(({ key }) => items.filter((item) => metric(item) === key && millis(item) >= lo && millis(item) < hi).length);
    return { lo, hi, total: values.reduce((sum, n) => sum + n, 0), values };
  });
  const max = Math.max(1, ...buckets.map((bucket) => bucket.total));
  const short = end - start <= day ? hourLabel : dateLabel;

  return <section className="activity-chart" aria-label="记录趋势">
    <div className="activity-chart-heading"><h2>记录趋势</h2>
      {mixed && <div className="activity-chart-switch" role="group" aria-label="趋势分组">
        <button type="button" aria-pressed={mode === 'outcome'} onClick={() => setMode('outcome')}>按结果</button>
        <button type="button" aria-pressed={mode === 'category'} onClick={() => setMode('category')}>按类型</button>
      </div>}
    </div>
    <div className="activity-timeline">
      <div className="activity-chart-axis" aria-hidden="true"><span>{max}</span>{max > 1 && <span>{Math.ceil(max / 2)}</span>}<span>0</span></div>
      <div className="activity-trend-bars">
        {buckets.map(({ lo, hi, total, values }, index) => {
          const details = labels.map(({ label }, i) => label + ' ' + values[i]).join(' · ');
          const name = fullLabel.format(lo) + ' 至 ' + fullLabel.format(hi - 1);
          const key = 'time-' + lo;
          return <div className="activity-trend-column" key={lo}>
            <button type="button" aria-label={name + '，' + total + ' 条，' + details} title={name + '\n' + details}
              aria-pressed={selection?.key === key} disabled={!total}
              onClick={() => choose({ key, label: name, match: (item) => millis(item) >= lo && millis(item) < hi })}>
              <span className="activity-trend-number" style={{ bottom: total * 100 / max + '%' }}>{total || ''}</span>
              {labels.map(({ key }, i) => !!values[i] && <span key={key} className={'activity-chart-fill chart-' + key}
                style={{ height: values[i] * 100 / max + '%' }} />)}
            </button>
            <span className={'activity-trend-label' + (index % 2 ? ' activity-minor-label' : '')}>{short.format(hi - 1)}</span>
          </div>;
        })}
      </div>
    </div>
    <div className="activity-chart-legend">{labels.map(({ key, label }) =>
      <span key={key}><i className={'activity-chart-fill chart-' + key} />{label}</span>)}</div>
  </section>;
}

function Ranking({ title, rows, color = 'call', selection, choose }) {
  const max = Math.max(1, ...rows.map((item) => item.count));
  return <section className="activity-chart" aria-label={title}>
    <div className="activity-chart-heading"><h2>{title}</h2></div>
    {rows.length ? <div className="activity-rankings">{rows.map(({ key, label, count, match, tone }) =>
      <button type="button" className="activity-rank-row" key={key} aria-pressed={selection?.key === key}
        aria-label={label + '，' + count + ' 条'} title={label} onClick={() => choose({ key, label, match })}>
        <span className="activity-rank-label">{label}</span><strong>{number(count)}</strong>
        <span className="activity-rank-track"><span className={'activity-chart-fill chart-' + (tone || color)}
          style={{ width: count * 100 / max + '%' }} /></span>
      </button>)}</div> : <p className="activity-chart-empty">当前筛选暂无数据</p>}
  </section>;
}

export function ActivityCharts({ view, items, period, cutoff, capturedAt, mixed, selection, choose }) {
  const props = { selection, choose };
  const actors = groupBy(items, (item) => item.actor || '未知发起方').slice(0, 8).map(([label, count]) => ({
    key: 'actor-' + label, label, count, match: (item) => (item.actor || '未知发起方') === label,
  }));
  const results = groupBy(items, (item) => item.status || 'unknown').map(([status, count]) => ({
    key: 'outcome-' + status, label: STATUS_TEXT[status] || (status === 'unknown' ? '未知' : status), count,
    tone: outcome({ status }), match: (item) => (item.status || 'unknown') === status,
  }));
  const tools = groupBy(items.filter((item) => item.category === 'call'), (item) => item.subject || '未命名工具')
    .slice(0, 8).map(([label, count]) => ({
      key: 'tool-' + label, label, count, match: (item) => item.category === 'call' && (item.subject || '未命名工具') === label,
    }));
  const thresholds = [0, 100, 500, 1000, 5000, Infinity];
  const labels = ['少于 100 毫秒', '100 至 499 毫秒', '500 至 999 毫秒', '1 至 5 秒以内', '5 秒及以上'];
  const duration = labels.map((label, index) => {
    const match = (item) => hasDuration(item) && item.duration >= thresholds[index] && item.duration < thresholds[index + 1];
    return { key: 'duration-' + index, label, count: items.filter(match).length, match };
  }).filter((item) => item.count > 0);

  if (view === 'details' || !items.length) return null;
  return <div className="activity-chart-grid">
    {['mixed', 'trend'].includes(view) && <div className={view === 'trend' ? 'activity-chart-wide' : 'activity-chart-lead'}>
      <Timeline items={items} period={period} cutoff={cutoff} capturedAt={capturedAt} mixed={mixed} {...props} />
    </div>}
    {['mixed', 'distribution'].includes(view) && <Ranking title="结果分布" rows={results} {...props} />}
    {['mixed', 'distribution'].includes(view) && <Ranking title="发起方排行" rows={actors} {...props} />}
    {['mixed', 'distribution'].includes(view) && <Ranking title="常用工具与流程" rows={tools} {...props} />}
    {['mixed', 'latency'].includes(view) && <Ranking title="调用耗时分布" rows={duration} color="library" {...props} />}
  </div>;
}
