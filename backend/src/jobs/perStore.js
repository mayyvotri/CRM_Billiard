import { Store } from '../models/Store.js';
import { runWithStore } from '../utils/tenant.js';

/**
 * Chạy một việc định kỳ lần lượt cho từng quán đang mở, trong ngữ cảnh của quán đó
 * (mọi truy vấn tự lọc theo quán, cấu hình lịch là của riêng quán).
 * Chưa có quán nào (chế độ 1 quán cũ) thì chạy 1 lần không gắn quán.
 * @returns {Promise<Array<{ storeId: string | null, result: unknown }>>}
 */
export async function forEachStore(task) {
  const stores = await Store.find({ status: 'ACTIVE' }, { _id: 1 }).lean();
  if (!stores.length) {
    if ((await Store.estimatedDocumentCount()) > 0) return [];
    return [{ storeId: null, result: await runWithStore(null, task) }];
  }
  const results = [];
  for (const s of stores) {
    try {
      results.push({ storeId: String(s._id), result: await runWithStore(s._id, task) });
    } catch (err) {
      console.error(`[job] Quán ${s._id}: ${err?.message ?? err}`);
    }
  }
  return results;
}
