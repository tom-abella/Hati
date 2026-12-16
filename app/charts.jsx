'use client';

import { useState } from 'react';
import { ACCOUNT_TYPES } from '@/lib/accounts';
import { money, moneyHidden } from '@/lib/money';

const COLORS = ['#294d3b', '#7ea88b', '#c9a227', '#c2703d', '#6b7f9e', '#a87b9b', '#8c9a6a', '#b55b5b', '#9a8f7a'];

function compactMoney(value) {
  if (moneyHidden()) return '₱••••';
  const pesos = Math.abs(value) / 100;
  const sign = value < 0 ? '−' : '';
  if (pesos >= 1_000_000) return `${sign}₱${(pesos / 1_000_000).toFixed(1)}M`;
  if (pesos >= 1_000) return `${sign}₱${(pesos / 1_000).toFixed(1)}k`;
  return `${sign}₱${Math.round(pesos)}`;
}

export function CashFlowChart({ data = [], compact = false }) {
  const [active, setActive] = useState(null);
  const width = 720;
  const height = compact ? 200 : 280;
  const margin = { top: 18, right: 18, bottom: 34, left: compact ? 48 : 56 };
  const plotWidth = width - margin.left - margin.right;
  const plotHeight = height - margin.top - margin.bottom;
  const hasActivity = data.some(row => row.income || row.expenses || row.net);
  if (!data.length || !hasActivity) return <div className="chart-empty">No activity in this range yet. Add transactions to see the trend.</div>;
  const maxValue = Math.max(0, ...data.flatMap(row => [row.income, row.expenses, row.net]));
  const minValue = Math.min(0, ...data.map(row => row.net));
  const span = maxValue - minValue || 1;
  const groupWidth = plotWidth / data.length;
  const barWidth = Math.max(3, Math.min(compact ? 14 : 22, groupWidth * 0.28));
  const x = index => margin.left + groupWidth * (index + 0.5);
  const y = value => margin.top + ((maxValue - value) / span) * plotHeight;
  const zeroY = y(0);
  const ticks = [0, 1, 2, 3, 4].map(index => minValue + (span * index) / 4);
  const row = active == null ? null : data[active];
  const tooltipWidth = 176;
  const tooltipHeight = 84;
  const tooltipX = row ? Math.min(width - tooltipWidth - 8, Math.max(margin.left, x(active) - tooltipWidth / 2)) : 0;

  return <figure className="chart-figure">
    <div className="chart-legend"><span><i className="swatch income" />Income</span><span><i className="swatch expense" />Expenses</span><span><i className="swatch net" />Net</span></div>
    <svg viewBox={`0 0 ${width} ${height}`} className="chart-svg" role="img" aria-label="Income, expenses and net balance by month">
      {ticks.map((tick, index) => <g key={index}><line x1={margin.left} y1={y(tick)} x2={width - margin.right} y2={y(tick)} className={Math.abs(tick) < 1 ? 'chart-zero' : 'chart-grid'} /><text x={margin.left - 8} y={y(tick) + 4} textAnchor="end" className="chart-axis">{compactMoney(tick)}</text></g>)}
      <line x1={margin.left} y1={zeroY} x2={width - margin.right} y2={zeroY} className="chart-zero" />
      {data.map((item, index) => <g key={item.month}>
        <rect x={x(index) - barWidth - 2} y={y(item.income)} width={barWidth} height={Math.max(0, zeroY - y(item.income))} rx="2" className="chart-bar income" />
        <rect x={x(index) + 2} y={y(item.expenses)} width={barWidth} height={Math.max(0, zeroY - y(item.expenses))} rx="2" className="chart-bar expense" />
        <text x={x(index)} y={height - 12} textAnchor="middle" className="chart-axis">{item.label}</text>
        <rect x={margin.left + groupWidth * index} y={margin.top} width={groupWidth} height={plotHeight} fill="transparent" tabIndex="0" role="img" aria-label={`${item.title}: income ${money(item.income)}, expenses ${money(item.expenses)}, net ${money(item.net)}`} onMouseEnter={() => setActive(index)} onMouseLeave={() => setActive(null)} onFocus={() => setActive(index)} onBlur={() => setActive(null)} />
      </g>)}
      <polyline points={data.map((item, index) => `${x(index)},${y(item.net)}`).join(' ')} className="chart-net-line" fill="none" />
      {data.map((item, index) => <circle key={item.month} cx={x(index)} cy={y(item.net)} r="3.5" className="chart-net-dot" />)}
      {row && <g pointerEvents="none"><rect x={tooltipX} y={margin.top + 4} width={tooltipWidth} height={tooltipHeight} rx="8" className="chart-tooltip" /><text x={tooltipX + 10} y={margin.top + 22} className="chart-tooltip-title">{row.title}</text><text x={tooltipX + 10} y={margin.top + 40} className="chart-tooltip-text">Income {money(row.income)}</text><text x={tooltipX + 10} y={margin.top + 56} className="chart-tooltip-text">Expenses {money(row.expenses)}</text><text x={tooltipX + 10} y={margin.top + 72} className="chart-tooltip-text">Net {money(row.net)}</text></g>}
    </svg>
    <table className="sr-only"><caption>Cash flow by month</caption><thead><tr><th>Month</th><th>Income</th><th>Expenses</th><th>Net</th></tr></thead><tbody>{data.map(item => <tr key={item.month}><td>{item.title}</td><td>{money(item.income)}</td><td>{money(item.expenses)}</td><td>{money(item.net)}</td></tr>)}</tbody></table>
  </figure>;
}

