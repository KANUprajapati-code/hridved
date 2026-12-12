
import Product from '../models/Product.js';

// @desc    Fetch all products
// @route   GET /api/products
// @access  Public
// @desc    Fetch all products
// @route   GET /api/products
// @access  Public
const getProducts = async (req, res) => {
    const isBestseller = req.query.isBestseller === 'true';
    const pageSize = isBestseller ? 50 : (Number(req.query.pageSize) || 12);
    const page = Number(req.query.pageNumber) || 1;

    const andConditions = [];

    if (req.query.keyword) {
        const queryTerm = req.query.keyword.trim();
        const searchRegex = { $regex: queryTerm, $options: 'i' };
        andConditions.push({
            $or: [
                { name: searchRegex },
                { sku: searchRegex },
                { category: searchRegex },
                { concern: searchRegex },
                { concerns: searchRegex },
                { description: searchRegex },
                { ingredients: searchRegex },
                { keyIngredients: searchRegex },
                { benefits: searchRegex }
            ]
        });
    }

    if (req.query.category) {
        const categories = req.query.category.split(',').map(c => c.trim()).filter(Boolean);
        if (categories.length > 0) {
            const catRegexes = categories.map(c => new RegExp(`^${c.replace(/[-_]/g, '[ -_]')}$`, 'i'));
            andConditions.push({
                $or: [
                    { category: { $in: catRegexes } },
                    { category: { $in: categories } }
                ]
            });
        }
    }

    if (req.query.concern) {
        const concerns = req.query.concern.split(',').map(c => c.trim()).filter(Boolean);
        if (concerns.length > 0) {
            const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const concernRegexes = concerns.map((c) => {
                const base = c.split('(')[0].trim();
                return new RegExp(`^${escapeRegex(base)}`, 'i');
            });
            andConditions.push({
                $or: [
                    { concerns: { $in: concerns } },
                    { concern: { $in: concerns } },
                    { concerns: { $in: concernRegexes } },
                    { concern: { $in: concernRegexes } }
                ]
            });
        }
    }

    // Price filtering
    if (req.query.minPrice || req.query.maxPrice) {
        const priceFilter = {};
        if (req.query.minPrice) priceFilter.$gte = Number(req.query.minPrice);
        if (req.query.maxPrice) priceFilter.$lte = Number(req.query.maxPrice);
        andConditions.push({ price: priceFilter });
    }

    // In-Stock only filter
    if (req.query.inStock === 'true') {
        andConditions.push({ countInStock: { $gt: 0 } });
    }

    // Rating filter (min rating)
    if (req.query.rating) {
        andConditions.push({ rating: { $gte: Number(req.query.rating) } });
    }

    if (isBestseller) {
        andConditions.push({ isBestseller: true });
    }

    const keyword = andConditions.length > 0 ? { $and: andConditions } : {};

    // Sorting: default & 'featured' respect Admin displayOrder (1, 2, 3...)
    let sort = {};
    if (req.query.sort === 'price-asc') {
        sort = { price: 1 };
    } else if (req.query.sort === 'price-desc') {
        sort = { price: -1 };
    } else if (req.query.sort === 'newest') {
        sort = { createdAt: -1 };
    } else if (req.query.sort === 'rating') {
        sort = { rating: -1 };
    } else if (req.query.sort === 'featured') {
        sort = { displayOrder: 1, isFeatured: -1, isBestseller: -1, createdAt: -1 };
    } else {
        sort = { displayOrder: 1, createdAt: -1 };
    }

    const [count, products] = await Promise.all([
        Product.countDocuments(keyword),
        Product.find(keyword)
            .select('name price mrp image isBestseller countInStock rating numReviews monthlySoldCount category concern concerns isFeatured displayOrder packSize sku variants')
            .sort(sort)
            .limit(pageSize)
            .skip(pageSize * (page - 1))
            .lean()
    ]);

    if (req.query.noCache === 'true') {
        res.setHeader('Cache-Control', 'no-store');
    } else {
        // Edge CDN & browser caching: Ultra-fast repeat loads & quick propagation of reorders
        res.setHeader('Cache-Control', 'public, max-age=30, s-maxage=60, stale-while-revalidate=120');
    }

    res.json({ products, page, pages: Math.ceil(count / pageSize), count });
};

