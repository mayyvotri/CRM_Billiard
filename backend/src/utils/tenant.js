import { AsyncLocalStorage } from 'node:async_hooks';
import mongoose from 'mongoose';

// Ngữ cảnh "quán đang làm việc" cho mỗi request (mô hình nhiều quán, chốt 14/12/2026).
// authenticate() mở ngữ cảnh theo tài khoản đăng nhập; tenant.plugin.js đọc ngữ cảnh này để
// tự thêm điều kiện storeId vào mọi truy vấn của collection nghiệp vụ.
// Không có ngữ cảnh (Admin, job hệ thống, script) = không lọc theo quán.
const storage = new AsyncLocalStorage();

/** Chạy fn trong ngữ cảnh của 1 quán (storeId null = không lọc). */
export function runWithStore(storeId, fn) {
  return storage.run({ storeId: storeId ? String(storeId) : null }, fn);
}

/** storeId (chuỗi) của ngữ cảnh hiện tại, hoặc null. */
export function currentStoreId() {
  return storage.getStore()?.storeId ?? null;
}

/** Điều kiện lọc theo quán cho collection KHÔNG gắn plugin (users): {} khi không có ngữ cảnh. */
export function storeFilter() {
  const id = currentStoreId();
  return id ? { storeId: new mongoose.Types.ObjectId(id) } : {};
}

/** Khoá settings riêng từng quán: "<storeId>:<key>"; không có ngữ cảnh thì giữ khoá gốc. */
export function storeSettingKey(key) {
  const id = currentStoreId();
  return id ? `${id}:${key}` : key;
}
