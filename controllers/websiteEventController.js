import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import WebsiteEvent from '../models/WebsiteEvent.js';

const allowedEvents = new Set([
  'page_view', 
  'view_item_list', 
  'select_item', 
  'product_view', 
  'view_item', 
  'search', 
  'add_to_wishlist', 
  'add_to_cart', 
  'remove_from_cart', 
  'view_cart', 
  'begin_checkout', 
  'add_shipping_info', 
  'add_payment_info', 
  'order_created', 
  'purchase', 
  'consultation_click', 
  'whatsapp_click', 
  'pincode_check', 
  'newsletter_signup', 
  'order_tracking_lookup',
  'assistant_open',
  'assistant_query',
  'assistant_escalate',
  'otp_send',
  'otp_verify',
]);

export const collectWebsiteEvent = asyncHandler(async (req, res) => {
  const { eventType, sessionId, path, productId, orderId, searchQuery, consentVersion, utmSource, utmMedium, utmCampaign, gclid, fbclid } = req.body || {};
  
  if (!eventType || typeof eventType !== 'string') {
    return res.status(200).json({ success: true, ignored: true });
  }

  const cleanEventType = eventType.trim();
  const safeSessionId = typeof sessionId === 'string' && sessionId.length >= 8 
    ? sessionId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80) 
    : 'anon-session-' + Date.now();
  const safePath = typeof path === 'string' && path.startsWith('/') ? path.slice(0, 180) : '/';

  // Deduplication check for purchase events to prevent multi-count
  if (cleanEventType === 'purchase' && orderId && mongoose.isValidObjectId(orderId)) {
    const existingPurchase = await WebsiteEvent.findOne({ eventType: 'purchase', orderId });
    if (existingPurchase) {
      return res.status(200).json({ success: true, deduplicated: true });
    }
  }

  const record = { 
    eventType: cleanEventType, 
    sessionId: safeSessionId, 
    path: safePath, 
    consentVersion: consentVersion || 'analytics-v1' 
  };

  if (productId && mongoose.isValidObjectId(productId)) record.productId = productId;
  if ((cleanEventType === 'order_created' || cleanEventType === 'purchase') && orderId && mongoose.isValidObjectId(orderId)) {
    record.orderId = orderId;
  }
  if (cleanEventType === 'search' && typeof searchQuery === 'string') {
    record.searchQuery = searchQuery.slice(0, 100).trim();
  }
  if (utmSource && typeof utmSource === 'string') record.utmSource = utmSource.slice(0, 100).trim();
  if (utmMedium && typeof utmMedium === 'string') record.utmMedium = utmMedium.slice(0, 100).trim();
  if (utmCampaign && typeof utmCampaign === 'string') record.utmCampaign = utmCampaign.slice(0, 100).trim();
  if (gclid && typeof gclid === 'string') record.gclid = gclid.slice(0, 150).trim();
  if (fbclid && typeof fbclid === 'string') record.fbclid = fbclid.slice(0, 150).trim();

  try {
    await WebsiteEvent.create(record);
  } catch (err) {
    console.debug('[WebsiteEvent] Ingestion note:', err.message);
  }

  return res.status(202).json({ success: true });
});

let summaryCache = { key: '', data: null, expiresAt: 0 };

