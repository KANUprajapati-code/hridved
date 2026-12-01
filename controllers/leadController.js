import AudienceLead from '../models/AudienceLead.js';
import User from '../models/User.js';

// @desc    Track customer activity (Add to Cart, Buy Now, Checkout Address, WhatsApp click, etc.)
// @route   POST /api/leads/track
// @access  Public (with optional user context)
export const trackLead = async (req, res) => {
    try {
        const {
            phone,
            customerName,
            email,
            actionType,
            product,
            cartItems,
            cartTotal,
            sessionId,
            utmSource,
            utmMedium,
            utmCampaign,
            fbclid,
            city,
            pincode,
        } = req.body;

        const cleanAction = actionType || 'whatsapp_click';
        const effectivePhone = (phone || req.user?.phone || '').toString().replace(/\D/g, '').slice(-10);
        const cleanSession = typeof sessionId === 'string' ? sessionId.trim().slice(0, 80) : '';
        const cleanUtm = typeof utmSource === 'string' ? utmSource.trim().slice(0, 100) : '';
        const userId = req.user?._id || null;

        const sourceLabel = cleanUtm
            ? (['an', 'ig', 'fb', 'meta', 'facebook', 'instagram'].includes(cleanUtm.toLowerCase()) ? 'Meta Ad Visitor' : `${cleanUtm} Visitor`)
            : 'Guest Visitor';
        const effectiveName = customerName || req.user?.name || (effectivePhone ? `Lead ${effectivePhone.slice(-4)}` : sourceLabel);
        const effectiveEmail = email || req.user?.email || '';

        const ip = (req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').toString().split(',')[0].trim();
        const userAgent = req.headers['user-agent'] || '';

        // Allow recording anonymous add_to_cart / buy_now / begin_checkout / checkout_address events too
        if (!effectivePhone && !userId && !cleanSession && !product?.name && !(cartItems?.length > 0)) {
            return res.status(200).json({ success: true, message: 'Empty interaction skipped' });
        }

        const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
        const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);

        // 1. If phone is now available and this session previously had an anonymous lead, upgrade that lead with Name & Phone!
        if (effectivePhone && cleanSession) {
            const anonSessionLead = await AudienceLead.findOne({
                sessionId: cleanSession,
                $or: [{ phone: '' }, { phone: { $exists: false } }],
                createdAt: { $gte: oneHourAgo },
            }).sort({ createdAt: -1 });

            if (anonSessionLead) {
                anonSessionLead.customerName = effectiveName;
                anonSessionLead.phone = effectivePhone;
                if (effectiveEmail) anonSessionLead.email = effectiveEmail;
                if (userId) anonSessionLead.user = userId;
                if (city) anonSessionLead.city = String(city).slice(0, 80);
                if (pincode) anonSessionLead.pincode = String(pincode).slice(0, 10);
                if (cartItems && cartItems.length > 0) anonSessionLead.cartItems = cartItems;
                if (cartTotal) anonSessionLead.cartTotal = cartTotal;
                anonSessionLead.actionType = cleanAction;
                anonSessionLead.notes.push({
                    text: `Customer details captured (${cleanAction}): ${effectiveName} (+91 ${effectivePhone})`,
                    addedBy: 'System',
                    createdAt: new Date(),
                });
                await anonSessionLead.save();
                return res.status(200).json({ success: true, leadId: anonSessionLead._id, upgraded: true });
            }
        }

        // 2. Deduplicate recent leads within 10 minutes
        let dedupeQuery = null;
        if (effectivePhone) {
            dedupeQuery = {
                phone: effectivePhone,
                actionType: cleanAction,
                createdAt: { $gte: tenMinutesAgo },
                ...(product?.productId ? { 'product.productId': product.productId } : {}),
            };
        } else if (cleanSession) {
            dedupeQuery = {
                sessionId: cleanSession,
                actionType: cleanAction,
                createdAt: { $gte: tenMinutesAgo },
                ...(product?.productId ? { 'product.productId': product.productId } : {}),
            };
        } else if (ip) {
            dedupeQuery = {
                ipAddress: ip,
                phone: '',
                actionType: cleanAction,
                createdAt: { $gte: tenMinutesAgo },
                ...(product?.productId ? { 'product.productId': product.productId } : {}),
            };
        }

        if (dedupeQuery) {
            const existingRecent = await AudienceLead.findOne(dedupeQuery);
            if (existingRecent) {
                existingRecent.updatedAt = new Date();
                if (customerName) existingRecent.customerName = customerName;
                if (effectiveEmail) existingRecent.email = effectiveEmail;
                if (city) existingRecent.city = String(city).slice(0, 80);
                if (pincode) existingRecent.pincode = String(pincode).slice(0, 10);
                if (cartTotal && cartTotal > existingRecent.cartTotal) existingRecent.cartTotal = cartTotal;
                if (cartItems && cartItems.length > 0) existingRecent.cartItems = cartItems;
                await existingRecent.save();
                return res.status(200).json({ success: true, leadId: existingRecent._id });
            }
        }

        const lead = await AudienceLead.create({
            customerName: effectiveName,
            phone: effectivePhone,
            email: effectiveEmail,
            user: userId,
            sessionId: cleanSession,
            utmSource: cleanUtm,
            utmMedium: typeof utmMedium === 'string' ? utmMedium.trim().slice(0, 100) : '',
            utmCampaign: typeof utmCampaign === 'string' ? utmCampaign.trim().slice(0, 100) : '',
            fbclid: typeof fbclid === 'string' ? fbclid.trim().slice(0, 150) : '',
            city: typeof city === 'string' ? city.trim().slice(0, 80) : '',
            pincode: typeof pincode === 'string' ? pincode.trim().slice(0, 10) : '',
            actionType: cleanAction,
            product: product || {},
            cartItems: cartItems || [],
            cartTotal: cartTotal || (product?.price || 0),
            followUpStatus: 'New',
            ipAddress: ip,
            userAgent: userAgent,
            notes: [{
                text: `Action captured: ${cleanAction} on ${product?.name || 'cart'}${cleanUtm ? ` (Source: ${cleanUtm})` : ''}`,
                addedBy: 'System',
                createdAt: new Date(),
            }]
        });

        // If user is logged in and didn't have phone, update user profile
        if (userId && effectivePhone) {
            await User.findByIdAndUpdate(userId, { phone: effectivePhone });
        }

        return res.status(201).json({ success: true, leadId: lead._id });
    } catch (error) {
        console.error('trackLead error:', error);
        return res.status(500).json({ message: 'Failed to record tracking event' });
    }
};

