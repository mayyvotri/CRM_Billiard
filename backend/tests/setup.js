import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { Types } from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';

// Biến môi trường riêng cho test (không đọc file .env thật)
process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'test-access-secret';
process.env.JWT_ACCESS_EXPIRES_IN = '2h';
process.env.JWT_REFRESH_EXPIRES_IN = '30d';
// bcrypt cost thấp chỉ để test chạy nhanh; production mặc định 12
process.env.BCRYPT_ROUNDS = '4';

let replSet;

// Bật MongoDB tạm dạng replica set (để chạy được transaction) và tạo index cho mọi model.
// Gọi trong before() của mỗi file test, SAU khi đã import app (để model được đăng ký).
export async function startTestDB() {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(replSet.getUri(), { dbName: 'diem_hen_crm_test' });
  await mongoose.connection.syncIndexes();
}

export async function stopTestDB() {
  await mongoose.disconnect();
  await replSet?.stop();
}

// Xoá dữ liệu giữa các test, giữ lại index
export async function clearDB() {
  const collections = await mongoose.connection.db.collections();
  await Promise.all(collections.map((c) => c.deleteMany({})));
}

// Ký Access Token giả để gọi API. Ví dụ: signToken({ role: 'STAFF' })
// Token khách hàng: signToken({ role: 'CUSTOMER', customerId })
export function signToken({ role = 'BOSS', permissions = [], userId = new Types.ObjectId(), customerId } = {}) {
  const payload = { sub: userId.toString(), role, permissions };
  if (customerId) payload.customerId = customerId.toString();
  return jwt.sign(payload, process.env.JWT_ACCESS_SECRET, {
    expiresIn: '15m',
  });
}
