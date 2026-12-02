import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ProductIcon } from '@/components/ProductIcon';
import { MeterBar, Panel, Pill } from '@/components/admin/ui';
import { API } from '@/services/api';
import { ORDER_STATUS_VN, ORDER_STATUSES, shortOrderId, type OrderStatus } from '@/types/order';
import { formatPrice } from '@/types/product';
import { AdminIcon, type AdminIconName } from '@/components/icons/AdminIcon';
import './Dashboard.css';

type Metric = { value: number; previous: number; change: number | null };
type Day = {
  date: string;
  revenue: number;
  shopRevenue?: number;
  vipRevenue?: number;
  workshopRevenue?: number;
  orders: number;
  workshopBookings?: number;
};
type WorkshopItem = {
  id: string;
  title: string;
  dateTime: string;
  endTime?: string | null;
  location: string;
  capacity: number;
  seatsTaken?: number;
  attendedSeats?: number;
  families?: number;
  paidAmount?: number;
  unpaidAmount?: number;
  _count: { registrations: number };
};
type RatingSummary = { average: number; count: number } | null;

interface Stats {
  period: { days: number; start: string; end: string; previousStart: string; previousEnd: string };
  updatedAt: string;
  metrics: Record<'revenue' | 'orders' | 'customers' | 'average', Metric>;
  streams?: {
    shop: { revenue: number; previousRevenue: number; change: number | null; paidOrders: number; units: number };
    vip: { revenue: number; previousRevenue: number; change: number | null; paidOrders: number; units: number; activeMembers: number };
    workshop: { revenue: number; previousRevenue: number; change: number | null; paidBookings: number; paidSeats: number; pendingAmount: number; lifetimePaidAmount: number };
  };
  overview: {
    customers: number;
    activeVip?: number;
    totalBuyers?: number;
    repeatBuyers?: number;
    products: number;
    paidOrders: number;
    orderRevenue?: number;
    workshopRevenue?: number;
  };
  workshops?: {
    totalSessions: number;
    upcomingCount: number;
    pastCount: number;
    unstaffedCount: number;
    totalCapacity: number;
    bookedSeats: number;
    families: number;
    attendedSeats: number;
    pastBookedSeats: number;
    attendanceRate: number;
    paidAmount: number;
    lifetimePaidAmount: number;
    pendingAmount: number;
    rating: RatingSummary;
    recentPast: WorkshopItem[];
  };
  quality?: {
    productRating: RatingSummary;
    workshopRating: RatingSummary;
    deliveredOrders: number;
    reviewedOrders: number;
  };
  attention: { unpaidOrders: number; draftProducts: number; draftPosts: number; pendingBookings: number; unstaffedWorkshops?: number };
  revenueByDay: Day[];
  topProducts: Array<{ id: number; name: string; category?: string; qty: number; revenue: number }>;
  ordersByStatus: Partial<Record<OrderStatus, number>>;
  recentOrders: Array<{ id: string; shippingName: string; total: number; createdAt: string; paidAt: string | null; status: OrderStatus; kind?: 'shop' | 'vip' }>;
  upcomingWorkshops: WorkshopItem[];
  activity: Array<{ id: string; action: string; createdAt: string; actor: { name: string } }>;
}

const tones: Record<OrderStatus, string> = { pending: 'amber', processing: 'blue', shipped: 'orange', delivered: 'green', cancelled: 'rose' };
const n = (value: number) => value.toLocaleString('vi-VN');
const shortMoney = (value: number) => {
  if (value >= 1e9) return `${n(Math.round(value / 1e8) / 10)} tỷ`;
  if (value >= 1e6) return `${n(Math.round(value / 1e4) / 100)} tr`;
  if (value >= 1000) return `${n(Math.round(value / 1000))}k`;
  return formatPrice(value);
};
const date = (value: string, time = false) =>
  new Date(value).toLocaleString('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    day: '2-digit',
    month: '2-digit',
    ...(time ? { hour: '2-digit', minute: '2-digit' } : { year: 'numeric' }),
  });
const axisMoney = (value: number) =>
  value >= 1e9 ? `${n(Math.round(value / 1e8) / 10)} tỷ`
    : value >= 1e6 ? `${n(Math.round(value / 1e5) / 10)} tr`
    : value >= 1000 ? `${n(Math.round(value / 1000))} nghìn`
    : n(value);
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);

