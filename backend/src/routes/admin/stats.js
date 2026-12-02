import { requireAdmin } from '../../middleware/rbac.js';
import { AppError } from '../../utils/errors.js';
import { dashboardPeriod, fillRevenueDays, percentageChange } from '../../services/dashboard.js';

function summarizeWorkshop(w) {
  const live = (w.registrations || []).filter((r) => r.status !== 'cancelled');
  const seatsTaken = live.reduce((sum, r) => sum + (r.childCount || 0), 0);
  const attendedSeats = live.reduce((sum, r) => sum + (r.checkedInAt ? (r.attendedCount ?? r.childCount) : 0), 0);
  const paidAmount = live.reduce((sum, r) => sum + (r.paidAt ? (r.amount || 0) : 0), 0);
  const unpaidAmount = live.reduce((sum, r) => sum + (!r.paidAt && r.amount > 0 ? r.amount : 0), 0);
  return {
    id: w.id,
    title: w.title,
    dateTime: w.dateTime,
    endTime: w.endTime,
    location: w.location,
    capacity: w.capacity,
    seatsTaken,
    attendedSeats,
    families: live.length,
    paidAmount,
    unpaidAmount,
    _count: { registrations: live.length },
  };
}

export default async function adminStatsRoutes(fastify) {
  fastify.get('/stats', { preHandler: [requireAdmin] }, async (req) => {
    const days = Number(req.query.days ?? 30);
    if (![7, 30, 90].includes(days)) throw new AppError('Khoảng thời gian phải là 7, 30 hoặc 90 ngày.', 400);
    const period = dashboardPeriod(days);
    const { start, end, previousStart, previousEnd } = period;
    const prisma = fastify.prisma;
    const commercial = { OR: [{ note: null }, { note: { not: 'admin.grant_vip' } }] };
    const createdInPeriod = { ...commercial, createdAt: { gte: start, lte: end } };

    const [
      orderMoney,
      workshopMoney,
      dailyOrders,
      dailyWorkshops,
      topProducts,
      buyerStats,
      orderCount,
      previousOrders,
      newCustomers,
      previousCustomers,
      ordersByStatus,
      recentOrders,
      customerCount,
      activeVipCount,
      productCount,
      unpaidOrders,
      draftProducts,
      draftPosts,
      pendingBookings,
      allPublishedWorkshops,
      productReviewAgg,
      workshopReviewAgg,
      deliveredShopCount,
      reviewedShopCount,
      activity,
    ] = await Promise.all([
      prisma.$queryRaw`
        SELECT
          COALESCE(SUM(oi.qty::numeric * oi."unitPrice") FILTER (WHERE o."paidAt" >= ${start} AND o."paidAt" <= ${end}), 0)::double precision AS revenue,
          COALESCE(SUM(oi.qty::numeric * oi."unitPrice") FILTER (WHERE o."paidAt" >= ${previousStart} AND o."paidAt" <= ${previousEnd}), 0)::double precision AS "previousRevenue",
          COUNT(DISTINCT o.id) FILTER (WHERE o."paidAt" >= ${start} AND o."paidAt" <= ${end})::int AS "paidOrders",
          COUNT(DISTINCT o.id) FILTER (WHERE o."paidAt" >= ${previousStart} AND o."paidAt" <= ${previousEnd})::int AS "previousPaidOrders",
          COALESCE(SUM(oi.qty::numeric * oi."unitPrice") FILTER (WHERE p.category != 'membership' AND o."paidAt" >= ${start} AND o."paidAt" <= ${end}), 0)::double precision AS "shopRevenue",
          COALESCE(SUM(oi.qty::numeric * oi."unitPrice") FILTER (WHERE p.category != 'membership' AND o."paidAt" >= ${previousStart} AND o."paidAt" <= ${previousEnd}), 0)::double precision AS "previousShopRevenue",
          COUNT(DISTINCT o.id) FILTER (WHERE p.category != 'membership' AND o."paidAt" >= ${start} AND o."paidAt" <= ${end})::int AS "shopPaidOrders",
          COALESCE(SUM(oi.qty) FILTER (WHERE p.category != 'membership' AND o."paidAt" >= ${start} AND o."paidAt" <= ${end}), 0)::int AS "shopUnits",
          COALESCE(SUM(oi.qty::numeric * oi."unitPrice") FILTER (WHERE p.category = 'membership' AND o."paidAt" >= ${start} AND o."paidAt" <= ${end}), 0)::double precision AS "vipRevenue",
          COALESCE(SUM(oi.qty::numeric * oi."unitPrice") FILTER (WHERE p.category = 'membership' AND o."paidAt" >= ${previousStart} AND o."paidAt" <= ${previousEnd}), 0)::double precision AS "previousVipRevenue",
          COUNT(DISTINCT o.id) FILTER (WHERE p.category = 'membership' AND o."paidAt" >= ${start} AND o."paidAt" <= ${end})::int AS "vipPaidOrders",
          COALESCE(SUM(oi.qty) FILTER (WHERE p.category = 'membership' AND o."paidAt" >= ${start} AND o."paidAt" <= ${end}), 0)::int AS "vipUnits"
        FROM "Order" o
        JOIN "OrderItem" oi ON oi."orderId" = o.id
        JOIN "Product" p ON p.id = oi."productId"
        WHERE o.status != 'cancelled' AND o."paidAt" >= ${previousStart} AND o."paidAt" <= ${end}
          AND o.note IS DISTINCT FROM 'admin.grant_vip'
      `,
      prisma.$queryRaw`
        SELECT
          COALESCE(SUM(wr.amount) FILTER (WHERE wr."paidAt" >= ${start} AND wr."paidAt" <= ${end}), 0)::double precision AS revenue,
          COALESCE(SUM(wr.amount) FILTER (WHERE wr."paidAt" >= ${previousStart} AND wr."paidAt" <= ${previousEnd}), 0)::double precision AS "previousRevenue",
          COUNT(*) FILTER (WHERE wr."paidAt" >= ${start} AND wr."paidAt" <= ${end})::int AS "paidBookings",
          COALESCE(SUM(wr."childCount") FILTER (WHERE wr."paidAt" >= ${start} AND wr."paidAt" <= ${end}), 0)::int AS "paidSeats"
        FROM "WorkshopRegistration" wr
        WHERE wr.status != 'cancelled' AND wr."paidAt" >= ${previousStart} AND wr."paidAt" <= ${end}
      `,
      prisma.$queryRaw`
        SELECT
          to_char(o."paidAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD') AS date,
          COALESCE(SUM(oi.qty::numeric * oi."unitPrice") FILTER (WHERE p.category != 'membership'), 0)::double precision AS "shopRevenue",
          COALESCE(SUM(oi.qty::numeric * oi."unitPrice") FILTER (WHERE p.category = 'membership'), 0)::double precision AS "vipRevenue",
          SUM(oi.qty::numeric * oi."unitPrice")::double precision AS revenue,
          COUNT(DISTINCT o.id)::int AS orders
        FROM "Order" o
        JOIN "OrderItem" oi ON oi."orderId" = o.id
        JOIN "Product" p ON p.id = oi."productId"
        WHERE o.status != 'cancelled' AND o."paidAt" >= ${start} AND o."paidAt" <= ${end}
          AND o.note IS DISTINCT FROM 'admin.grant_vip'
        GROUP BY 1 ORDER BY 1
      `,
      prisma.$queryRaw`
        SELECT
          to_char(wr."paidAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD') AS date,
          COALESCE(SUM(wr.amount), 0)::double precision AS revenue,
          COUNT(*)::int AS bookings
        FROM "WorkshopRegistration" wr
        WHERE wr.status != 'cancelled' AND wr."paidAt" >= ${start} AND wr."paidAt" <= ${end}
        GROUP BY 1 ORDER BY 1
      `,
      prisma.$queryRaw`
        SELECT p.id::int AS id, p.name, p.category, SUM(oi.qty)::int AS qty,
          SUM(oi.qty::numeric * oi."unitPrice")::double precision AS revenue
        FROM "OrderItem" oi JOIN "Order" o ON o.id = oi."orderId" JOIN "Product" p ON p.id = oi."productId"
        WHERE o.status != 'cancelled' AND o."paidAt" >= ${start} AND o."paidAt" <= ${end}
          AND o.note IS DISTINCT FROM 'admin.grant_vip'
        GROUP BY p.id, p.name, p.category ORDER BY revenue DESC, p.id ASC LIMIT 5
      `,
      prisma.$queryRaw`
        SELECT
          COUNT(*)::int AS "totalBuyers",
          COUNT(*) FILTER (WHERE orders_cnt >= 2)::int AS "repeatBuyers"
        FROM (
          SELECT o."userId", COUNT(DISTINCT o.id)::int AS orders_cnt
          FROM "Order" o
          JOIN "OrderItem" oi ON oi."orderId" = o.id
          JOIN "Product" p ON p.id = oi."productId"
          WHERE o.status != 'cancelled' AND o."paidAt" IS NOT NULL
            AND o.note IS DISTINCT FROM 'admin.grant_vip'
            AND p.category != 'membership'
          GROUP BY o."userId"
        ) sub
      `,
      prisma.order.count({ where: createdInPeriod }),
      prisma.order.count({ where: { ...commercial, createdAt: { gte: previousStart, lte: previousEnd } } }),
      prisma.user.count({ where: { role: 'customer', createdAt: { gte: start, lte: end } } }),
      prisma.user.count({ where: { role: 'customer', createdAt: { gte: previousStart, lte: previousEnd } } }),
      prisma.order.groupBy({ by: ['status'], where: createdInPeriod, _count: { _all: true } }),
      prisma.order.findMany({
        where: createdInPeriod,
        take: 10,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          shippingName: true,
          total: true,
          status: true,
          paidAt: true,
          createdAt: true,
          items: { select: { product: { select: { category: true } } } },
        },
      }),
      prisma.user.count({ where: { role: 'customer' } }),
      prisma.user.count({ where: { role: 'customer', vipUntil: { gt: end } } }),
      prisma.product.count({ where: { status: 'published' } }),
      prisma.order.count({ where: { ...commercial, paidAt: null, status: { not: 'cancelled' } } }),
      prisma.product.count({ where: { status: 'draft' } }),
      prisma.blogPost.count({ where: { status: 'draft' } }),
      prisma.workshopRegistration.count({ where: { status: 'pending', workshop: { status: 'published', dateTime: { gte: end } } } }),
      prisma.workshop.findMany({
        where: { status: 'published' },
        orderBy: { dateTime: 'asc' },
        select: {
          id: true,
          title: true,
          dateTime: true,
          endTime: true,
          location: true,
          capacity: true,
          registrations: {
            select: {
              status: true,
              childCount: true,
              attendedCount: true,
              checkedInAt: true,
              paidAt: true,
              amount: true,
            },
          },
          staff: {
            select: { user: { select: { role: true, status: true } } },
          },
        },
      }),
      prisma.productReview?.aggregate
        ? prisma.productReview.aggregate({ where: { status: 'published' }, _avg: { rating: true }, _count: { _all: true } })
        : Promise.resolve({ _avg: { rating: null }, _count: { _all: 0 } }),
      prisma.workshopReview?.aggregate
        ? prisma.workshopReview.aggregate({ where: { status: 'published' }, _avg: { rating: true }, _count: { _all: true } })
        : Promise.resolve({ _avg: { rating: null }, _count: { _all: 0 } }),
      prisma.order.count({
        where: {
          ...commercial,
          status: 'delivered',
          paidAt: { not: null },
          items: { some: { product: { category: { not: 'membership' } } } },
        },
      }),
      prisma.order.count({
        where: {
          ...commercial,
          status: 'delivered',
          paidAt: { not: null },
          items: { some: { product: { category: { not: 'membership' } } } },
          reviews: { some: {} },
        },
      }),
      prisma.auditLog.findMany({
        where: { action: { not: 'order.report_seed.backup' } },
        take: 6,
        orderBy: { createdAt: 'desc' },
        select: { id: true, action: true, createdAt: true, actor: { select: { name: true } } },
      }),
    ]);

    const orderRev = Number(orderMoney[0]?.revenue || 0);
    const prevOrderRev = Number(orderMoney[0]?.previousRevenue || 0);
    const paidOrders = Number(orderMoney[0]?.paidOrders || 0);
    const prevPaidOrders = Number(orderMoney[0]?.previousPaidOrders || 0);

    const shopRev = Number(orderMoney[0]?.shopRevenue ?? orderRev);
    const prevShopRev = Number(orderMoney[0]?.previousShopRevenue ?? prevOrderRev);
    const shopPaidOrders = Number(orderMoney[0]?.shopPaidOrders ?? paidOrders);
    const shopUnits = Number(orderMoney[0]?.shopUnits || 0);

    const vipRev = Number(orderMoney[0]?.vipRevenue || 0);
    const prevVipRev = Number(orderMoney[0]?.previousVipRevenue || 0);
    const vipPaidOrders = Number(orderMoney[0]?.vipPaidOrders || 0);
    const vipUnits = Number(orderMoney[0]?.vipUnits || 0);

    const wsRev = Number(workshopMoney[0]?.revenue || 0);
    const prevWsRev = Number(workshopMoney[0]?.previousRevenue || 0);
    const wsPaidBookings = Number(workshopMoney[0]?.paidBookings || 0);
    const wsPaidSeats = Number(workshopMoney[0]?.paidSeats || 0);

    const totalRevenue = orderRev + wsRev;
    const prevTotalRevenue = prevOrderRev + prevWsRev;
    const average = paidOrders ? orderRev / paidOrders : 0;
    const previousAverage = prevPaidOrders ? prevOrderRev / prevPaidOrders : 0;

    // Workshop rollups across all published sessions (accurate child seat counts)
    const upcomingRaw = [];
    const pastRaw = [];
    let unstaffedWorkshops = 0;
    let totalCapacity = 0;
    let totalBookedSeats = 0;
    let totalFamilies = 0;
    let pastBookedSeats = 0;
    let pastAttendedSeats = 0;
    let lifetimeWorkshopPaid = 0;
    let pendingWorkshopAmount = 0;

    for (const w of allPublishedWorkshops || []) {
      const s = summarizeWorkshop(w);
      const isUpcoming = new Date(w.endTime ?? w.dateTime) > end;
      totalCapacity += s.capacity;
      totalBookedSeats += s.seatsTaken;
      totalFamilies += s.families;
      lifetimeWorkshopPaid += s.paidAmount;
      pendingWorkshopAmount += s.unpaidAmount;

      if (isUpcoming) {
        const hasActiveStaff = (w.staff || []).some((st) => st.user?.role === 'employee' && st.user?.status === 'active');
        if (!hasActiveStaff) unstaffedWorkshops += 1;
        upcomingRaw.push(s);
      } else {
        pastBookedSeats += s.seatsTaken;
        pastAttendedSeats += s.attendedSeats;
        pastRaw.push(s);
      }
    }

    const upcomingWorkshops = upcomingRaw.slice(0, 4);
    const recentPastWorkshops = [...pastRaw].sort((a, b) => new Date(b.dateTime) - new Date(a.dateTime)).slice(0, 3);
    const attendanceRate = pastBookedSeats ? Math.round((pastAttendedSeats / pastBookedSeats) * 100) : 0;

    const productRating = productReviewAgg?._count?._all
      ? { average: Math.round(productReviewAgg._avg.rating * 10) / 10, count: productReviewAgg._count._all }
      : null;
    const workshopRating = workshopReviewAgg?._count?._all
      ? { average: Math.round(workshopReviewAgg._avg.rating * 10) / 10, count: workshopReviewAgg._count._all }
      : null;

    const totalBuyers = Number(buyerStats[0]?.totalBuyers || 0);
    const repeatBuyers = Number(buyerStats[0]?.repeatBuyers || 0);

    const recentOrdersFormatted = recentOrders.map(({ items, ...o }) => ({
      ...o,
      kind: items?.length && items.every((it) => it.product?.category === 'membership') ? 'vip' : 'shop',
    }));

    return {
      period: { ...period, timezone: 'Asia/Ho_Chi_Minh' },
      updatedAt: end,
      metrics: {
        revenue: { value: totalRevenue, previous: prevTotalRevenue, change: percentageChange(totalRevenue, prevTotalRevenue) },
        orders: { value: orderCount, previous: previousOrders, change: percentageChange(orderCount, previousOrders) },
        customers: { value: newCustomers, previous: previousCustomers, change: percentageChange(newCustomers, previousCustomers) },
        average: { value: Math.round(average), previous: Math.round(previousAverage), change: percentageChange(average, previousAverage) },
      },
      streams: {
        shop: {
          revenue: shopRev,
          previousRevenue: prevShopRev,
          change: percentageChange(shopRev, prevShopRev),
          paidOrders: shopPaidOrders,
          units: shopUnits,
        },
        vip: {
          revenue: vipRev,
          previousRevenue: prevVipRev,
          change: percentageChange(vipRev, prevVipRev),
          paidOrders: vipPaidOrders,
          units: vipUnits,
          activeMembers: activeVipCount,
        },
        workshop: {
          revenue: wsRev,
          previousRevenue: prevWsRev,
          change: percentageChange(wsRev, prevWsRev),
          paidBookings: wsPaidBookings,
          paidSeats: wsPaidSeats,
          pendingAmount: pendingWorkshopAmount,
          lifetimePaidAmount: lifetimeWorkshopPaid,
        },
      },
      overview: {
        customers: customerCount,
        activeVip: activeVipCount,
        totalBuyers,
        repeatBuyers,
        products: productCount,
        paidOrders,
        orderRevenue: orderRev,
        workshopRevenue: wsRev,
      },
      workshops: {
        totalSessions: (allPublishedWorkshops || []).length,
        upcomingCount: upcomingRaw.length,
        pastCount: pastRaw.length,
        unstaffedCount: unstaffedWorkshops,
        totalCapacity,
        bookedSeats: totalBookedSeats,
        families: totalFamilies,
        attendedSeats: pastAttendedSeats,
        pastBookedSeats,
        attendanceRate,
        paidAmount: wsRev,
        lifetimePaidAmount: lifetimeWorkshopPaid,
        pendingAmount: pendingWorkshopAmount,
        rating: workshopRating,
        recentPast: recentPastWorkshops,
      },
      quality: {
        productRating,
        workshopRating,
        deliveredOrders: deliveredShopCount,
        reviewedOrders: reviewedShopCount,
      },
      attention: {
        unpaidOrders,
        draftProducts,
        draftPosts,
        pendingBookings,
        unstaffedWorkshops,
      },
      revenueByDay: fillRevenueDays(period, dailyOrders, dailyWorkshops),
      topProducts,
      ordersByStatus: Object.fromEntries(ordersByStatus.map((row) => [row.status, row._count._all])),
      recentOrders: recentOrdersFormatted,
      upcomingWorkshops,
      activity,
    };
  });
}
