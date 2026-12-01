import Order from '../models/Order.js';
import User from '../models/User.js';
import Product from '../models/Product.js';
import DoctorBooking from '../models/DoctorBooking.js';
import WebsiteEvent from '../models/WebsiteEvent.js';
import AudienceLead from '../models/AudienceLead.js';

let adminStatsCache = { data: null, expiresAt: 0 };

// @desc    Get dashboard statistics (parallelized + 30s cache for instant admin speed)
// @route   GET /api/admin/stats
// @access  Private/Admin
const getDashboardStats = async (req, res) => {
    try {
        if (!req.query.refresh && adminStatsCache.data && Date.now() < adminStatsCache.expiresAt) {
            return res.json(adminStatsCache.data);
        }

        const sixMonthsAgo = new Date();
        sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 5);
        sixMonthsAgo.setDate(1);
        sixMonthsAgo.setHours(0, 0, 0, 0);

        const thirtyDaysAgo = new Date();
        thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

        // Execute ALL queries in a single parallel batch for ultra-fast load
        const [
            totalOrders,
            totalUsers,
            totalConsultations,
            revenueAgg,
            salesStats,
            lowStockProducts,
            recentOrders,
            eventCounts,
            sessionAgg,
            metaAddToCart,
            totalLeads,
        ] = await Promise.all([
            Order.countDocuments({}),
            User.countDocuments({}),
            DoctorBooking.countDocuments({}),
            Order.aggregate([
                { $match: { isPaid: true } },
                { $group: { _id: null, total: { $sum: '$totalPrice' } } },
            ]),
            Order.aggregate([
                { $match: { isPaid: true, createdAt: { $gte: sixMonthsAgo } } },
                {
                    $group: {
                        _id: { month: { $month: '$createdAt' }, year: { $year: '$createdAt' } },
                        revenue: { $sum: '$totalPrice' },
                        orders: { $sum: 1 },
                    },
                },
                { $sort: { '_id.year': 1, '_id.month': 1 } },
            ]),
            Product.find({ countInStock: { $lt: 20 } }).select('name countInStock').limit(5).lean(),
            Order.find({})
                .sort({ createdAt: -1 })
                .limit(5)
                .select('orderItems shippingAddress totalPrice createdAt isPaid isDelivered shippingStatus orderStatus user')
                .populate('user', 'name')
                .lean(),
            WebsiteEvent.aggregate([
                { $match: { createdAt: { $gte: thirtyDaysAgo } } },
                { $group: { _id: '$eventType', count: { $sum: 1 } } },
            ]),
            WebsiteEvent.aggregate([
                { $match: { createdAt: { $gte: thirtyDaysAgo } } },
                { $group: { _id: '$sessionId' } },
                { $count: 'count' },
            ]),
            WebsiteEvent.countDocuments({
                createdAt: { $gte: thirtyDaysAgo },
                eventType: 'add_to_cart',
                $or: [{ utmSource: { $in: ['an', 'ig', 'fb', 'meta', 'facebook', 'instagram'] } }, { fbclid: { $exists: true, $ne: null } }],
            }),
            AudienceLead.countDocuments({}),
        ]);

        const totalRevenue = revenueAgg[0]?.total || 0;

        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const monthlyData = [];
        for (let i = 0; i < 6; i++) {
            const date = new Date();
            date.setMonth(date.getMonth() - (5 - i));
            const monthIndex = date.getMonth();
            const year = date.getFullYear();

            const stat = salesStats.find((s) => s._id.month === monthIndex + 1 && s._id.year === year);
            monthlyData.push({
                month: months[monthIndex],
                revenue: stat ? stat.revenue : 0,
                orders: stat ? stat.orders : 0,
            });
        }

        const evMap = Object.fromEntries(eventCounts.map((e) => [e._id, e.count]));

        const payload = {
            stats: {
                totalRevenue,
                activeOrders: totalOrders,
                totalCustomers: totalUsers,
                totalConsultations,
            },
            funnelStats: {
                uniqueSessions: sessionAgg[0]?.count || 0,
                productViews: (evMap.view_item || 0) + (evMap.product_view || 0),
                addToCart: evMap.add_to_cart || 0,
                metaAddToCart,
                checkoutStarted: evMap.begin_checkout || 0,
                totalLeads,
            },
            monthlyData,
            lowStockProducts: lowStockProducts.map((p) => ({
                name: p.name,
                sku: `SKU-${p._id.toString().substring(0, 6).toUpperCase()}`,
                left: p.countInStock,
            })),
            recentOrders: recentOrders.map((o) => {
                const isDelivered = Boolean(o.isDelivered || o.shippingStatus === 'Delivered' || o.orderStatus === 'Delivered');
                return {
                    id: `#${o._id.toString().substring(0, 8).toUpperCase()}`,
                    name: o.user?.name || o.shippingAddress?.fullName || 'Guest',
                    product: o.orderItems?.[0]?.name + (o.orderItems?.length > 1 ? ` + ${o.orderItems.length - 1} more` : ''),
                    date: new Date(o.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }),
                    amount: `₹${(o.totalPrice || 0).toLocaleString('en-IN')}`,
                    status: isDelivered ? 'Delivered' : o.isPaid ? 'Paid' : 'Pending',
                    isPaid: o.isPaid,
                    isDelivered,
                };
            }),
        };

        adminStatsCache = { data: payload, expiresAt: Date.now() + 30 * 1000 };
        res.json(payload);
    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server Error' });
    }
};

export { getDashboardStats };