const actionLabels: Record<string, string> = {
  'user.create': 'Tạo tài khoản',
  'user.update': 'Cập nhật tài khoản',
  'user.password.change': 'Đổi mật khẩu',
  'user.password.reset': 'Đặt lại mật khẩu',
  'user.grant_vip': 'Cấp tặng VIP',
  'user.revoke_vip': 'Thu hồi VIP tặng',
  'order.marked_paid': 'Ghi nhận thanh toán',
  'order.status.updated': 'Cập nhật giao hàng',
  'order.shipping.updated': 'Khách đổi địa chỉ giao',
  'order.received': 'Khách xác nhận đã nhận hàng',
  'product.create': 'Thêm sản phẩm',
  'product.update': 'Cập nhật sản phẩm',
  'product.delete': 'Xóa sản phẩm',
  'workshop.create': 'Tạo workshop',
  'workshop.update': 'Cập nhật workshop',
  'workshop.delete': 'Xóa workshop',
  'workshop.staff.updated': 'Phân công nhân viên workshop',
  'review.reply': 'Phản hồi đánh giá',
  'review.reply.remove': 'Gỡ phản hồi đánh giá',
  'review.hide': 'Ẩn đánh giá',
  'review.show': 'Hiện lại đánh giá',
  'review.workshop.reply': 'Phản hồi đánh giá workshop',
  'review.workshop.reply.remove': 'Gỡ phản hồi đánh giá workshop',
  'review.workshop.hide': 'Ẩn đánh giá workshop',
  'review.workshop.show': 'Hiện lại đánh giá workshop',
  'blog.create': 'Tạo bài viết',
  'blog.update': 'Cập nhật bài viết',
  'user_image.hidden': 'Ẩn ảnh khách hàng',
};

function Empty({ children }: { children: React.ReactNode }) {
  return <div className="db-empty"><AdminIcon name="inbox" size={26} /><p>{children}</p></div>;
}

function More({ to, children = 'Xem tất cả' }: { to: string; children?: React.ReactNode }) {
  return <Link className="db-more" to={to}>{children}<AdminIcon name="arrow-right" size={15} /></Link>;
}

function ChangeBadge({ change }: { change: number | null }) {
  return (
    <span className={`db-change ${change === null || change === 0 ? 'neutral' : change > 0 ? 'up' : 'down'}`}>
      {change === null ? 'Chưa có mốc so sánh' : `${change > 0 ? '+' : ''}${n(change)}%`}
    </span>
  );
}

function MetricCard({ title, icon, metric, money, accent, detail }: {
  title: string;
  icon: AdminIconName;
  metric: Metric;
  money?: boolean;
  accent?: boolean;
  detail: string;
}) {
  return (
    <article className={`db-metric${accent ? ' db-metric-primary' : ''}`}>
      <div className="db-metric-title"><span>{title}</span><AdminIcon name={icon} size={21} /></div>
      <strong className="db-metric-value">{money ? formatPrice(metric.value) : n(metric.value)}</strong>
      <div className="db-metric-comparison">
        <ChangeBadge change={metric.change} />
        <span>so với kỳ trước</span>
      </div>
      <p>{detail}</p>
    </article>
  );
}