// @desc    Fetch single product
// @route   GET /api/products/:id
// @access  Public
const getProductById = async (req, res) => {
    const product = await Product.findById(req.params.id).lean();

    if (product) {
        if (req.query.noCache === 'true') {
            res.setHeader('Cache-Control', 'no-store');
        } else {
            res.setHeader('Cache-Control', 'public, max-age=30, s-maxage=120, stale-while-revalidate=300');
        }
        res.json(product);
    } else {
        res.status(404);
        throw new Error('Product not found');
    }
};

// @desc    Delete a product
// @route   DELETE /api/products/:id
// @access  Private/Admin
const deleteProduct = async (req, res) => {
    const product = await Product.findById(req.params.id);

    if (product) {
        await product.deleteOne();
        res.json({ message: 'Product removed' });
    } else {
        res.status(404);
        throw new Error('Product not found');
    }
};

// @desc    Create a product
// @route   POST /api/products
// @access  Private/Admin
const createProduct = async (req, res) => {
    const product = new Product({
        name: 'Sample name',
        price: 0,
        mrp: 0,
        user: req.user._id,
        image: '/images/sample.jpg',
        category: 'Sample category',
        countInStock: 0,
        numReviews: 0,
        description: 'Sample description',
        brand: 'Sample brand',
        benefits: 'Sample benefits',
        howToUse: 'Sample how to use',
        gst: 0,
        weight: 0.5,
    });

    const createdProduct = await product.save();
    res.status(201).json(createdProduct);
};

// @desc    Update a product
// @route   PUT /api/products/:id
// @access  Private/Admin
const updateProduct = async (req, res) => {
    const {
        name,
        price,
        mrp,
        sku,
        packSize,
        description,
        image,
        images,
        category,
        concern,
        concerns,
        countInStock,
        isBestseller,
        isFeatured,
        displayOrder,
        monthlySoldCount,
        brand,
        ingredients,
        keyIngredients,
        benefits,
        howToUse,
        precautions,
        storage,
        manufacturerDetails,
        verifiedDocuments,
        faqs,
        claimStatus,
        evidenceReference,
        childAgeGuidance,
        variants,
        gst,
        weight,
    } = req.body;

    const product = await Product.findById(req.params.id);

    if (product) {
        if (name !== undefined) product.name = name;
        if (price !== undefined) product.price = price;
        if (mrp !== undefined) product.mrp = mrp;
        if (sku !== undefined) product.sku = sku;
        if (packSize !== undefined) product.packSize = packSize;
        if (description !== undefined) product.description = description;
        if (image !== undefined) product.image = image;
        if (images !== undefined) product.images = images;
        if (category !== undefined) product.category = category;
        if (concern !== undefined) product.concern = concern;
        if (concerns !== undefined) product.concerns = concerns;
        if (countInStock !== undefined) product.countInStock = countInStock;
        if (isBestseller !== undefined) product.isBestseller = isBestseller;
        if (isFeatured !== undefined) product.isFeatured = isFeatured;
        if (displayOrder !== undefined && displayOrder !== '') {
            product.displayOrder = Math.max(1, Number(displayOrder) || 999);
        }
        if (monthlySoldCount !== undefined && monthlySoldCount !== '') {
            product.monthlySoldCount = Math.max(0, Number(monthlySoldCount) || 0);
        }
        if (brand !== undefined) product.brand = brand;
        if (ingredients !== undefined) product.ingredients = ingredients;
        if (keyIngredients !== undefined) product.keyIngredients = keyIngredients;
        if (benefits !== undefined) product.benefits = benefits;
        if (howToUse !== undefined) product.howToUse = howToUse;
        if (precautions !== undefined) product.precautions = precautions;
        if (storage !== undefined) product.storage = storage;
        if (manufacturerDetails !== undefined) product.manufacturerDetails = manufacturerDetails;
        if (verifiedDocuments !== undefined) product.verifiedDocuments = verifiedDocuments;
        if (faqs !== undefined) product.faqs = faqs;
        if (claimStatus !== undefined) product.claimStatus = claimStatus;
        if (evidenceReference !== undefined) product.evidenceReference = evidenceReference;
        if (childAgeGuidance !== undefined) product.childAgeGuidance = childAgeGuidance;
        if (variants !== undefined) product.variants = variants;
        if (gst !== undefined) product.gst = gst;
        if (weight !== undefined) product.weight = weight;

        const updatedProduct = await product.save();
        res.json(updatedProduct);
    } else {
        res.status(404);
        throw new Error('Product not found');
    }
};

