import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ProductIcon } from '@/components/ProductIcon';
import { Pagination, Panel, Pill, SearchBox, TableStates, type LoadState } from '@/components/admin/ui';
import { API } from '@/services/api';
import { formatPrice } from '@/types/product';
import { AdminIcon } from '@/components/icons/AdminIcon';
import { revenueShare, salesPage, salesSummary, type SalesRow, type SalesSort } from '@/services/sales-report';
import './Sales.css';

type CategoryFilter = 'all' | 'kit' | 'membership' | 'book';

interface WorkshopTotals {
  paidAmount?: number;
  unpaidAmount?: number;
  attendedSeats?: number;
  totalRegistrations?: number;
  liveCount?: number;
}

const STATUS_LABEL: Record<string, string> = { published: 'Đang bán', draft: 'Bản nháp', archived: 'Lưu trữ' };
const CATEGORY_META: Record<string, { label: string; tone: string; color: string }> = {
  kit: { label: 'Bộ Kit', tone: 'green', color: '#2f5d3a' },
  membership: { label: 'Gói VIP', tone: 'amber', color: '#b67c19' },
  book: { label: 'Sách & Sổ tay', tone: 'blue', color: '#4d7c8a' },
  other: { label: 'Khác', tone: 'grey', color: '#7a8a80' },
};

const SORTS: Array<{ key: SalesSort; label: string }> = [
  { key: 'revenue', label: 'Doanh thu' },
  { key: 'qty', label: 'Đã bán' },
  { key: 'orders', label: 'Số đơn' },
  { key: 'name', label: 'Tên A–Z' },
];

const number = (value: number) => value.toLocaleString('vi-VN');
const percent = (value: number) => `${value.toLocaleString('vi-VN', { maximumFractionDigits: 1 })}%`;
const shortMoney = (value: number) => {
  if (value >= 1e9) return `${(Math.round(value / 1e8) / 10).toLocaleString('vi-VN')} tỷ`;
  if (value >= 1e6) return `${(Math.round(value / 1e4) / 100).toLocaleString('vi-VN')} tr`;
  if (value >= 1000) return `${Math.round(value / 1000).toLocaleString('vi-VN')}k`;
  return formatPrice(value);
};

interface Segment {
  key: string;
  label: string;
  revenue: number;
  detail: string;
  color: string;
  to?: string;
}