export function CategoryChart({ total = 0, categories = [] }) {
  const [active, setActive] = useState(null);
  if (!categories.length || total <= 0) return <div className="chart-empty">No expenses in this month yet.</div>;
  const size = 176;
  const radius = 62;
  const circumference = 2 * Math.PI * radius;
  const segments = categories.map((category, index) => ({
    category,
    index,
    length: (category.percent / 100) * circumference,
    offset: categories.slice(0, index).reduce((sum, item) => sum + (item.percent / 100) * circumference, 0),
  }));
  return <div className="category-chart">
    <svg viewBox={`0 0 ${size} ${size}`} className="donut" role="img" aria-label="Spending by category">
      <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke="#eef2ed" strokeWidth="22" />
      {segments.map(({ category, index, length, offset }) => {
        const dash = `${Math.max(0, length)} ${Math.max(0, circumference - length)}`;
        return <circle key={category.name} cx={size / 2} cy={size / 2} r={radius} fill="none" stroke={COLORS[index % COLORS.length]} strokeWidth="22" strokeDasharray={dash} strokeDashoffset={-offset} transform={`rotate(-90 ${size / 2} ${size / 2})`} opacity={active == null || active === index ? 1 : 0.35} onMouseEnter={() => setActive(index)} onMouseLeave={() => setActive(null)}><title>{`${category.name}: ${money(category.amount)} (${category.percent.toFixed(1)}%)`}</title></circle>;
      })}
      <text x={size / 2} y={size / 2 - 2} textAnchor="middle" className="donut-total">{compactMoney(total)}</text>
      <text x={size / 2} y={size / 2 + 16} textAnchor="middle" className="donut-label">spent</text>
    </svg>
    <ul className="chart-legend-list">{categories.map((category, index) => <li key={category.name} className={active === index ? 'active' : undefined} onMouseEnter={() => setActive(index)} onMouseLeave={() => setActive(null)}><i className="swatch" style={{ background: COLORS[index % COLORS.length] }} /><span className="legend-name">{category.name}</span><span className="legend-value">{money(category.amount)}<small>{category.percent.toFixed(1)}%</small></span></li>)}</ul>
  </div>;
}

export function AccountBars({ rows = [] }) {
  if (!rows.length) return <div className="chart-empty">No accounts yet. Add one under Accounts.</div>;
  return <div className="bar-list">{rows.map(row => <div key={row.id} className="bar-row"><div className="bar-head"><span>{row.name} <em>{ACCOUNT_TYPES[row.type] || row.type}</em></span><strong>{money(row.balance)}</strong></div><div className="bar-track"><span className="bar-fill" style={{ width: `${Math.max(0, Math.min(100, row.percent))}%` }} /></div></div>)}</div>;
}
