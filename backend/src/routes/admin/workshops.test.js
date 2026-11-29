import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import workshops from './workshops.js';

async function request(prisma, method, url, payload) {
  const app = Fastify();
  app.decorate('prisma', prisma);
  app.addHook('preHandler', async (req) => {
    req.user = { id: 'admin-1', role: 'admin' };
    req.session = { data: { csrfToken: 'token' } };
  });
  await app.register(workshops);
  try {
    return await app.inject({ method, url, payload, headers: { 'x-csrf-token': 'token' } });
  } finally {
    await app.close();
  }
}

const PAST_START = new Date(Date.now() - 48 * 3600_000);
const PAST_END = new Date(Date.now() - 46 * 3600_000);
const FUTURE_START = new Date(Date.now() + 48 * 3600_000);
const FUTURE_END = new Date(Date.now() + 50 * 3600_000);

test('past workshops cannot be edited via PUT', async () => {
  let updated = false;
  const prisma = {
    workshop: {
      async findUnique() {
        return {
          id: 'ws-past',
          title: 'Đã xong',
          dateTime: PAST_START,
          endTime: PAST_END,
          _count: { registrations: 5 },
        };
      },
      async update() { updated = true; },
    },
  };

  const res = await request(prisma, 'PUT', '/workshops/ws-past', { title: 'Đổi tên' });
  assert.equal(res.statusCode, 409);
  assert.equal(updated, false);
});

test('past workshop registrations cannot be modified, marked paid, or deleted', async () => {
  const reg = {
    id: 'reg-1',
    workshopId: 'ws-past',
    status: 'pending',
    paidAt: null,
    amount: 150000,
    childCount: 1,
    workshop: { dateTime: PAST_START, endTime: PAST_END, capacity: 12 },
  };
  const prisma = {
    workshopRegistration: {
      async findUnique() { return reg; },
      async update() { throw new Error('should not update'); },
      async delete() { throw new Error('should not delete'); },
    },
  };

  assert.equal((await request(prisma, 'PATCH', '/workshops/ws-past/registrations/reg-1', { status: 'cancelled' })).statusCode, 409);
  assert.equal((await request(prisma, 'POST', '/workshops/ws-past/registrations/reg-1/mark-paid')).statusCode, 409);
  assert.equal((await request(prisma, 'DELETE', '/workshops/ws-past/registrations/reg-1')).statusCode, 409);
});

test('past workshops can be deleted even when they have registrations, upcoming ones stay protected', async () => {
  let deletedId = null;
  const makePrisma = (ws) => ({
    workshop: {
      async findUnique() { return ws; },
      async delete({ where }) { deletedId = where.id; },
    },
    auditLog: { async create() {} },
  });

  const upcomingRes = await request(
    makePrisma({ id: 'ws-future', title: 'Sắp tới', dateTime: FUTURE_START, endTime: FUTURE_END, _count: { registrations: 2 } }),
    'DELETE',
    '/workshops/ws-future',
  );
  assert.equal(upcomingRes.statusCode, 409);
  assert.equal(deletedId, null);

  const pastRes = await request(
    makePrisma({ id: 'ws-past', title: 'Đã xong', dateTime: PAST_START, endTime: PAST_END, _count: { registrations: 5 } }),
    'DELETE',
    '/workshops/ws-past',
  );
  assert.equal(pastRes.statusCode, 200);
  assert.equal(deletedId, 'ws-past');
});