/** Donut chart + legend for revenue share across Kit, Workshop, VIP, Books. */
function CategoryMix({ segments, total }: { segments: Segment[]; total: number }) {
  const [hovered, setHovered] = useState<string | null>(null);
  const nonZero = segments.filter((s) => s.revenue > 0);
  const active = segments.find((s) => s.key === hovered) || null;
  const radius = 56;
  const circumference = 2 * Math.PI * radius;

  let offset = 0;
  const arcs = nonZero.map((seg) => {
    const share = total > 0 ? seg.revenue / total : 0;
    const len = share * circumference;
    const arc = { ...seg, len, offset };
    offset += len;
    return arc;
  });

  if (!total) {
    return <p className="sr-chart-empty">Chưa có dữ liệu doanh thu để vẽ biểu đồ cơ cấu.</p>;
  }

  return (
    <div className="sr-mix">
      <div className="sr-donut-wrap">
        <svg viewBox="0 0 156 156" className="sr-donut" role="img" aria-label={`Cơ cấu tổng doanh thu ${formatPrice(total)}`}>
          <circle cx="78" cy="78" r={radius} fill="none" stroke="#edf2ee" strokeWidth="22" />
          {arcs.map((arc) => (
            <circle
              key={arc.key}
              cx="78"
              cy="78"
              r={radius}
              fill="none"
              stroke={arc.color}
              strokeWidth={hovered === arc.key ? '25' : '22'}
              strokeDasharray={`${Math.max(0, arc.len - 1.5)} ${circumference}`}
              strokeDashoffset={-arc.offset}
              transform="rotate(-90 78 78)"
              style={{ transition: 'stroke-width .15s ease, opacity .15s ease', opacity: hovered && hovered !== arc.key ? 0.45 : 1, cursor: 'pointer' }}
              onMouseEnter={() => setHovered(arc.key)}
              onMouseLeave={() => setHovered(null)}
            />
          ))}
        </svg>
        <div className="sr-donut-center">
          <span>{active ? active.label : 'Tổng đã thu'}</span>
          <strong>{shortMoney(active ? active.revenue : total)}</strong>
          <small>{active ? percent(revenueShare(active.revenue, total)) : 'Toàn hệ thống'}</small>
        </div>
      </div>

      <ul className="sr-mix-legend">
        {segments.map((seg) => {
          const share = revenueShare(seg.revenue, total);
          const content = (
            <>
              <span className="sr-mix-dot" style={{ background: seg.color }} />
              <span className="sr-mix-main">
                <strong>{seg.label}</strong>
                <small>{seg.detail}</small>
              </span>
              <span className="sr-mix-val">
                <b>{formatPrice(seg.revenue)}</b>
                <em>{percent(share)}</em>
              </span>
            </>
          );
          return (
            <li
              key={seg.key}
              className={hovered === seg.key ? 'is-active' : ''}
              onMouseEnter={() => setHovered(seg.key)}
              onMouseLeave={() => setHovered(null)}
            >
              {seg.to ? <Link to={seg.to}>{content}</Link> : <div>{content}</div>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Ranked horizontal bar chart for top 6 products by revenue. */
function TopRevenue({ rows, total }: { rows: SalesRow[]; total: number }) {
  const top = useMemo(
    () =>
      rows
        .filter((r) => (r.totalRevenue || 0) > 0)
        .sort((a, b) => (b.totalRevenue || 0) - (a.totalRevenue || 0) || a.id - b.id)
        .slice(0, 6),
    [rows],
  );

  if (!top.length) return <p className="sr-chart-empty">Chưa có doanh thu sản phẩm để xếp hạng.</p>;
  const max = top[0].totalRevenue || 1;

  return (
    <div className="sr-ranked" aria-label="Sáu sản phẩm có doanh thu cao nhất">
      {top.map((r, i) => {
        const value = r.totalRevenue || 0;
        const share = revenueShare(value, total);
        const cat = CATEGORY_META[r.category || 'other'] || CATEGORY_META.other;
        return (
          <div key={r.id} className="sr-ranked-row">
            <span className={`sr-rank${i === 0 ? ' is-first' : ''}`}>{i + 1}</span>
            <span className="sr-ranked-icon">
              <ProductIcon name={r.name} species={r.speciesKey} category={r.category} size={22} />
            </span>
            <div className="sr-ranked-body">
              <div className="sr-ranked-top">
                <strong title={r.name}>{r.name}</strong>
                <span className="sr-ranked-money">{formatPrice(value)}</span>
              </div>
              <div className="sr-ranked-track">
                <span style={{ width: `${Math.max(2, (value / max) * 100)}%`, background: cat.color }} />
              </div>
              <div className="sr-ranked-sub">
                <span>{cat.label} · {number(r.totalQty || 0)} đã bán · {number(r.orderCount || 0)} đơn</span>
                <span>{percent(share)} doanh thu SP</span>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function downloadCsv(rows: SalesRow[], totalProductRevenue: number) {
  const header = ['Mã SP', 'Tên sản phẩm', 'Nhóm hàng', 'Giá niêm yết', 'Đã bán', 'Số đơn', 'Giá TB thực bán', 'Doanh thu', 'Tỷ trọng (%)', 'Trạng thái'];
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [
    header.map(esc).join(','),
    ...rows.map((r) => {
      const qty = r.totalQty || 0;
      const rev = r.totalRevenue || 0;
      const avg = qty > 0 ? Math.round(rev / qty) : 0;
      const share = revenueShare(rev, totalProductRevenue).toFixed(1);
      const cat = CATEGORY_META[r.category || 'other']?.label || 'Khác';
      return [r.id, r.name, cat, r.price || 0, qty, r.orderCount || 0, avg, rev, share, STATUS_LABEL[r.status] || r.status].map(esc).join(',');
    }),
  ];
  const blob = new Blob([`\uFEFF${lines.join('\n')}`], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `sprouty-bao-cao-ban-hang-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export default function Sales() {
  const [rows, setRows] = useState<SalesRow[]>([]);
  const [wsTotals, setWsTotals] = useState<WorkshopTotals | null>(null);
  const [state, setState] = useState<LoadState>('loading');
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<CategoryFilter>('all');
  const [onlyPublished, setOnlyPublished] = useState(true);
  const [sort, setSort] = useState<SalesSort>('revenue');
  const [page, setPage] = useState(1);
  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);
  const requestId = useRef(0);

  const load = useCallback(() => {
    const id = ++requestId.current;
    setState('loading');
    setError('');
    Promise.all([
      API.admin.products.sales(),
      API.admin.workshops.stats().catch(() => null),
    ])
      .then(([salesData, wsData]: [{ products: SalesRow[] }, { totals?: WorkshopTotals } | null]) => {
        if (id !== requestId.current) return;
        setRows(salesData.products || []);
        setWsTotals(wsData?.totals || null);
        setUpdatedAt(new Date());
        setState('ready');
      })
      .catch((err: Error) => {
        if (id !== requestId.current) return;
        setError(err.message || 'Không tải được báo cáo.');
        setState('error');
      });
  }, []);

  useEffect(load, [load]);

  const summary = useMemo(() => salesSummary(rows), [rows]);
  const publishedRows = useMemo(() => rows.filter((r) => r.status === 'published'), [rows]);
  const draftCount = rows.length - publishedRows.length;
  const sellingPublished = useMemo(() => publishedRows.filter((r) => (r.totalQty || 0) > 0).length, [publishedRows]);

  // Filter by status & category before passing to salesPage
  const scopedRows = useMemo(() => {
    return rows.filter((r) => {
      if (onlyPublished && r.status !== 'published' && (r.totalQty || 0) === 0) return false;
      if (category !== 'all' && (r.category || 'other') !== category) return false;
      return true;
    });
  }, [rows, onlyPublished, category]);

  const categoryCounts = useMemo(() => {
    const base = rows.filter((r) => !onlyPublished || r.status === 'published' || (r.totalQty || 0) > 0);
    return {
      all: base.length,
      kit: base.filter((r) => r.category === 'kit').length,
      membership: base.filter((r) => r.category === 'membership').length,
      book: base.filter((r) => r.category === 'book').length,
    };
  }, [rows, onlyPublished]);

  const result = useMemo(() => salesPage(scopedRows, search, sort, page), [scopedRows, search, sort, page]);
  useEffect(() => { setPage(result.page); }, [result.page]);

  const wsPaid = wsTotals?.paidAmount || 0;
  const wsPending = wsTotals?.unpaidAmount || 0;
  const grandTotal = summary.revenue + wsPaid;
  const avgRealizedPrice = summary.qty > 0 ? Math.round(summary.revenue / summary.qty) : 0;

  const hasWsSales = wsPaid > 0 || wsPending > 0;
  const mixSegments: Segment[] = useMemo(() => {
    const byCat = (cat: string) => {
      const list = rows.filter((r) => r.category === cat);
      return {
        revenue: list.reduce((s, r) => s + (r.totalRevenue || 0), 0),
        qty: list.reduce((s, r) => s + (r.totalQty || 0), 0),
      };
    };
    const kits = byCat('kit');
    const vip = byCat('membership');
    const books = byCat('book');
    const segments: Segment[] = [
      {
        key: 'kit',
        label: 'Bộ Kit trồng cây',
        revenue: kits.revenue,
        detail: `${number(kits.qty)} bộ đã bán`,
        color: '#2f5d3a',
        to: '/admin/orders?kind=shop',
      },
      {
        key: 'vip',
        label: 'Gói VIP Garden',
        revenue: vip.revenue,
        detail: `${number(vip.qty)} gói đã bán (không gồm VIP tặng)`,
        color: '#b67c19',
        to: '/admin/orders?kind=vip',
      },
    ];
    if (hasWsSales) {
      segments.splice(1, 0, {
        key: 'workshop',
        label: 'Workshop trải nghiệm',
        revenue: wsPaid,
        detail: wsPending > 0
          ? `${number(wsTotals?.totalRegistrations || 0)} bé đăng ký · chờ thu ${shortMoney(wsPending)}`
          : `${number(wsTotals?.attendedSeats || 0)} bé tham gia · ${number(wsTotals?.liveCount || 0)} buổi`,
        color: '#c4622d',
        to: '/admin/workshops',
      });
    }
    if (books.revenue > 0 || books.qty > 0) {
      segments.push({
        key: 'book',
        label: 'Sách & Sổ tay',
        revenue: books.revenue,
        detail: `${number(books.qty)} cuốn đã bán`,
        color: '#4d7c8a',
        to: '/admin/orders?kind=shop',
      });
    }
    return segments;
  }, [rows, wsPaid, wsPending, wsTotals, hasWsSales]);

  const loading = state === 'loading';
  const ready = state === 'ready';

  return (
    <div className="sales-report">
      <header className="sr-header">
        <div>
          <span className="sr-eyebrow">SPROUTY / BÁO CÁO KINH DOANH</span>
          <h1>Báo cáo bán hàng</h1>
          <p>{hasWsSales ? 'Hiệu quả doanh thu theo nhóm sản phẩm, từng SKU và Workshop trên toàn hệ thống.' : 'Hiệu quả doanh thu theo nhóm sản phẩm Bộ Kit và Gói VIP trên toàn hệ thống.'}</p>
        </div>
        <div className="sr-header-actions">
          <button
            className="btn btn-ghost btn-sm"
            disabled={!ready || scopedRows.length === 0}
            onClick={() => downloadCsv(scopedRows, summary.revenue)}
          >
            <AdminIcon name="download" size={16} /> Xuất CSV
          </button>
          <button className="btn btn-ghost btn-sm" onClick={load} disabled={loading}>
            <AdminIcon name="refresh" size={16} /> {loading ? 'Đang cập nhật…' : 'Làm mới'}
          </button>
        </div>
      </header>

      <div className="sr-context">
        <span className="sr-period"><AdminIcon name="calendar" size={14} /> Toàn thời gian</span>
        <span>{hasWsSales ? 'Chỉ tính đơn & vé đã thanh toán, chưa huỷ; không tính VIP cấp tặng 0đ.' : 'Chỉ tính đơn hàng đã thanh toán, chưa huỷ; không tính VIP cấp tặng 0đ.'}</span>
        {updatedAt && ready && (
          <span className="sr-updated">
            Cập nhật {updatedAt.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}
          </span>
        )}
      </div>

      {/* 4 Executive KPI Cards */}
      <section className="sr-metrics" aria-label="Tổng hợp kết quả bán hàng">
        <article className="sr-metric sr-metric-primary">
          <div className="sr-metric-head">
            <span>Tổng doanh thu toàn hệ thống</span>
            <AdminIcon name="sales" size={20} />
          </div>
          <strong className="sr-metric-val">{loading ? '—' : formatPrice(grandTotal)}</strong>
          <p>
            {hasWsSales
              ? <>Sản phẩm {formatPrice(summary.revenue)} · Workshop {formatPrice(wsPaid)}{wsPending > 0 ? ` (+${shortMoney(wsPending)} chờ thu)` : ''}</>
              : <>Bộ Kit {formatPrice(mixSegments.find((s) => s.key === 'kit')?.revenue || 0)} · VIP {formatPrice(mixSegments.find((s) => s.key === 'vip')?.revenue || 0)}</>}
          </p>
        </article>

        <article className="sr-metric">
          <div className="sr-metric-head">
            <span>Doanh thu Sản phẩm &amp; VIP</span>
            <AdminIcon name="orders" size={20} />
          </div>
          <strong className="sr-metric-val">{loading ? '—' : formatPrice(summary.revenue)}</strong>
          <p>{number(summary.qty)} sản phẩm/gói đã bán · TB {formatPrice(avgRealizedPrice)}/đơn vị</p>
        </article>

        <article className="sr-metric">
          <div className="sr-metric-head">
            <span>Sản phẩm dẫn đầu</span>
            <AdminIcon name="star" size={20} />
          </div>
          <strong className="sr-metric-val sr-metric-text" title={summary.best?.name}>
            {loading ? '—' : summary.best?.name || 'Chưa có'}
          </strong>
          <p>
            {ready && summary.best
              ? `${formatPrice(summary.best.totalRevenue || 0)} · ${percent(revenueShare(summary.best.totalRevenue || 0, summary.revenue))} doanh thu SP`
              : 'Doanh thu cao nhất'}
          </p>
        </article>

        <article className="sr-metric">
          <div className="sr-metric-head">
            <span>Độ phủ danh mục đang bán</span>
            <AdminIcon name="products" size={20} />
          </div>
          <strong className="sr-metric-val">
            {loading ? '—' : `${number(sellingPublished)}/${number(publishedRows.length)}`}
          </strong>
          <p>
            {publishedRows.length ? `${Math.round((sellingPublished / publishedRows.length) * 100)}% SKU đang bán phát sinh đơn` : 'Chưa có sản phẩm'}
            {draftCount > 0 ? ` · ${draftCount} bản nháp` : ''}
          </p>
        </article>
      </section>

      {/* 2-Column Visual Analytics */}
      <div className="sr-charts-grid">
        <Panel title="Cơ cấu doanh thu theo mảng" action={<span className="sr-panel-note">Di chuột để xem tỷ trọng</span>}>
          {loading ? (
            <div className="sr-chart-skel"><span className="ad-skel" /><span className="ad-skel" /><span className="ad-skel" /></div>
          ) : (
            <CategoryMix segments={mixSegments} total={grandTotal} />
          )}
        </Panel>

        <Panel title="Top 6 sản phẩm dẫn đầu" action={<span className="sr-panel-note">Theo doanh thu thực thu</span>}>
          {loading ? (
            <div className="sr-chart-skel"><span className="ad-skel" /><span className="ad-skel" /><span className="ad-skel" /></div>
          ) : (
            <TopRevenue rows={rows} total={summary.revenue} />
          )}
        </Panel>
      </div>

      {/* Detailed Product Breakdown Table */}
      <Panel title="Chi tiết hiệu quả từng sản phẩm" flush>
        <div className="sr-controls">
          <div className="sr-filter-row">
            <div className="sr-cats" role="tablist" aria-label="Lọc nhóm sản phẩm">
              {([
                ['all', 'Tất cả'],
                ['kit', 'Bộ Kit'],
                ['membership', 'Gói VIP'],
                ...(categoryCounts.book > 0 ? [['book', 'Sách & Sổ tay'] as [CategoryFilter, string]] : []),
              ] as Array<[CategoryFilter, string]>).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={category === key}
                  className={`sr-cat${category === key ? ' is-active' : ''}`}
                  onClick={() => { setCategory(key); setPage(1); }}
                >
                  <span>{label}</span>
                  <em>{categoryCounts[key]}</em>
                </button>
              ))}
            </div>

            {draftCount > 0 && (
              <label className="sr-draft-toggle">
                <input
                  type="checkbox"
                  checked={onlyPublished}
                  onChange={(e) => { setOnlyPublished(e.target.checked); setPage(1); }}
                />
                <span>Ẩn bản nháp chưa bán ({draftCount})</span>
              </label>
            )}
          </div>

          <div className="sr-search-row">
            <SearchBox value={search} placeholder="Tìm tên sản phẩm…" onChange={(value) => { setSearch(value); setPage(1); }} />
            <div className="sr-sorts" role="tablist" aria-label="Sắp xếp">
              {SORTS.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  role="tab"
                  aria-selected={sort === option.key}
                  className={`sr-sort${sort === option.key ? ' is-active' : ''}`}
                  onClick={() => { setSort(option.key); setPage(1); }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="sr-table-scroll" role="region" aria-label="Báo cáo doanh thu theo sản phẩm" tabIndex={0}>
          <table className="admin-table sr-table">
            <thead>
              <tr>
                <th scope="col" className="sr-col-rank">#</th>
                <th scope="col">Sản phẩm</th>
                <th scope="col">Nhóm</th>
                <th scope="col" className="sr-num">Đã bán</th>
                <th scope="col" className="sr-num">Số đơn</th>
                <th scope="col" className="sr-num">Giá TB thực bán</th>
                <th scope="col" className="sr-num">Doanh thu</th>
                <th scope="col">Tỷ trọng SP</th>
                <th scope="col">Trạng thái</th>
              </tr>
            </thead>
            <tbody>
              <TableStates
                state={state}
                error={error}
                isEmpty={result.total === 0}
                columns={9}
                emptyIcon={<AdminIcon name="chart" size={24} />}
                emptyTitle={search || category !== 'all' ? 'Không tìm thấy sản phẩm phù hợp' : 'Chưa có sản phẩm'}
                emptyHint={search || category !== 'all' ? 'Thử đổi nhóm lọc hoặc xoá từ khoá tìm kiếm.' : 'Báo cáo sẽ xuất hiện khi danh mục có sản phẩm.'}
                onRetry={load}
              />
              {ready && result.rows.map((row, idx) => {
                const qty = row.totalQty || 0;
                const rev = row.totalRevenue || 0;
                const avg = qty > 0 ? Math.round(rev / qty) : 0;
                const share = revenueShare(rev, summary.revenue);
                const none = !qty;
                const rankNo = result.from + idx;
                const cat = CATEGORY_META[row.category || 'other'] || CATEGORY_META.other;
                return (
                  <tr key={row.id} className={none ? 'is-quiet' : ''}>
                    <td className="sr-col-rank">
                      <span className={`sr-table-rank${rankNo === 1 && sort === 'revenue' && !none ? ' is-first' : ''}`}>{rankNo}</span>
                    </td>
                    <td>
                      <div className="sr-product">
                        <span className="sr-product-icon">
                          <ProductIcon name={row.name} species={row.speciesKey} category={row.category} size={24} />
                        </span>
                        <span>
                          <span className="sr-main">{row.name}</span>
                          <span className="sr-sub">Niêm yết {formatPrice(row.price || 0)}</span>
                        </span>
                      </div>
                    </td>
                    <td><Pill tone={cat.tone}>{cat.label}</Pill></td>
                    <td className="sr-num"><strong>{number(qty)}</strong></td>
                    <td className="sr-num">{number(row.orderCount || 0)}</td>
                    <td className="sr-num">{none ? '—' : formatPrice(avg)}</td>
                    <td className="sr-num sr-revenue">{none ? '—' : formatPrice(rev)}</td>
                    <td>
                      <div className="sr-share">
                        <span className="sr-share-track">
                          <span style={{ width: `${Math.min(100, share)}%`, background: cat.color }} />
                        </span>
                        <span className="sr-share-value">{percent(share)}</span>
                      </div>
                    </td>
                    <td>
                      <span className={`sr-status is-${row.status}`}>{STATUS_LABEL[row.status] || row.status}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {ready && (
          <div className="sr-foot">
            <span>
              {result.total ? `Hiển thị ${result.from}–${result.to} trong ${number(result.total)} sản phẩm` : '0 sản phẩm'}
              {search.trim() ? ' phù hợp' : ''}
            </span>
            <Pagination page={result.page} pages={result.pages} total={result.total} unit="sản phẩm" onChange={setPage} />
          </div>
        )}
      </Panel>

      <p className="sr-explainer">
        Tỷ trọng SP = doanh thu sản phẩm / tổng doanh thu sản phẩm &amp; VIP. Giá TB thực bán có thể cao hơn giá niêm yết đối với các bộ Kit có khách chọn phiên bản Smart IoT (+230.000đ). Một đơn gồm nhiều sản phẩm được tính vào cột số đơn của từng sản phẩm.
      </p>
    </div>
  );
}