function RevenueChart({ points }: { points: Day[] }) {
  const [selected, setSelected] = useState(points.length - 1);
  const index = Math.max(0, Math.min(selected, points.length - 1));
  const active = points[index];
  const max = Math.max(1, ...points.map((point) => point.revenue));
  const x = (i: number) => 62 + (i / Math.max(1, points.length - 1)) * 626;
  const y = (value: number) => 185 - (value / max) * 151;
  const line = points.map((point, i) => `${i ? 'L' : 'M'}${x(i)},${y(point.revenue)}`).join(' ');
  const total = points.reduce((sum, point) => sum + point.revenue, 0);
  const activeShop = active?.shopRevenue ?? 0;
  const activeVip = active?.vipRevenue ?? 0;
  const activeWs = active?.workshopRevenue ?? 0;
  const activeCountParts: string[] = [];
  if (active?.orders) activeCountParts.push(`${active.orders} đơn`);
  if (active?.workshopBookings) activeCountParts.push(`${active.workshopBookings} vé workshop`);

  return (
    <div className="db-chart">
      <div className="db-chart-caption">
        <div>
          <span>Tổng doanh thu trong kỳ (3 mảng)</span>
          <strong>{formatPrice(total)}</strong>
        </div>
        <div className="db-chart-selected" aria-live="polite">
          <span>{active?.date.split('-').reverse().join('/')}</span>
          <strong>{formatPrice(active?.revenue || 0)}</strong>
          <small>
            {activeCountParts.length ? activeCountParts.join(' · ') : 'Không có giao dịch'}
            {(activeShop > 0 || activeVip > 0 || activeWs > 0) && (
              <>
                {' · '}
                {[
                  activeShop > 0 ? `Shop ${shortMoney(activeShop)}` : '',
                  activeVip > 0 ? `VIP ${shortMoney(activeVip)}` : '',
                  activeWs > 0 ? `WS ${shortMoney(activeWs)}` : '',
                ].filter(Boolean).join(' + ')}
              </>
            )}
          </small>
        </div>
      </div>

      {total === 0 && <p className="db-chart-zero">Chưa có doanh thu trong khoảng thời gian này.</p>}

      <svg
        viewBox="0 0 720 225"
        role="img"
        aria-label={`Tổng doanh thu từng ngày (Shop, VIP và Workshop), tổng ${formatPrice(total)}. Dùng thanh chọn ngày bên dưới để xem chi tiết.`}
        onPointerMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          setSelected(
            Math.round(
              Math.max(0, Math.min(1, (((event.clientX - box.left) / box.width) * 720 - 62) / 626)) *
                (points.length - 1),
            ),
          );
        }}
      >
        <defs>
          <linearGradient id="db-revenue-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#2f5d3a" stopOpacity=".22" />
            <stop offset="100%" stopColor="#2f5d3a" stopOpacity=".015" />
          </linearGradient>
        </defs>
        {[0, 0.5, 1].map((tick) => (
          <g key={tick}>
            <line x1="62" x2="688" y1={y(max * tick)} y2={y(max * tick)} stroke="#e6eee9" strokeDasharray="4 5" />
            <text x="52" y={y(max * tick) + 4} textAnchor="end">{axisMoney(total ? max * tick : 0)}</text>
          </g>
        ))}
        <path d={`${line} L688,185 L62,185 Z`} fill="url(#db-revenue-fill)" />
        <path d={line} stroke="#2f5d3a" strokeWidth="3" fill="none" strokeLinejoin="round" strokeLinecap="round" />
        {active && (
          <>
            <line x1={x(index)} x2={x(index)} y1="30" y2="185" stroke="#96bbaa" strokeDasharray="4 4" />
            <circle cx={x(index)} cy={y(active.revenue)} r="5" fill="#2f5d3a" stroke="white" strokeWidth="3" />
          </>
        )}
        {[0, Math.floor((points.length - 1) / 2), points.length - 1].map((i) => (
          <text key={i} x={x(i)} y="214" textAnchor="middle">
            {points[i]?.date.slice(5).split('-').reverse().join('/')}
          </text>
        ))}
      </svg>

      <label className="db-chart-control">
        Xem từng ngày
        <input
          type="range"
          min={0}
          max={points.length - 1}
          value={index}
          onChange={(event) => setSelected(Number(event.target.value))}
          aria-label="Chọn ngày xem doanh thu"
          aria-valuetext={`${active?.date}: ${formatPrice(active?.revenue || 0)}`}
        />
      </label>
      <p className="db-muted">Bao gồm đơn hàng Cửa hàng, gói VIP và vé Workshop đã thanh toán · Giờ Việt Nam (UTC+7)</p>
    </div>
  );
}