export const getWebsiteEventSummary = asyncHandler(async (req, res) => {
  const daysNum = Math.min(Math.max(Number(req.query.days) || 30, 1), 90);
  const cacheKey = String(daysNum);
  if (!req.query.refresh && summaryCache.key === cacheKey && summaryCache.data && Date.now() < summaryCache.expiresAt) {
    return res.json(summaryCache.data);
  }

  const from = new Date();
  from.setDate(from.getDate() - daysNum);

  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  const [counts, todayCounts, sessionCountAgg, todaySessionCountAgg, sourceRows, recentActivity, topAddedProducts] = await Promise.all([
    WebsiteEvent.aggregate([
      { $match: { createdAt: { $gte: from } } },
      { $group: { _id: '$eventType', count: { $sum: 1 } } },
    ]),
    WebsiteEvent.aggregate([
      { $match: { createdAt: { $gte: startOfToday } } },
      { $group: { _id: '$eventType', count: { $sum: 1 } } },
    ]),
    WebsiteEvent.aggregate([
      { $match: { createdAt: { $gte: from } } },
      { $group: { _id: '$sessionId' } },
      { $count: 'count' },
    ]),
    WebsiteEvent.aggregate([
      { $match: { createdAt: { $gte: startOfToday } } },
      { $group: { _id: '$sessionId' } },
      { $count: 'count' },
    ]),
    WebsiteEvent.aggregate([
      { $match: { createdAt: { $gte: from } } },
      {
        $group: {
          _id: { $ifNull: ['$utmSource', 'direct'] },
          sessions: { $addToSet: '$sessionId' },
          addToCart: { $sum: { $cond: [{ $eq: ['$eventType', 'add_to_cart'] }, 1, 0] } },
          checkoutStarted: { $sum: { $cond: [{ $eq: ['$eventType', 'begin_checkout'] }, 1, 0] } },
          purchases: { $sum: { $cond: [{ $in: ['$eventType', ['purchase', 'order_created']] }, 1, 0] } },
          productViews: { $sum: { $cond: [{ $in: ['$eventType', ['view_item', 'product_view']] }, 1, 0] } },
        },
      },
      {
        $project: {
          source: '$_id',
          visits: { $size: '$sessions' },
          productViews: 1,
          addToCart: 1,
          checkoutStarted: 1,
          purchases: 1,
        },
      },
      { $sort: { visits: -1 } },
      { $limit: 10 },
    ]),
    WebsiteEvent.find({
      createdAt: { $gte: from },
      eventType: { $in: ['add_to_cart', 'begin_checkout', 'add_shipping_info', 'add_payment_info', 'order_created', 'purchase'] },
    })
      .sort({ createdAt: -1 })
      .limit(20)
      .populate('productId', 'name price image')
      .lean(),
    WebsiteEvent.aggregate([
      { $match: { createdAt: { $gte: from }, eventType: 'add_to_cart', productId: { $exists: true, $ne: null } } },
      { $group: { _id: '$productId', addToCartCount: { $sum: 1 }, sessions: { $addToSet: '$sessionId' } } },
      { $sort: { addToCartCount: -1 } },
      { $limit: 6 },
      {
        $lookup: {
          from: 'products',
          localField: '_id',
          foreignField: '_id',
          as: 'product',
        },
      },
      { $unwind: { path: '$product', preserveNullAndEmptyArrays: true } },
      {
        $project: {
          productId: '$_id',
          name: { $ifNull: ['$product.name', 'Ayurvedic Product'] },
          price: { $ifNull: ['$product.price', 0] },
          image: '$product.image',
          addToCartCount: 1,
          uniqueShoppers: { $size: '$sessions' },
        },
      },
    ]),
  ]);

  const totalSessions = sessionCountAgg[0]?.count || 0;
  const totalTodaySessions = todaySessionCountAgg[0]?.count || 0;
  const byType = Object.fromEntries(counts.map(row => [row._id, row.count]));
  const todayByType = Object.fromEntries(todayCounts.map(row => [row._id, row.count]));
  const ordersCompleted = (byType.purchase || 0) || (byType.order_created || 0);

  const payload = {
    days: Math.round((Date.now() - from.getTime()) / 86400000),
    uniqueSessions: totalSessions,
    pageViews: byType.page_view || 0,
    productViews: (byType.product_view || 0) + (byType.view_item || 0),
    searches: byType.search || 0,
    wishlistAdds: byType.add_to_wishlist || 0,
    addToCart: byType.add_to_cart || 0,
    cartViews: byType.view_cart || 0,
    checkoutStarted: byType.begin_checkout || 0,
    ordersCreated: byType.order_created || 0,
    purchases: byType.purchase || 0,
    consultationClicks: byType.consultation_click || 0,
    whatsappClicks: byType.whatsapp_click || 0,
    conversionRate: totalSessions ? Number((ordersCompleted / totalSessions * 100).toFixed(2)) : 0,
    today: {
      uniqueSessions: totalTodaySessions,
      pageViews: todayByType.page_view || 0,
      productViews: (todayByType.product_view || 0) + (todayByType.view_item || 0),
      addToCart: todayByType.add_to_cart || 0,
      checkoutStarted: todayByType.begin_checkout || 0,
      ordersCreated: todayByType.order_created || 0,
    },
    sourceBreakdown: sourceRows,
    topAddedProducts,
    recentActivity: recentActivity.map(ev => ({
      _id: ev._id,
      eventType: ev.eventType,
      sessionId: ev.sessionId ? ev.sessionId.slice(0, 10) : '',
      path: ev.path,
      utmSource: ev.utmSource || 'Direct',
      hasFbclid: Boolean(ev.fbclid),
      productName: ev.productId?.name || '',
      productPrice: ev.productId?.price || 0,
      createdAt: ev.createdAt,
    })),
  };

  summaryCache = { key: cacheKey, data: payload, expiresAt: Date.now() + 30 * 1000 };
  res.json(payload);
});