const sanitizeReviewImages = (images) => {
    if (!Array.isArray(images)) return [];
    return images
        .map((img) => (typeof img === 'string' ? img.trim() : ''))
        .filter(Boolean)
        .slice(0, 5);
};

const recalculateProductRating = (product) => {
    product.numReviews = product.reviews.length;
    if (product.numReviews === 0) {
        product.rating = 0;
    } else {
        const avg = product.reviews.reduce((acc, item) => (Number(item.rating) || 0) + acc, 0) / product.numReviews;
        product.rating = Math.round(avg * 10) / 10;
    }
};

// @desc    Create new review
// @route   POST /api/products/:id/reviews
// @access  Private
const createProductReview = async (req, res) => {
    const { rating, comment, location, images } = req.body;

    const product = await Product.findById(req.params.id);

    if (product) {
        const alreadyReviewed = product.reviews.find(
            (r) => r.user && r.user.toString() === req.user._id.toString()
        );

        if (alreadyReviewed) {
            res.status(400);
            throw new Error('Product already reviewed');
        }

        const clampedRating = Math.min(5, Math.max(1, Number(rating) || 5));
        const review = {
            name: req.user.name || 'Hridved Customer',
            location: location ? String(location).trim() : '',
            rating: clampedRating,
            comment: String(comment || '').trim(),
            images: sanitizeReviewImages(images),
            isVerified: true,
            isAdminAdded: false,
            reviewDate: new Date(),
            user: req.user._id,
        };

        product.reviews.push(review);
        recalculateProductRating(product);

        await product.save();
        res.status(201).json({ message: 'Review added' });
    } else {
        res.status(404);
        throw new Error('Product not found');
    }
};

// @desc    Get all products with reviews for Admin Reviews Manager
// @route   GET /api/products/admin/reviews
// @access  Private/Admin
const getAllProductsReviewsAdmin = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const products = await Product.find({})
        .select('name image category rating numReviews monthlySoldCount displayOrder reviews')
        .sort({ displayOrder: 1, createdAt: -1 })
        .lean();
    res.json({ products });
};

// @desc    Admin add curated/dummy customer review to a product
// @route   POST /api/products/:id/reviews/admin
// @access  Private/Admin
const addAdminProductReview = async (req, res) => {
    const { name, rating, comment, location, reviewDate, isVerified, images } = req.body;

    if (!name || !String(name).trim()) {
        res.status(400);
        throw new Error('Reviewer name is required');
    }
    if (!comment || !String(comment).trim()) {
        res.status(400);
        throw new Error('Review comment is required');
    }

    const product = await Product.findById(req.params.id);
    if (!product) {
        res.status(404);
        throw new Error('Product not found');
    }

    const parsedDate = reviewDate ? new Date(reviewDate) : new Date();
    const safeDate = Number.isNaN(parsedDate.getTime()) ? new Date() : parsedDate;

    product.reviews.push({
        name: String(name).trim(),
        location: location ? String(location).trim() : '',
        rating: Math.min(5, Math.max(1, Number(rating) || 5)),
        comment: String(comment).trim(),
        images: sanitizeReviewImages(images),
        isVerified: isVerified !== false,
        isAdminAdded: true,
        reviewDate: safeDate,
    });

    recalculateProductRating(product);
    await product.save();

    res.status(201).json({
        message: 'Review added successfully',
        reviews: product.reviews,
        rating: product.rating,
        numReviews: product.numReviews,
    });
};

