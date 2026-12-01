
import express from 'express';
import {
    getProducts,
    getProductById,
    createProduct,
    updateProduct,
    reorderProducts,
    deleteProduct,
    createProductReview,
    getAllProductsReviewsAdmin,
    addAdminProductReview,
    deleteAdminProductReview,
    getSearchSuggestions,
} from '../controllers/productController.js';
import { protect, admin } from '../middleware/authMiddleware.js';

const router = express.Router();

router.route('/')
    .get(getProducts)
    .post(protect, admin, createProduct);

router.put('/reorder', protect, admin, reorderProducts);

router.get('/admin/reviews', protect, admin, getAllProductsReviewsAdmin);

router.get('/search/suggestions', getSearchSuggestions);

router.route('/:id/reviews').post(protect, createProductReview);
router.post('/:id/reviews/admin', protect, admin, addAdminProductReview);
router.delete('/:id/reviews/:reviewId', protect, admin, deleteAdminProductReview);

router.route('/:id')
    .get(getProductById)
    .delete(protect, admin, deleteProduct)
    .put(protect, admin, updateProduct);

export default router;