// @desc    Get all leads with filters & stats for Admin
// @route   GET /api/leads/admin
// @access  Private/Admin
export const getLeadsAdmin = async (req, res) => {
    try {
        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 20;
        const skip = (page - 1) * limit;

        const { search, actionType, status, startDate, endDate } = req.query;

        let query = {};

        if (search) {
            query.$or = [
                { phone: { $regex: search, $options: 'i' } },
                { customerName: { $regex: search, $options: 'i' } },
                { 'product.name': { $regex: search, $options: 'i' } },
                { email: { $regex: search, $options: 'i' } },
            ];
        }

        if (actionType && actionType !== 'all') {
            if (actionType === 'add_to_cart') {
                query.actionType = { $in: ['add_to_cart', 'buy_now', 'begin_checkout', 'checkout_address', 'cart_abandoned'] };
            } else {
                query.actionType = actionType;
            }
        }

        if (status && status !== 'all') {
            query.followUpStatus = status;
        }

        if (startDate || endDate) {
            query.createdAt = {};
            if (startDate) query.createdAt.$gte = new Date(startDate);
            if (endDate) query.createdAt.$lte = new Date(endDate);
        }

        const [totalLeads, leads, statsAgg] = await Promise.all([
            AudienceLead.countDocuments(query),
            AudienceLead.find(query)
                .populate('user', 'name email phone avatar')
                .sort({ createdAt: -1 })
                .skip(skip)
                .limit(limit)
                .lean(),
            AudienceLead.aggregate([
                {
                    $group: {
                        _id: null,
                        allCount: { $sum: 1 },
                        whatsappClicksCount: { $sum: { $cond: [{ $eq: ['$actionType', 'whatsapp_click'] }, 1, 0] } },
                        whatsappOrdersCount: { $sum: { $cond: [{ $eq: ['$actionType', 'whatsapp_order'] }, 1, 0] } },
                        cartAbandonedCount: { $sum: { $cond: [{ $in: ['$actionType', ['add_to_cart', 'buy_now', 'begin_checkout', 'checkout_address', 'cart_abandoned']] }, 1, 0] } },
                        convertedCount: { $sum: { $cond: [{ $eq: ['$followUpStatus', 'Converted'] }, 1, 0] } },
                        newCount: { $sum: { $cond: [{ $eq: ['$followUpStatus', 'New'] }, 1, 0] } },
                    },
                },
            ]),
        ]);

        const s = statsAgg[0] || {};
        const allCount = s.allCount || 0;
        const whatsappClicksCount = s.whatsappClicksCount || 0;
        const whatsappOrdersCount = s.whatsappOrdersCount || 0;
        const cartAbandonedCount = s.cartAbandonedCount || 0;
        const convertedCount = s.convertedCount || 0;
        const newCount = s.newCount || 0;

        const conversionRate = allCount > 0 ? ((convertedCount / allCount) * 100).toFixed(1) : 0;

        return res.status(200).json({
            leads,
            pagination: {
                page,
                limit,
                totalPages: Math.ceil(totalLeads / limit),
                totalLeads,
            },
            stats: {
                total: allCount,
                whatsappClicks: whatsappClicksCount,
                whatsappOrders: whatsappOrdersCount,
                cartAbandoned: cartAbandonedCount,
                converted: convertedCount,
                newLeads: newCount,
                conversionRate: Number(conversionRate),
            },
        });
    } catch (error) {
        console.error('getLeadsAdmin error:', error);
        return res.status(500).json({ message: 'Failed to fetch audience leads' });
    }
};