// @desc    Admin delete a review from a product
// @route   DELETE /api/products/:id/reviews/:reviewId
// @access  Private/Admin
const deleteAdminProductReview = async (req, res) => {
    const product = await Product.findById(req.params.id);
    if (!product) {
        res.status(404);
        throw new Error('Product not found');
    }

    const initialLen = product.reviews.length;
    product.reviews = product.reviews.filter(
        (rev) => rev._id.toString() !== req.params.reviewId
    );

    if (product.reviews.length === initialLen) {
        res.status(404);
        throw new Error('Review not found');
    }

    recalculateProductRating(product);
    await product.save();

    res.json({
        message: 'Review deleted successfully',
        reviews: product.reviews,
        rating: product.rating,
        numReviews: product.numReviews,
    });
};

// @desc    Get autocomplete search suggestions
// @route   GET /api/products/search/suggestions?q=...
// @access  Public
const getSearchSuggestions = async (req, res) => {
    const q = req.query.q ? req.query.q.trim() : '';
    if (!q || q.length < 2) {
        return res.json({ products: [], categories: [], concerns: [], ingredients: [] });
    }

    const regex = new RegExp(q, 'i');

    const [products, matchingCategories] = await Promise.all([
        Product.find({
            $or: [
                { name: regex },
                { sku: regex },
                { category: regex },
                { concern: regex },
                { ingredients: regex },
                { keyIngredients: regex }
            ]
        })
        .select('name image price mrp packSize category sku countInStock rating numReviews')
        .limit(6)
        .lean(),

        Product.distinct('category', { category: regex })
    ]);

    // Classical Ayurvedic ingredients catalog for suggestions
    const approvedIngredients = [
        '24K Swarna Bhasma',
        'Medhya Brahmi',
        'Shankhpushpi',
        'Vacha',
        'Desi Cow Ghee',
        'A2 Bilona Ghee',
        'Kashmiri Saffron (Kesar)',
        'Rosemary Essential Oil',
        'Kumkumadi Tailam',
        'Raktachandana (Red Sandalwood)',
        'Lodhra',
        'Manjistha',
        'Nirgundi (Joint Care)',
        'Mahanarayan Tailam'
    ];

    const matchingIngredients = approvedIngredients.filter(ing => 
        ing.toLowerCase().includes(q.toLowerCase())
    ).slice(0, 4);

    res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=180, stale-while-revalidate=300');
    res.json({
        products,
        categories: matchingCategories.slice(0, 4),
        ingredients: matchingIngredients
    });
};

// @desc    Bulk update product display order (1, 2, 3...)
// @route   PUT /api/products/reorder
// @access  Private/Admin
const reorderProducts = async (req, res) => {
    const { orders } = req.body;
    if (!Array.isArray(orders) || orders.length === 0) {
        return res.status(400).json({ message: 'Invalid product order payload' });
    }

    const bulkOps = orders
        .filter((item) => item && item.id)
        .map((item) => ({
            updateOne: {
                filter: { _id: item.id },
                update: { $set: { displayOrder: Math.max(1, Number(item.displayOrder) || 999) } },
            },
        }));

    if (bulkOps.length > 0) {
        await Product.bulkWrite(bulkOps);
    }

    res.json({ success: true, updated: bulkOps.length });
};

export {
    getProducts,
    getProductById,
    deleteProduct,
    createProduct,
    updateProduct,
    reorderProducts,
    createProductReview,
    getAllProductsReviewsAdmin,
    addAdminProductReview,
    deleteAdminProductReview,
    getSearchSuggestions,
};
