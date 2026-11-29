import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import users from './users.js';

async function request(prisma, method, url, payload) {
  const app = Fastify();
  app.decorate('prisma', prisma);
  app.addHook('preHandler', async req => {
    req.user = { id: 'actor', role: 'admin' };
    req.session = { data: { csrfToken: 'token' } };
  });
  await app.register(users);
  try { return await app.inject({ method, url, payload, headers: { 'x-csrf-token': 'token' } }); }
  finally { await app.close(); }
}

function database(target, activeAdmins = 2) {
  const events = [];
  const db = {
    events,
    async $transaction(fn, options) { assert.equal(options.isolationLevel, 'Serializable'); return fn(db); },
    user: {
      async findUnique() { return target; },
      async count() { return activeAdmins; },
      async update(args) { events.push(['update', args]); return { ...target, ...args.data }; },
    },
    session: { async deleteMany(args) { events.push(['sessions', args]); } },
    auditLog: { async create(args) { events.push(['audit', args]); } },
  };
  return db;
}

test('admin cannot disable or demote themselves', async () => {
  for (const payload of [{ role: 'customer' }, { status: 'disabled' }]) {
    const response = await request({}, 'PATCH', '/users/actor', payload);
    assert.equal(response.statusCode, 400);
  }
});

test('last active administrator is protected', async () => {
  const db = database({ id: 'target', role: 'admin', status: 'active' }, 1);
  assert.equal((await request(db, 'PATCH', '/users/target', { role: 'employee' })).statusCode, 400);
  assert.equal(db.events.length, 0);
});

test('changing role revokes sessions and records an audit event', async () => {
  const db = database({ id: 'target', role: 'employee', status: 'active' });
  assert.equal((await request(db, 'PATCH', '/users/target', { role: 'admin' })).statusCode, 200);
  assert.deepEqual(db.events.map(e => e[0]), ['update', 'audit', 'sessions']);
  assert.equal(db.events[2][1].where.userId, 'target');
});

test('active customer VIP is protected against switching to staff', async () => {
  const db = database({ id: 'target', role: 'customer', status: 'active', vipUntil: new Date(Date.now() + 86400000) });
  assert.equal((await request(db, 'PATCH', '/users/target', { role: 'admin' })).statusCode, 409);
  assert.equal(db.events.length, 0);
});

test('staff and disabled accounts cannot receive VIP', async () => {
  for (const target of [{ role: 'admin', status: 'active' }, { role: 'employee', status: 'active' }, { role: 'customer', status: 'disabled' }]) {
    assert.equal((await request(database(target), 'POST', '/users/target/grant-vip')).statusCode, 400);
  }
});

test('a VIP gift lasts the days the admin chose, and a VIP can be given more', async () => {
  const target = { id: 'target', name: 'Bé An', role: 'customer', status: 'active', vipUntil: new Date(Date.now() + 10 * 86400000) };
  const db = database(target);
  let created;
  db.product = { async findFirst() { return { id: 9, name: 'VIP Garden Tháng', membershipDays: 30 }; } };
  db.order = {
    async create(args) { created = args.data; return { id: 'gift' }; },
    async findUnique() { return { userId: 'target', items: [{ product: { category: 'membership' } }] }; },
  };
  const paidAt = new Date();
  db.orderItem = { async findMany() { return [{ qty: 1, variant: created.items.create[0].variant, product: { membershipDays: 30 }, order: { id: 'gift', paidAt } }]; } };

  const response = await request(db, 'POST', '/users/target/grant-vip', { days: 45 });
  assert.equal(response.statusCode, 200);
  assert.equal(created.items.create[0].variant, 'days:45');
  assert.equal(db.events.find(e => e[0] === 'update')[1].data.vipUntil.getTime(), paidAt.getTime() + 45 * 86400000);
  assert.match(response.json().message, /tặng thêm 45 ngày VIP/);
  assert.equal(db.events.find(e => e[0] === 'audit')[1].data.metadata.days, 45);
});

test('a VIP gift outside 1 to 1095 days is refused', async () => {
  for (const days of [0, 1096, 2.5, 'abc']) {
    const db = database({ id: 'target', role: 'customer', status: 'active' });
    assert.equal((await request(db, 'POST', '/users/target/grant-vip', { days })).statusCode, 400);
    assert.equal(db.events.length, 0);
  }
});

test('VIP revocation only cancels gifts and preserves paid purchases', async () => {
  const db = database({ id: 'target', role: 'customer', status: 'active' });
  db.order = { async updateMany(args) {
    assert.equal(args.where.note, 'admin.grant_vip');
    assert.equal(args.where.userId, 'target');
    return { count: 1 };
  } };
  const paidAt = new Date();
  db.orderItem = { async findMany() { return [{ qty: 1, product: { membershipDays: 30 }, order: { id: 'paid-purchase', paidAt } }]; } };
  assert.equal((await request(db, 'DELETE', '/users/target/grant-vip')).statusCode, 200);
  assert.equal(db.events.find(e => e[0] === 'update')[1].data.vipUntil.getTime(), paidAt.getTime() + 30 * 86400000);
});

test('concurrent account updates return a retryable conflict', async () => {
  const db = { async $transaction() { throw Object.assign(new Error('conflict'), { code: 'P2034' }); } };
  assert.equal((await request(db, 'PATCH', '/users/target', { role: 'employee' })).statusCode, 409);
});

test('changing email normalises it, revokes sessions, and rejects duplicates', async () => {
  const target = { id: 'target', name: 'Old', email: 'old@sprouty.local', role: 'employee', status: 'active' };
  const db = database(target);
  db.user.findUnique = async ({ where }) => {
    if (where.id) return target;
    if (where.email === 'taken@gmail.com') return { id: 'someone-else', email: 'taken@gmail.com' };
    return null;
  };

  assert.equal((await request(db, 'PATCH', '/users/target', { email: 'taken@gmail.com' })).statusCode, 409);
  assert.equal(db.events.length, 0);

  const ok = await request(db, 'PATCH', '/users/target', { name: 'Huỳnh Trọng Phước', email: ' Phuoc.Huynh@Gmail.com ' });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.json().user.email, 'phuoc.huynh@gmail.com');
  assert.deepEqual(db.events.map(e => e[0]), ['update', 'audit', 'sessions']);
});
