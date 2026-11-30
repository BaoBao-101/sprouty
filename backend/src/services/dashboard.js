const DAY = 86400000;
const VIETNAM_OFFSET = 7 * 3600000;
export function dashboardPeriod(days, now = new Date()) {
  const today = Math.floor((now.getTime() + VIETNAM_OFFSET) / DAY) * DAY - VIETNAM_OFFSET;
  const start = new Date(today - (days - 1) * DAY);
  const previousStart = new Date(start.getTime() - days * DAY);
  const previousEnd = new Date(now.getTime() - days * DAY);
  return { days, start, end: now, previousStart, previousEnd };
}
export function vietnamDate(value) {
  return new Date(new Date(value).getTime() + VIETNAM_OFFSET).toISOString().slice(0, 10);
}
export function fillRevenueDays(period, orderRows, workshopRows = []) {
  const byDate = new Map();
  for (const row of orderRows) {
    byDate.set(row.date, {
      shopRevenue: Number(row.shopRevenue ?? row.revenue ?? 0),
      vipRevenue: Number(row.vipRevenue ?? 0),
      workshopRevenue: 0,
      orders: Number(row.orders || 0),
      workshopBookings: 0,
    });
  }
  for (const row of workshopRows) {
    const existing = byDate.get(row.date) || {
      shopRevenue: 0,
      vipRevenue: 0,
      workshopRevenue: 0,
      orders: 0,
      workshopBookings: 0,
    };
    existing.workshopRevenue = Number(row.revenue || 0);
    existing.workshopBookings = Number(row.bookings || 0);
    byDate.set(row.date, existing);
  }
  return Array.from({ length: period.days }, (_, i) => {
    const date = vietnamDate(new Date(period.start.getTime() + i * DAY));
    const row = byDate.get(date);
    const shopRevenue = row?.shopRevenue || 0;
    const vipRevenue = row?.vipRevenue || 0;
    const workshopRevenue = row?.workshopRevenue || 0;
    return {
      date,
      revenue: shopRevenue + vipRevenue + workshopRevenue,
      shopRevenue,
      vipRevenue,
      workshopRevenue,
      orders: row?.orders || 0,
      workshopBookings: row?.workshopBookings || 0,
    };
  });
}
export function percentageChange(current, previous) {
  if (!previous) return current ? null : 0;
  return Math.round((current - previous) / previous * 1000) / 10;
}
