import mongoose from 'mongoose';

// Kết nối MongoDB, dùng database diem_hen_crm (tài liệu mục 7)
export async function connectDB() {
  const uri = process.env.MONGODB_URI;

  if (!uri) {
    throw new Error('Chưa có MONGODB_URI trong file .env');
  }

  await mongoose.connect(uri, { dbName: 'diem_hen_crm' });
  console.log('Đã kết nối MongoDB');
}
