import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize } from '../middlewares/authorize.js';
import { validate } from '../middlewares/validate.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import {
  createStoreSchema,
  listStoresQuerySchema,
  storeIdParamsSchema,
  updateStoreSchema,
  updateStoreStatusSchema,
  changeOwnerSchema,
} from '../validators/store.validator.js';
import * as storeController from '../controllers/store.controller.js';
import * as adminController from '../controllers/admin.controller.js';
import { storeOverviewQuerySchema } from '../validators/admin.validator.js';

// Nhiều quán (14/12/2026). /stores/public công khai (màn đăng ký chọn quán);
// còn lại chỉ Admin hệ thống (quyền store.manage).
const router = Router();

router.get('/public', asyncHandler(storeController.listPublicStores));

router.use(authenticate, authorize('store.manage'));
router.get('/', validate({ query: listStoresQuerySchema }), asyncHandler(storeController.listStores));
router.post('/', validate({ body: createStoreSchema }), asyncHandler(storeController.createStore));

const params = { params: storeIdParamsSchema };
router.get('/:id', validate(params), asyncHandler(storeController.getStore));
// Chi tiết quán cho Admin: số liệu theo tháng + lịch sử mở / sửa / khoá quán
router.get('/:id/overview', validate({ ...params, query: storeOverviewQuerySchema }), asyncHandler(adminController.getStoreOverview));
router.patch('/:id', validate({ ...params, body: updateStoreSchema }), asyncHandler(storeController.updateStore));
// Đổi chủ quán: chủ cũ bị khoá vĩnh viễn, tạo tài khoản chủ mới
router.post('/:id/owner', validate({ ...params, body: changeOwnerSchema }), asyncHandler(storeController.changeOwner));
router.patch('/:id/status', validate({ ...params, body: updateStoreStatusSchema }), asyncHandler(storeController.updateStoreStatus));

export default router;