export default function Dashboard() {
  const [days, setDays] = useState(30);
  const [stats, setStats] = useState<Stats | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');
  const request = useRef(0);

  const load = useCallback(() => {
    const id = ++request.current;
    setState('loading');
    API.admin.stats({ days: String(days) })
      .then((data: Stats) => {
        if (id !== request.current) return;
        if (!data?.metrics || !data?.attention || !data?.overview || !data?.period) {
          setError('Máy chủ đang chạy phiên bản cũ, chưa có số liệu cho dashboard mới. Hãy deploy lại backend rồi bấm Thử lại.');
          setState('error');
          return;
        }
        setStats(data);
        setState('ready');
      })
      .catch((err: Error) => {
        if (id === request.current) {
          setError(err.message || 'Không tải được dashboard.');
          setState('error');
        }
      });
  }, [days]);

  useEffect(load, [load]);

  const totalOrders = ORDER_STATUSES.reduce((sum, status) => sum + (stats?.ordersByStatus[status] || 0), 0);
  const shopStream = stats?.streams?.shop;
  const vipStream = stats?.streams?.vip;
  const wsStream = stats?.streams?.workshop;
  const wsSummary = stats?.workshops;
  const quality = stats?.quality;

  const hasWsRev = !!(wsStream && (wsStream.revenue > 0 || wsStream.paidSeats > 0 || wsStream.pendingAmount > 0));
  const totalStreamRev = (shopStream?.revenue || 0) + (vipStream?.revenue || 0) + (hasWsRev ? wsStream?.revenue || 0 : 0);
  const orderRevForTop = stats?.overview.orderRevenue ?? stats?.metrics.revenue.value ?? 1;
  const repeatRate = stats?.overview.totalBuyers
    ? Math.round(((stats.overview.repeatBuyers || 0) / stats.overview.totalBuyers) * 1000) / 10
    : 0;
  const reviewCoveragePct = quality?.deliveredOrders
    ? Math.round((quality.reviewedOrders / quality.deliveredOrders) * 100)
    : 0;

  const tasks: Array<{ title: string; count: number; icon: AdminIconName; to: string; note: string }> = stats ? [
    { title: 'Đơn chưa thanh toán', count: stats.attention.unpaidOrders, icon: 'card', to: '/admin/orders?payment=unpaid', note: 'Kiểm tra và đối soát giao dịch' },
    {
      title: stats.attention.unstaffedWorkshops ? 'Workshop chưa có người trực' : 'Đăng ký workshop chờ xác nhận',
      count: stats.attention.unstaffedWorkshops || stats.attention.pendingBookings,
      icon: stats.attention.unstaffedWorkshops ? 'workshop' : 'ticket',
      to: '/admin/workshops',
      note: stats.attention.unstaffedWorkshops ? 'Cần phân công nhân viên trước giờ mở lớp' : 'Của các buổi workshop sắp tới',
    },
    { title: 'Sản phẩm đang soạn', count: stats.attention.draftProducts, icon: 'products', to: '/admin/products', note: 'Rà soát nội dung trước khi bán' },
    { title: 'Bài viết bản nháp', count: stats.attention.draftPosts, icon: 'blog', to: '/admin/blog', note: 'Hoàn thiện và duyệt nội dung' },
  ] : [];

  return (
    <div className="admin-dashboard">
      <header className="db-header">
        <div>
          <span className="db-eyebrow">SPROUTY / TRUNG TÂM QUẢN TRỊ</span>
          <h1>Tổng quan kinh doanh</h1>
          <p>Toàn cảnh doanh thu Cửa hàng, Gói VIP, Workshop cùng đơn hàng và đánh giá thực tế.</p>
        </div>
        <div className="db-header-actions">
          <div className="db-period" role="group" aria-label="Khoảng thời gian báo cáo">
            {[7, 30, 90].map((value) => (
              <button key={value} aria-pressed={days === value} className={days === value ? 'active' : ''} onClick={() => setDays(value)}>
                {value} ngày
              </button>
            ))}
          </div>
          <button className="btn btn-ghost btn-sm" onClick={load} disabled={state === 'loading'}>
            <AdminIcon name="refresh" size={16} />Làm mới
          </button>
        </div>
      </header>

      {state === 'loading' && (
        <div className="db-loading" role="status">
          <div className="db-skeleton-grid">{[1, 2, 3, 4].map((i) => <div key={i} />)}</div>
          <p>Đang tổng hợp dữ liệu dashboard…</p>
        </div>
      )}

      {state === 'error' && (
        <div className="db-error" role="alert">
          <AdminIcon name="alert" size={25} />
          <h2>Chưa tải được số liệu</h2>
          <p>{error}</p>
          <button className="btn btn-primary" onClick={load}>Thử lại</button>
        </div>
      )}

      {state === 'ready' && stats && (
        <>
          <div className="db-period-note">
            <span><AdminIcon name="calendar" size={16} />{date(stats.period.start)} – {date(stats.period.end)}</span>
            <span>Cập nhật {date(stats.updatedAt, true)} · UTC+7</span>
          </div>

          {/* Row 1: 4 Executive KPIs */}
          <section className="db-metrics" aria-label="Chỉ số kinh doanh trong kỳ">
            <MetricCard
              title="Tổng doanh thu (3 mảng)"
              icon="sales"
              metric={stats.metrics.revenue}
              money
              accent
              detail={
                shopStream && vipStream && wsStream
                  ? `Shop ${shortMoney(shopStream.revenue)} · VIP ${shortMoney(vipStream.revenue)} · Workshop ${shortMoney(wsStream.revenue)}`
                  : `${n(stats.overview.paidOrders)} đơn đã thanh toán trong kỳ`
              }
            />
            <MetricCard
              title="Đơn hàng mới"
              icon="orders"
              metric={stats.metrics.orders}
              detail={`${n(stats.overview.paidOrders)} đơn đã thanh toán${wsStream ? ` · ${n(wsStream.paidSeats)} bé trả workshop` : ''}`}
            />
            <MetricCard
              title="Khách hàng mới"
              icon="users"
              metric={stats.metrics.customers}
              detail={`Tổng ${n(stats.overview.customers)} khách · ${n(stats.overview.activeVip || 0)} VIP hoạt động`}
            />
            <MetricCard
              title="Giá trị đơn trung bình"
              icon="chart"
              metric={stats.metrics.average}
              money
              detail={
                quality?.productRating || quality?.workshopRating
                  ? `SP ${quality.productRating ? `${quality.productRating.average.toLocaleString('vi-VN')}★` : '—'} · Workshop ${quality.workshopRating ? `${quality.workshopRating.average.toLocaleString('vi-VN')}★` : '—'}`
                  : 'Doanh thu đơn hàng / số đơn đã trả'
              }
            />
          </section>

          <p className="db-definition">
            {hasWsRev
              ? 'Tổng doanh thu gồm đơn hàng Cửa hàng, Gói VIP và vé Workshop đã thanh toán, chưa hủy (không tính VIP tặng 0đ).'
              : 'Tổng doanh thu gồm đơn hàng Cửa hàng Bộ Kit và Gói VIP đã thanh toán, chưa hủy (không tính VIP tặng 0đ).'}
            {wsStream && wsStream.pendingAmount > 0 ? ` Ngoài ra còn ${formatPrice(wsStream.pendingAmount)} chờ thu tại lớp workshop.` : ''}
            {' '}So sánh với {date(stats.period.previousStart)} – {date(stats.period.previousEnd)}.
          </p>

          {/* Row 2: Revenue Stream Breakdown */}
          {shopStream && vipStream && wsStream && (
            <Panel
              title={hasWsRev ? 'Cơ cấu doanh thu theo 3 mảng kinh doanh' : 'Cơ cấu doanh thu theo 2 mảng kinh doanh'}
              action={
                <span className="db-small-badge">
                  {formatPrice(totalStreamRev)} đã thu{wsStream.pendingAmount > 0 ? ` · +${shortMoney(wsStream.pendingAmount)} chờ thu` : ''}
                </span>
              }
            >
              <div className="db-stream-bar" aria-hidden="true">
                <span className="is-shop" style={{ width: `${pct(shopStream.revenue, totalStreamRev)}%` }} />
                {hasWsRev && <span className="is-ws" style={{ width: `${pct(wsStream.revenue, totalStreamRev)}%` }} />}
                <span className="is-vip" style={{ width: `${pct(vipStream.revenue, totalStreamRev)}%` }} />
              </div>

              <div className={`db-stream-grid${hasWsRev ? '' : ' is-two'}`}>
                <Link className="db-stream-card is-shop" to="/admin/orders?kind=shop">
                  <div className="db-stream-head">
                    <span className="db-stream-tag"><i />Cửa hàng Bộ Kit</span>
                    <span className="db-stream-pct">{n(pct(shopStream.revenue, totalStreamRev))}%</span>
                  </div>
                  <strong className="db-stream-money">{formatPrice(shopStream.revenue)}</strong>
                  <div className="db-stream-meta">
                    <span>{n(shopStream.paidOrders)} đơn đã trả · {n(shopStream.units)} sản phẩm</span>
                    <ChangeBadge change={shopStream.change} />
                  </div>
                </Link>

                {hasWsRev && (
                  <Link className="db-stream-card is-ws" to="/admin/workshops">
                    <div className="db-stream-head">
                      <span className="db-stream-tag"><i />Workshop trải nghiệm</span>
                      <span className="db-stream-pct">{n(pct(wsStream.revenue, totalStreamRev))}%</span>
                    </div>
                    <strong className="db-stream-money">{formatPrice(wsStream.revenue)}</strong>
                    <div className="db-stream-meta">
                      <span>
                        {n(wsStream.paidSeats)} bé trả trong kỳ
                        {wsStream.pendingAmount > 0 ? ` · chờ thu ${shortMoney(wsStream.pendingAmount)}` : ''}
                      </span>
                      <ChangeBadge change={wsStream.change} />
                    </div>
                  </Link>
                )}

                <Link className="db-stream-card is-vip" to="/admin/orders?kind=vip">
                  <div className="db-stream-head">
                    <span className="db-stream-tag"><i />Gói VIP Garden</span>
                    <span className="db-stream-pct">{n(pct(vipStream.revenue, totalStreamRev))}%</span>
                  </div>
                  <strong className="db-stream-money">{formatPrice(vipStream.revenue)}</strong>
                  <div className="db-stream-meta">
                    <span>{n(vipStream.paidOrders)} gói bán · {n(vipStream.activeMembers)} VIP đang dùng</span>
                    <ChangeBadge change={vipStream.change} />
                  </div>
                </Link>
              </div>
            </Panel>
          )}

          {/* Row 3: Combined Revenue Trend + Orders & Quality */}
          <div className="db-main-grid">
            <Panel title="Xu hướng tổng doanh thu" action={<More to="/admin/sales">Báo cáo chi tiết</More>}>
              <RevenueChart key={days} points={stats.revenueByDay} />
            </Panel>

            <Panel title="Đơn hàng &amp; chất lượng" action={<span className="db-small-badge">{n(totalOrders)} đơn trong kỳ</span>}>
              <p className="db-muted">Trạng thái hiện tại của các đơn được đặt trong {days} ngày qua.</p>
              <div className="db-status-stack" aria-hidden="true">
                {ORDER_STATUSES.map((status) => (
                  <span
                    className={`db-status-${status}`}
                    key={status}
                    style={{ width: `${totalOrders ? ((stats.ordersByStatus[status] || 0) / totalOrders) * 100 : 0}%` }}
                  />
                ))}
              </div>
              {ORDER_STATUSES.map((status) => (
                <Link className="db-status-row" to={`/admin/orders?status=${status}`} key={status}>
                  <span><i className={`db-status-${status}`} />{ORDER_STATUS_VN[status]}</span>
                  <strong>{n(stats.ordersByStatus[status] || 0)}</strong>
                  <small>{totalOrders ? Math.round(((stats.ordersByStatus[status] || 0) / totalOrders) * 100) : 0}%</small>
                </Link>
              ))}

              {quality && (
                <div className="db-quality-grid">
                  <Link to="/admin/reviews" className="db-quality-tile">
                    <span>Độ phủ đánh giá</span>
                    <strong>{reviewCoveragePct}%</strong>
                    <small>{n(quality.reviewedOrders)}/{n(quality.deliveredOrders)} đơn giao</small>
                  </Link>
                  <Link to="/admin/reviews" className="db-quality-tile">
                    <span>Đánh giá SP / WS</span>
                    <strong>
                      {quality.productRating ? quality.productRating.average.toLocaleString('vi-VN', { minimumFractionDigits: 1 }) : '—'}
                      {' / '}
                      {quality.workshopRating ? quality.workshopRating.average.toLocaleString('vi-VN', { minimumFractionDigits: 1 }) : '—'}
                    </strong>
                    <small>{n(quality.productRating?.count || 0)} SP · {n(quality.workshopRating?.count || 0)} WS</small>
                  </Link>
                  <Link to="/admin/users" className="db-quality-tile">
                    <span>Khách mua lặp lại</span>
                    <strong>{n(repeatRate)}%</strong>
                    <small>{n(stats.overview.repeatBuyers || 0)}/{n(stats.overview.totalBuyers || 0)} khách Shop</small>
                  </Link>
                </div>
              )}
            </Panel>
          </div>

          {/* Row 4: Operational Action Queue */}
          <section className="db-work-section" aria-labelledby="db-work-title">
            <div className="db-section-heading">
              <div>
                <h2 id="db-work-title">Ưu tiên quản trị</h2>
                <p>Tình hình hiện tại trên toàn hệ thống, không phụ thuộc bộ lọc thời gian.</p>
              </div>
              <span className="db-live-dot">Hiện tại</span>
            </div>
            <div className="db-task-grid">
              {tasks.map((task) => (
                <Link className="db-task" to={task.to} key={task.title}>
                  <span className="db-task-top">
                    <AdminIcon name={task.icon} size={20} />
                    <strong>{n(task.count)}</strong>
                  </span>
                  <h3>{task.title}</h3>
                  <p>{task.note}</p>
                  <span className="db-task-link">Mở quản lý<AdminIcon name="arrow-right" size={15} /></span>
                </Link>
              ))}
            </div>
          </section>

          {/* Row 5: Top 5 Products + Workshops Performance & Schedule */}
          <div className="db-main-grid">
            <Panel title="Top 5 sản phẩm theo doanh thu" action={<More to="/admin/sales">Xem báo cáo</More>}>
              <p className="db-muted">Xếp hạng trong {days} ngày đang chọn (Cửa hàng &amp; Gói VIP).</p>
              {!stats.topProducts.length && <Empty>Chưa có sản phẩm được thanh toán trong kỳ.</Empty>}
              {stats.topProducts.map((product, i) => (
                <div className="db-product" key={product.id}>
                  <span className={`db-rank${i === 0 ? ' first' : ''}`}>{i + 1}</span>
                  <ProductIcon name={product.name} size={28} />
                  <div className="db-product-main">
                    <div className="db-product-name-row">
                      <strong>{product.name}</strong>
                      {product.category === 'membership' && <Pill tone="amber">VIP</Pill>}
                    </div>
                    <MeterBar value={product.revenue} max={orderRevForTop || 1} tone="green" />
                    <small>{n(product.qty)} sản phẩm · {n(pct(product.revenue, orderRevForTop))}% doanh thu đơn hàng</small>
                  </div>
                  <strong className="db-product-money">{formatPrice(product.revenue)}</strong>
                </div>
              ))}
            </Panel>

            <Panel title={hasWsRev ? 'Tổng quan & lịch Workshop' : 'Lịch Workshop sắp tới'} action={<More to="/admin/workshops">Quản lý</More>}>
              {wsSummary && (hasWsRev || wsSummary.lifetimePaidAmount > 0 || wsSummary.pastBookedSeats > 0) && (
                <div className="db-ws-kpis">
                  <div>
                    <span>Đã thu (toàn hệ thống)</span>
                    <strong>{formatPrice(wsSummary.lifetimePaidAmount)}</strong>
                    <small>{wsSummary.pendingAmount > 0 ? `Chờ thu ${formatPrice(wsSummary.pendingAmount)}` : 'Không còn nợ tại lớp'}</small>
                  </div>
                  <div>
                    <span>Bé đã tham gia</span>
                    <strong>{n(wsSummary.attendedSeats)}/{n(wsSummary.pastBookedSeats)}</strong>
                    <small>{wsSummary.attendanceRate}% có mặt · {wsSummary.pastCount} buổi đã qua</small>
                  </div>
                  <div>
                    <span>Lịch hiện có</span>
                    <strong>{n(wsSummary.totalSessions)} buổi</strong>
                    <small>{wsSummary.upcomingCount} sắp tới · {wsSummary.families} gia đình</small>
                  </div>
                </div>
              )}

              {wsSummary && wsSummary.recentPast.length > 0 && (
                <>
                  <div className="db-ws-group-label">Đã diễn ra gần đây</div>
                  {[...wsSummary.recentPast]
                    .sort((a, b) => Number((b.seatsTaken || 0) > 0) - Number((a.seatsTaken || 0) > 0))
                    .slice(0, 2)
                    .map((workshop) => (
                    <Link className="db-workshop is-past" to="/admin/workshops" key={workshop.id}>
                      <div className="db-date-block is-past">
                        <strong>{new Date(workshop.dateTime).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit' })}</strong>
                        <span>Th{new Date(workshop.dateTime).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', month: '2-digit' })}</span>
                      </div>
                      <div>
                        <h3>{workshop.title}</h3>
                        <p>{workshop.location || 'Chưa có địa điểm'} · {n(workshop.attendedSeats || 0)}/{n(workshop.seatsTaken || 0)} bé có mặt</p>
                        <small>
                          Đã thu <b>{formatPrice(workshop.paidAmount || 0)}</b>
                          {workshop.unpaidAmount ? ` · chờ thu ${formatPrice(workshop.unpaidAmount)}` : ''}
                        </small>
                      </div>
                      <AdminIcon name="chevron-right" size={16} />
                    </Link>
                  ))}
                </>
              )}

              <div className="db-ws-group-label">Sắp diễn ra</div>
              {!stats.upcomingWorkshops.length && <Empty>Chưa có workshop sắp diễn ra.</Empty>}
              {stats.upcomingWorkshops.slice(0, 3).map((workshop) => (
                <Link className="db-workshop" to="/admin/workshops" key={workshop.id}>
                  <div className="db-date-block">
                    <strong>{new Date(workshop.dateTime).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit' })}</strong>
                    <span>Th{new Date(workshop.dateTime).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', month: '2-digit' })}</span>
                  </div>
                  <div>
                    <h3>{workshop.title}</h3>
                    <p>{date(workshop.dateTime, true)} · {workshop.location || 'Chưa có địa điểm'}</p>
                    <small>{n(workshop.seatsTaken ?? workshop._count.registrations)}/{workshop.capacity} bé đăng ký</small>
                  </div>
                  <AdminIcon name="chevron-right" size={16} />
                </Link>
              ))}
            </Panel>
          </div>

          {/* Row 6: Recent Orders */}
          <Panel title="10 đơn hàng mới nhất trong kỳ" flush action={<More to="/admin/orders">Giám sát đơn hàng</More>}>
            <div className="db-table-scroll">
              <table className="admin-table db-orders">
                <thead>
                  <tr>
                    <th>Mã đơn</th>
                    <th>Phân loại</th>
                    <th>Khách hàng</th>
                    <th>Thời gian đặt</th>
                    <th className="db-align-right">Giá trị đơn</th>
                    <th>Thanh toán</th>
                    <th>Trạng thái</th>
                    <th><span className="db-sr-only">Chi tiết</span></th>
                  </tr>
                </thead>
                <tbody>
                  {!stats.recentOrders.length && (
                    <tr><td colSpan={8}><Empty>Chưa có đơn hàng trong khoảng thời gian này.</Empty></td></tr>
                  )}
                  {stats.recentOrders.map((order) => (
                    <tr key={order.id}>
                      <td><Link className="db-order-id" to={`/admin/orders?q=${encodeURIComponent(order.id)}`}>#{shortOrderId(order.id)}</Link></td>
                      <td>
                        <Pill tone={order.kind === 'vip' ? 'amber' : 'green'}>
                          {order.kind === 'vip' ? 'Gói VIP' : 'Cửa hàng'}
                        </Pill>
                      </td>
                      <td className="ad-cell-main">{order.shippingName || 'Khách hàng'}</td>
                      <td className="ad-cell-sub">{date(order.createdAt, true)}</td>
                      <td className="ad-num">{formatPrice(order.total)}</td>
                      <td>
                        <span className={`db-payment ${order.status === 'cancelled' ? 'muted' : order.paidAt ? 'paid' : 'unpaid'}`}>
                          {order.paidAt ? 'Đã thanh toán' : order.status === 'cancelled' ? 'Đã hủy' : 'Chưa thanh toán'}
                        </span>
                      </td>
                      <td><Pill tone={tones[order.status]}>{ORDER_STATUS_VN[order.status]}</Pill></td>
                      <td>
                        <Link className="db-more" to={`/admin/orders?q=${encodeURIComponent(order.id)}`} aria-label={`Xem đơn ${shortOrderId(order.id)}`}>
                          <AdminIcon name="arrow-right" size={17} />
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>

          {/* Row 7: Activity + Quick Directory */}
          <div className="db-bottom-grid">
            <Panel title="Hoạt động quản trị gần đây" action={<More to="/admin/audit">Nhật ký đầy đủ</More>}>
              {!stats.activity.length && <Empty>Chưa có hoạt động quản trị được ghi nhận.</Empty>}
              <ol className="db-activity">
                {stats.activity.map((item) => (
                  <li key={item.id}>
                    <span className="db-activity-dot" />
                    <div>
                      <strong>{actionLabels[item.action] || 'Cập nhật quản trị'}</strong>
                      <p>{item.actor?.name || 'Quản trị viên'}{!actionLabels[item.action] && <span> · {item.action}</span>}</p>
                    </div>
                    <time dateTime={item.createdAt}>{date(item.createdAt, true)}</time>
                  </li>
                ))}
              </ol>
            </Panel>

            <aside className="db-directory">
              <span className="db-eyebrow">QUẢN LÝ HỆ THỐNG</span>
              <h2>Không gian quản trị</h2>
              <p>Truy cập nhanh các khu vực vận hành và báo cáo.</p>
              <Link to="/admin/users">
                <AdminIcon name="users" size={20} />
                <span>Khách hàng &amp; Nhân sự<strong>{n(stats.overview.customers)} khách · {n(stats.overview.activeVip || 0)} VIP</strong></span>
                <AdminIcon name="arrow-right" size={16} />
              </Link>
              <Link to="/admin/workshops">
                <AdminIcon name="workshop" size={20} />
                <span>Quản lý Workshop<strong>{n(wsSummary?.totalSessions || 0)} buổi · {n(wsSummary?.bookedSeats || 0)} bé đăng ký</strong></span>
                <AdminIcon name="arrow-right" size={16} />
              </Link>
              <Link to="/admin/products">
                <AdminIcon name="products" size={20} />
                <span>Danh mục sản phẩm<strong>{n(stats.overview.products)} sản phẩm đang bán</strong></span>
                <AdminIcon name="arrow-right" size={16} />
              </Link>
              <Link to="/admin/reviews">
                <AdminIcon name="star" size={20} />
                <span>Đánh giá khách hàng<strong>{n((quality?.productRating?.count || 0) + (quality?.workshopRating?.count || 0))} đánh giá đã đăng</strong></span>
                <AdminIcon name="arrow-right" size={16} />
              </Link>
              <Link to="/admin/redeem">
                <AdminIcon name="redeem" size={20} />
                <span>Quản lý mã kích hoạt</span>
                <AdminIcon name="arrow-right" size={16} />
              </Link>
            </aside>
          </div>
        </>
      )}
    </div>
  );
}
