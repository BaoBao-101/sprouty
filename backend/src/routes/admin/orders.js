import { allowedOrderTransitions, orderNeedsShipping } from '../../services/order-policy.js';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AppError } from '../../utils/errors.js';
import { requireEmployee, requireStaff, requireAdmin, requireCsrf } from '../../middleware/rbac.js';
import { auditLog } from '../../services/audit.js';
import { syncMembership } from '../../services/membership.js';
import { syncWorkshopRewards } from '../../services/rewards.js';
import { settleArrived } from '../../services/order-shipping.js';
import { noHtml } from '../../utils/validation.js';

const updateStatusSchema = z.object({
  status: z.enum(['pending', 'processing', 'shipped', 'delivered', 'cancelled']),
  // With "shipped": who carries it and the code the customer tracks it by.
  carrier: noHtml('Đơn vị vận chuyển').and(z.string().trim().max(60)).optional().nullable(),
  trackingCode: noHtml('Mã vận đơn').and(z.string().trim().max(60)).optional().nullable(),
});

/**
 * The two businesses the order list carries, told apart by what was bought:
 * a VIP plan is a membership, everything else (kits, books) is the web shop.
 * A basket holding both belongs to both lists, the same way the summary below
 * splits its money by item.
 */
function kindFilter(kind) {
  if (kind === 'vip') return { items: { some: { product: { category: 'membership' } } } };
  if (kind === 'shop') return { items: { some: { product: { category: { not: 'membership' } } } } };
  return null;
}

/** Money that came in: paid, not cancelled, and not a VIP plan an admin gave away. */
const COUNTS_AS_SALE = Prisma.sql`o."paidAt" IS NOT NULL AND o.status <> 'cancelled' AND o.note IS DISTINCT FROM 'admin.grant_vip'`;

