import { Router } from 'express';
import { authenticate } from '../middlewares/authenticate.js';
import { authorize } from '../middlewares/authorize.js';
import { asyncHandler } from '../middlewares/errorHandler.js';
import { validate } from '../middlewares/validate.js';
import * as c from '../controllers/catalog.controller.js';
import {
  catalogImageSchema,
  createItemSchema,
  createTableSchema,
  itemIdParamsSchema,
  itemStatusSchema,
  listItemsQuerySchema,
  listTablesQuerySchema,
  tableIdParamsSchema,
  tableStatusSchema,
  updateItemSchema,
  updateTableSchema,
} from '../validators/catalog.validator.js';

// Nhóm /catalog (UC-B01, màn M18): xem = nhân viên quầy (invoice.create); thêm / sửa / ngừng bán = Boss (settings.manage).
const router = Router();
const view = [authenticate, authorize('invoice.create')];
const manage = [authenticate, authorize('settings.manage')];
const iid = { params: itemIdParamsSchema };
const tid = { params: tableIdParamsSchema };

router.get('/items', ...view, validate({ query: listItemsQuerySchema }), asyncHandler(c.listItems));
router.post('/items', ...manage, validate({ body: createItemSchema }), asyncHandler(c.createItem));
router.put('/items/:id', ...manage, validate({ ...iid, body: updateItemSchema }), asyncHandler(c.updateItem));
router.patch('/items/:id/status', ...manage, validate({ ...iid, body: itemStatusSchema }), asyncHandler(c.setItemStatus));
router.delete('/items/:id', ...manage, validate(iid), asyncHandler(c.deleteItem));
router.post('/images', ...manage, validate({ body: catalogImageSchema }), asyncHandler(c.uploadImage));

router.get('/tables', ...view, validate({ query: listTablesQuerySchema }), asyncHandler(c.listTables));
router.post('/tables', ...manage, validate({ body: createTableSchema }), asyncHandler(c.createTable));
router.put('/tables/:id', ...manage, validate({ ...tid, body: updateTableSchema }), asyncHandler(c.updateTable));
router.patch('/tables/:id/status', ...manage, validate({ ...tid, body: tableStatusSchema }), asyncHandler(c.setTableStatus));
router.delete('/tables/:id', ...manage, validate(tid), asyncHandler(c.deleteTable));

export default router;
