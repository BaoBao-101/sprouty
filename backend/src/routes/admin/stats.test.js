import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import statsRoutes from './stats.js';

async function setup(role = 'admin') {
  const queries = [];
  const db = {
    async $queryRaw(strings) {
      const query = strings.join('?');
      queries.push(query);
      if (query.includes('FROM "Order" o') && query.includes('shopRevenue') && query.includes('previousRevenue')) {
        assert.match(query, /paidAt/);
        assert.match(query, /status != 'cancelled'/);
        assert.match(query, /note IS DISTINCT FROM 'admin.grant_vip'/);
        return [{
          revenue: 300000,
          previousRevenue: 150000,
          paidOrders: 2,
          previousPaidOrders: 1,
          shopRevenue: 200000,
          previousShopRevenue: 100000,
          shopPaidOrders: 1,
          shopUnits: 2,
          vipRevenue: 100000,
          previousVipRevenue: 50000,
          vipPaidOrders: 1,
          vipUnits: 1,
        }];
      }
      if (query.includes('FROM "WorkshopRegistration"') && query.includes('previousRevenue')) {
        assert.match(query, /status != 'cancelled'/);
        return [{ revenue: 450000, previousRevenue: 150000, paidBookings: 2, paidSeats: 3 }];
      }
      if (query.includes('orders_cnt >= 2')) {
        return [{ totalBuyers: 10, repeatBuyers: 3 }];
      }
      return [];
    },
    order: { count: async () => 2, groupBy: async () => [{ status: 'processing', _count: { _all: 2 } }], findMany: async () => [] },
    user: { count: async () => 1 },
    product: { count: async () => 3 },
    blogPost: { count: async () => 0 },
    workshopRegistration: { count: async () => 0 },
    workshop: {
      findMany: async () => [
        {
          id: 'ws-past',
          title: 'Buổi đã diễn ra',
          dateTime: new Date(Date.now() - 5 * 86400000),
          endTime: new Date(Date.now() - 5 * 86400000 + 7200000),
          location: 'Thành Phố Hồ Chí Minh',
          capacity: 12,
          registrations: [
            { status: 'confirmed', childCount: 2, attendedCount: 2, checkedInAt: new Date(), paidAt: new Date(), amount: 300000 },
            { status: 'pending', childCount: 1, attendedCount: null, checkedInAt: null, paidAt: null, amount: 150000 },
          ],
          staff: [{ user: { role: 'employee', status: 'active' } }],
        },
      ],
    },
    productReview: { aggregate: async () => ({ _avg: { rating: 4.8 }, _count: { _all: 12 } }) },
    workshopReview: { aggregate: async () => ({ _avg: { rating: 4.5 }, _count: { _all: 4 } }) },
    auditLog: { findMany: async () => [] },
  };
  const app = Fastify();
  app.decorate('prisma', db);
  app.addHook('preHandler', async (req) => { req.user = role ? { role } : null; });
  await app.register(statsRoutes);
  return { app, queries };
}

test('dashboard combines shop, VIP, and workshop revenue with stream breakdown', async () => {
  const { app, queries } = await setup();
  try {
    const result = await app.inject('/stats?days=30');
    assert.equal(result.statusCode, 200, result.body);
    const data = result.json();
    assert.equal(data.revenueByDay.length, 30);
    // Combined revenue: 300k orders + 450k workshop = 750k vs 150k + 150k = 300k (+150%)
    assert.deepEqual(data.metrics.revenue, { value: 750000, previous: 300000, change: 150 });
    assert.equal(data.metrics.average.value, 150000);
    assert.equal(data.streams.shop.revenue, 200000);
    assert.equal(data.streams.vip.revenue, 100000);
    assert.equal(data.streams.workshop.revenue, 450000);
    assert.equal(data.streams.workshop.pendingAmount, 150000);
    assert.equal(data.workshops.pastCount, 1);
    assert.equal(data.workshops.attendedSeats, 2);
    assert.equal(data.workshops.bookedSeats, 3);
    assert.equal(data.quality.productRating.average, 4.8);
    assert.equal(data.quality.workshopRating.average, 4.5);
    assert.equal(data.overview.repeatBuyers, 3);
    assert.equal(data.attention.unpaidOrders, 2);
    assert.equal(data.ordersByStatus.processing, 2);
    assert.equal(queries.length, 6);
  } finally { await app.close(); }
});

test('unsupported ranges reject before querying the database', async () => {
  const { app, queries } = await setup();
  try {
    for (const days of ['0', '-1', '100000', 'abc']) assert.equal((await app.inject(`/stats?days=${days}`)).statusCode, 400);
    assert.equal(queries.length, 0);
  } finally { await app.close(); }
});

test('dashboard is admin-only', async () => {
  for (const role of ['employee', 'customer', null]) {
    const { app, queries } = await setup(role);
    try {
      assert.equal((await app.inject('/stats')).statusCode, role ? 403 : 401);
      assert.equal(queries.length, 0);
    } finally { await app.close(); }
  }
});