export default async function adminOrderRoutes(fastify) {
  // GET /api/v1/admin/orders
  fastify.get('/orders', { preHandler: [requireStaff] }, async (req) => {
    await settleArrived(fastify.prisma);
    const { status, search, payment, sort, kind, page = '1', limit = '10' } = req.query;
    const pageNum = Math.max(1, parseInt(page, 10));
    const pageSize = Math.min(100, Math.max(1, parseInt(limit, 10)));

    const where = {};
    const byKind = kindFilter(kind);
    if (byKind) Object.assign(where, byKind);
    if (status) where.status = status;
    if (payment === 'unpaid') {
      where.paidAt = null;
      where.AND = [
        { status: { not: 'cancelled' } },
        { OR: [{ note: null }, { note: { not: 'admin.grant_vip' } }] },
      ];
    }
    if (search) {
      where.OR = [
        { id: { contains: search } },
        { shippingName: { contains: search, mode: 'insensitive' } },
        { shippingPhone: { contains: search } },
        { user: { email: { contains: search, mode: 'insensitive' } } },
      ];
    }

    const [orders, total] = await Promise.all([
      fastify.prisma.order.findMany({
        where,
        include: {
          user: { select: { id: true, email: true, name: true } },
          items: {
            include: { product: { select: { id: true, name: true, category: true, images: true, membershipDays: true } } },
          },
        },
        // 'oldest' for a work queue: first come, first sent.
        orderBy: { createdAt: sort === 'oldest' ? 'asc' : 'desc' },
        skip: (pageNum - 1) * pageSize,
        take: pageSize,
      }),
      fastify.prisma.order.count({ where }),
    ]);

    // What staff may do next, decided by the same policy the PATCH route
    // enforces, so the page never offers a step the server would refuse.
    const withActions = orders.map((order) => ({
      ...order,
      needsShipping: orderNeedsShipping(order),
      nextStatuses: allowedOrderTransitions(order),
    }));

    return { orders: withActions, total, page: pageNum, limit: pageSize, pages: Math.ceil(total / pageSize) };
  });

  // GET /api/v1/admin/orders/counts — how many orders sit in each status, so the
  // filter tabs can show the size of each queue without one request per tab.
  // ?kind=shop|vip narrows the queues to one list; `summary` always carries
  // both lists, so the page can show the shop and the VIP plans side by side.
  fastify.get('/orders/counts', { preHandler: [requireStaff] }, async (req) => {
    await settleArrived(fastify.prisma);
    const scope = kindFilter(req.query.kind) || {};
    const rows = await fastify.prisma.order.groupBy({
      by: ['status'],
      where: scope,
      _count: { _all: true },
    });
    const counts = { pending: 0, processing: 0, shipped: 0, delivered: 0, cancelled: 0 };
    let total = 0;
    for (const row of rows) {
      counts[row.status] = row._count._all;
      total += row._count._all;
    }
    // The two queues the page leads with besides the statuses: money not yet
    // in, and today's orders (Vietnam's day, not the server's).
    const offsetMs = 7 * 3_600_000;
    const dayStart = new Date(Math.floor((Date.now() + offsetMs) / 86_400_000) * 86_400_000 - offsetMs);
    // Revenue is the admin's figure, as on the sales report; staff working the
    // queue get the counts only.
    const isAdmin = req.user?.role === 'admin';
    const [unpaid, today, split] = await Promise.all([
      fastify.prisma.order.count({ where: { ...scope, paidAt: null, status: { not: 'cancelled' } } }),
      fastify.prisma.order.count({ where: { ...scope, createdAt: { gte: dayStart } } }),
      // Per item, so a basket holding a kit and a plan puts each one's money
      // in its own list. Same rule as the sales report: paid, not cancelled,
      // and a VIP plan an admin gave away is not a sale.
      !isAdmin ? Promise.resolve(null) : fastify.prisma.$queryRaw`
        SELECT
          (p.category = 'membership') AS "vip",
          COUNT(DISTINCT o.id)::int AS "orders",
          COUNT(DISTINCT o.id) FILTER (WHERE ${COUNTS_AS_SALE})::int AS "paidOrders",
          COALESCE(SUM(oi.qty::numeric * oi."unitPrice") FILTER (WHERE ${COUNTS_AS_SALE}), 0)::double precision AS "revenue",
          COALESCE(SUM(oi.qty) FILTER (WHERE ${COUNTS_AS_SALE}), 0)::int AS "units",
          COUNT(DISTINCT o.id) FILTER (WHERE o."paidAt" IS NULL AND o.status <> 'cancelled')::int AS "unpaid",
          COUNT(DISTINCT o.id) FILTER (WHERE o.status = 'cancelled')::int AS "cancelled",
          COUNT(DISTINCT o.id) FILTER (WHERE o.note = 'admin.grant_vip')::int AS "gifted",
          COUNT(DISTINCT o."userId") FILTER (WHERE ${COUNTS_AS_SALE})::int AS "buyers"
        FROM "Order" o
        JOIN "OrderItem" oi ON oi."orderId" = o.id
        JOIN "Product" p ON p.id = oi."productId"
        GROUP BY 1
      `,
    ]);
    if (!split) return { counts, total, unpaid, today };
    const empty = { orders: 0, paidOrders: 0, revenue: 0, units: 0, unpaid: 0, cancelled: 0, gifted: 0, buyers: 0 };
    const pick = (vip) => {
      const row = split.find((r) => Boolean(r.vip) === vip);
      if (!row) return { ...empty };
      const { vip: _vip, ...rest } = row;
      return rest;
    };
    return { counts, total, unpaid, today, summary: { shop: pick(false), vip: pick(true) } };
  });

  // PATCH /api/v1/admin/orders/:id/status
  fastify.patch('/orders/:id/status', { preHandler: [requireEmployee, requireCsrf] }, async (req, reply) => {
    const parsed = updateStatusSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(parsed.error.errors[0]?.message || 'Trạng thái không hợp lệ.', 400);
    }

    const order = await fastify.prisma.order.findUnique({
      where: { id: req.params.id },
      include: { items: { include: { product: { select: { category: true } } } } },
    });
    if (!order) return reply.code(404).send({ message: 'Không tìm thấy đơn hàng.' });

    if (!allowedOrderTransitions(order).includes(parsed.data.status)) {
      throw new AppError('Không thể chuyển trạng thái này. Đơn cần được đối soát thanh toán và xử lý đúng thứ tự.', 409);
    }
    const changed = await fastify.prisma.order.updateMany({
      where: { id: order.id, status: order.status, paidAt: order.paidAt },
      data: {
        status: parsed.data.status,
        // The parcel's journey, recorded with the step that makes it true.
        ...(parsed.data.status === 'shipped'
          ? { shippedAt: new Date(), carrier: parsed.data.carrier || null, trackingCode: parsed.data.trackingCode || null }
          : {}),
        ...(parsed.data.status === 'delivered' ? { deliveredAt: new Date(), deliveredBy: 'staff' } : {}),
      },
    });
    if (!changed.count) throw new AppError('Đơn hàng vừa thay đổi. Vui lòng tải lại.', 409);
    const updated = await fastify.prisma.order.findUnique({ where: { id: order.id } });
    await auditLog(fastify.prisma, req.user.id, 'order.status.updated', 'Order', order.id, {
      before: order.status,
      after: parsed.data.status,
      ...(parsed.data.status === 'shipped' ? { carrier: parsed.data.carrier || null, trackingCode: parsed.data.trackingCode || null } : {}),
    });

    // Cancelling a paid VIP order takes its days back off the account, and
    // un-cancelling one puts them back.
    await syncMembership(fastify.prisma, updated.id);

    return { order: updated };
  });

  // POST /api/v1/admin/orders/:id/mark-paid
  //
  // Recording a payment that did not arrive through the webhook. Changing the
  // status alone never set `paidAt`, so an order moved to "processing" by hand
  // still read as unpaid everywhere it mattered: the payment page span forever,
  // and the post-purchase redeem codes — which are generated from a paid order
  // — were never issued.
  //
  // This is not an edge case. A customer who mistypes the transfer reference,
  // pays in cash, or transfers from an account SePay does not watch, all end up
  // here, and until now there was no way to record any of them.
  fastify.post('/orders/:id/mark-paid', { preHandler: [requireAdmin, requireCsrf] }, async (req, reply) => {
    const order = await fastify.prisma.order.findUnique({ where: { id: req.params.id } });
    if (!order) return reply.code(404).send({ message: 'Không tìm thấy đơn hàng.' });
    if (order.paidAt) {
      return reply.code(409).send({ message: 'Đơn này đã được ghi nhận thanh toán rồi.' });
    }
    if (order.status === 'cancelled') {
      return reply.code(409).send({ message: 'Không thể ghi nhận thanh toán cho đơn đã huỷ.' });
    }

    const changed = await fastify.prisma.order.updateMany({
      where: { id: order.id, status: order.status, paidAt: null },
      data: {
        paidAt: new Date(),
        // Only nudge a pending order forward; an order already further along
        // keeps whatever stage it had reached.
        ...(order.status === 'pending' ? { status: 'processing' } : {}),
      },
    });

    if (!changed.count) throw new AppError('Đơn hàng vừa thay đổi. Vui lòng tải lại.', 409);
    const updated = await fastify.prisma.order.findUnique({ where: { id: order.id } });

    // sepayTransactionId stays null on purpose — no bank transaction backs this,
    // and the audit row records who vouched for it instead.
    await auditLog(fastify.prisma, req.user.id, 'order.marked_paid', 'Order', order.id, {
      total: order.total,
      previousStatus: order.status,
    });

    // A payment recorded by hand earns the same "mua 3 tặng 1" reward as one
    // that arrived through the webhook — a customer who paid in cash must not
    // be worse off than one who transferred.
    const rewards = await syncWorkshopRewards(fastify.prisma, order.userId).catch((err) => {
      fastify.log.error({ err, orderId: order.id }, 'Reward sync after manual payment failed');
      return null;
    });
    await syncMembership(fastify.prisma, order.id);

    return {
      order: updated,
      message: rewards?.newlyEarned
        ? `Đã ghi nhận thanh toán. Khách được tặng ${rewards.newlyEarned} suất workshop miễn phí.`
        : 'Đã ghi nhận thanh toán.',
      rewardsEarned: rewards?.newlyEarned ?? 0,
    };
  });
}
