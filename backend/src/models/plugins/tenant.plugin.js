import mongoose from 'mongoose';
import { currentStoreId } from '../../utils/tenant.js';

// Plugin nhiều quán: gắn storeId cho collection nghiệp vụ và tự lọc theo quán đang làm việc.
// - Tạo mới (save / create / insertMany): chưa có storeId thì lấy từ ngữ cảnh.
// - Truy vấn / cập nhật / xoá / đếm / aggregate: thêm điều kiện storeId nếu điều kiện chưa có.
// - Không có ngữ cảnh (Admin, job, script) thì không lọc: nơi gọi tự truyền storeId khi cần.
const QUERY_HOOKS = [
  'countDocuments',
  'deleteMany',
  'deleteOne',
  'distinct',
  'find',
  'findOne',
  'findOneAndDelete',
  'findOneAndReplace',
  'findOneAndUpdate',
  'replaceOne',
  'updateMany',
  'updateOne',
];

const ctxObjectId = () => {
  const id = currentStoreId();
  return id ? new mongoose.Types.ObjectId(id) : null;
};

export function tenantPlugin(schema) {
  schema.add({ storeId: { type: mongoose.Schema.Types.ObjectId, ref: 'Store', default: null, index: true } });

  schema.pre(QUERY_HOOKS, { query: true, document: false }, function scopeQuery() {
    const storeId = ctxObjectId();
    if (!storeId) return;
    if (Object.hasOwn(this.getFilter(), 'storeId')) return;
    this.where({ storeId });
  });

  schema.pre('aggregate', function scopeAggregate() {
    const storeId = ctxObjectId();
    if (!storeId) return;
    const first = this.pipeline()[0];
    if (first?.$match && Object.hasOwn(first.$match, 'storeId')) return;
    this.pipeline().unshift({ $match: { storeId } });
  });

  schema.pre('validate', function setStoreOnCreate() {
    if (this.isNew && !this.storeId) {
      const storeId = ctxObjectId();
      if (storeId) this.storeId = storeId;
    }
  });

  schema.pre('insertMany', function setStoreOnInsertMany(docs) {
    const storeId = ctxObjectId();
    if (!storeId) return;
    for (const d of Array.isArray(docs) ? docs : [docs]) if (d && !d.storeId) d.storeId = storeId;
  });
}