// @desc    Update lead follow-up status, notes, or tags
// @route   PUT /api/leads/admin/:id
// @access  Private/Admin
export const updateLeadAdmin = async (req, res) => {
    try {
        const { followUpStatus, note, tags } = req.body;
        const lead = await AudienceLead.findById(req.params.id);

        if (!lead) {
            return res.status(404).json({ message: 'Lead not found' });
        }

        if (followUpStatus) {
            lead.followUpStatus = followUpStatus;
            lead.lastContactedAt = new Date();
        }

        if (note && note.trim()) {
            lead.notes.push({
                text: note.trim(),
                addedBy: req.user?.name || 'Admin',
                createdAt: new Date(),
            });
            lead.lastContactedAt = new Date();
        }

        if (tags && Array.isArray(tags)) {
            lead.tags = tags;
        }

        const updatedLead = await lead.save();
        return res.status(200).json(updatedLead);
    } catch (error) {
        console.error('updateLeadAdmin error:', error);
        return res.status(500).json({ message: 'Failed to update lead' });
    }
};

// @desc    Delete lead
// @route   DELETE /api/leads/admin/:id
// @access  Private/Admin
export const deleteLeadAdmin = async (req, res) => {
    try {
        const lead = await AudienceLead.findById(req.params.id);
        if (!lead) {
            return res.status(404).json({ message: 'Lead not found' });
        }

        await lead.deleteOne();
        return res.status(200).json({ message: 'Lead deleted successfully' });
    } catch (error) {
        console.error('deleteLeadAdmin error:', error);
        return res.status(500).json({ message: 'Failed to delete lead' });
    }
};

// @desc    Export Audience Leads as CSV for Meta / Google Ads / WhatsApp Marketing
// @route   GET /api/leads/admin/export
// @access  Private/Admin
export const exportLeadsCSV = async (req, res) => {
    try {
        const { actionType, status } = req.query;
        let query = {};
        if (actionType && actionType !== 'all') query.actionType = actionType;
        if (status && status !== 'all') query.followUpStatus = status;

        const leads = await AudienceLead.find(query).sort({ createdAt: -1 });

        const headers = [
            'Customer Name',
            'Phone Number',
            'Email',
            'Action Type',
            'Product / Cart',
            'Value (INR)',
            'Status',
            'Last Note',
            'Created Date',
        ];

        const rows = leads.map((l) => {
            const lastNote = l.notes && l.notes.length > 0 ? l.notes[l.notes.length - 1].text.replace(/"/g, '""') : '';
            const prodName = (l.product?.name || (l.cartItems?.length ? `${l.cartItems.length} items in cart` : '')).replace(/"/g, '""');
            return [
                `"${(l.customerName || '').replace(/"/g, '""')}"`,
                `"${l.phone || ''}"`,
                `"${l.email || ''}"`,
                `"${l.actionType || ''}"`,
                `"${prodName}"`,
                `"${l.cartTotal || 0}"`,
                `"${l.followUpStatus || 'New'}"`,
                `"${lastNote}"`,
                `"${new Date(l.createdAt).toLocaleDateString()}"`,
            ].join(',');
        });

        const csvContent = [headers.join(','), ...rows].join('\n');

        res.setHeader('Content-Type', 'text/csv');
        res.setHeader('Content-Disposition', 'attachment; filename="hridved_audience_leads.csv"');
        return res.status(200).send(csvContent);
    } catch (error) {
        console.error('exportLeadsCSV error:', error);
        return res.status(500).json({ message: 'Failed to export CSV' });
    }
};
