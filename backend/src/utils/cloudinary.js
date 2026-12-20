import crypto from 'node:crypto';
import { AppError } from './AppError.js';

// Tải ảnh lên Cloudinary bằng Upload API có ký (không cần package SDK).
// Cấu hình trong .env: CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET.
// Test thay hàm tải lên bằng setCloudinaryUploaderForTest (không gọi mạng).

// Thư mục theo loại ảnh (mặc định: ảnh quà, giữ như cũ cho các nơi đang gọi)
export const FOLDERS = Object.freeze({
  REWARDS: 'diem-hen-crm/rewards',
  CATALOG: 'diem-hen-crm/catalog',
  AVATARS: 'diem-hen-crm/avatars',
  STORE_LOGOS: 'diem-hen-crm/store-logos',
});
const FOLDER = FOLDERS.REWARDS;

function credentials() {
  const { CLOUDINARY_CLOUD_NAME: cloud, CLOUDINARY_API_KEY: apiKey, CLOUDINARY_API_SECRET: secret } = process.env;
  if (!cloud || !apiKey || !secret) {
    throw new AppError('INTERNAL_ERROR', 'Chưa cấu hình Cloudinary (CLOUDINARY_CLOUD_NAME / API_KEY / API_SECRET)');
  }
  return { cloud, apiKey, secret };
}

async function realUpload(dataUrl, folder = FOLDER) {
  const { cloud, apiKey, secret } = credentials();
  const timestamp = Math.floor(Date.now() / 1000);
  // Chữ ký: sha1 của các tham số (sắp theo tên) nối API secret
  const signature = crypto.createHash('sha1').update(`folder=${folder}&timestamp=${timestamp}${secret}`).digest('hex');
  const form = new FormData();
  form.append('file', dataUrl);
  form.append('api_key', apiKey);
  form.append('timestamp', String(timestamp));
  form.append('folder', folder);
  form.append('signature', signature);
  let res;
  try {
    res = await fetch(`https://api.cloudinary.com/v1_1/${cloud}/image/upload`, { method: 'POST', body: form });
  } catch {
    throw new AppError('INTERNAL_ERROR', 'Không kết nối được Cloudinary');
  }
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.secure_url) throw new AppError('INTERNAL_ERROR', `Tải ảnh lên Cloudinary thất bại${json?.error?.message ? `: ${json.error.message}` : ''}`);
  return { url: json.secure_url, publicId: json.public_id };
}

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/**
 * Kiểm tra ảnh data URL base64 trước khi tải lên: đúng định dạng JPG / PNG / WEBP (cả MIME lẫn chữ ký file thật)
 * và không vượt dung lượng. Sai → VALIDATION_ERROR trên field body.dataUrl. Trả về số byte của ảnh.
 */
export function validateImageDataUrl(dataUrl, maxBytes) {
  const m = /^data:([a-z/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl ?? '');
  const invalid = (message) => new AppError('VALIDATION_ERROR', 'Ảnh không hợp lệ', [{ field: 'body.dataUrl', message }]);
  if (!m) throw invalid('Dữ liệu ảnh không hợp lệ');
  if (!IMAGE_TYPES.includes(m[1].toLowerCase())) throw invalid('Chỉ nhận ảnh JPG, PNG hoặc WEBP');
  const bytes = Buffer.from(m[2], 'base64');
  if (bytes.length > maxBytes) throw invalid(`Ảnh tối đa ${Math.round(maxBytes / 1024 / 1024)}MB`);
  const sig = bytes.subarray(0, 12);
  const isJpg = sig[0] === 0xff && sig[1] === 0xd8;
  const isPng = sig.subarray(0, 4).toString('hex') === '89504e47';
  const isWebp = sig.subarray(0, 4).toString() === 'RIFF' && sig.subarray(8, 12).toString() === 'WEBP';
  if (!(isJpg || isPng || isWebp)) throw invalid('Tệp không phải ảnh JPG, PNG hoặc WEBP');
  return bytes.length;
}

/** Xoá ảnh trên Cloudinary (Destroy API có ký). Trả true nếu xoá được / không còn ảnh. */
async function realDelete(publicId) {
  const { cloud, apiKey, secret } = credentials();
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = crypto.createHash('sha1').update(`public_id=${publicId}&timestamp=${timestamp}${secret}`).digest('hex');
  const form = new FormData();
  form.append('public_id', publicId);
  form.append('api_key', apiKey);
  form.append('timestamp', String(timestamp));
  form.append('signature', signature);
  const res = await fetch(`https://api.cloudinary.com/v1_1/${cloud}/image/destroy`, { method: 'POST', body: form });
  const json = await res.json().catch(() => null);
  return res.ok && ['ok', 'not found'].includes(json?.result);
}

let uploader = realUpload;
let deleter = realDelete;
export const uploadImage = (dataUrl, folder = FOLDER) => uploader(dataUrl, folder);
export function setCloudinaryUploaderForTest(fn) {
  uploader = fn ?? realUpload;
}
export function setCloudinaryDeleterForTest(fn) {
  deleter = fn ?? realDelete;
}

/**
 * Xoá ảnh cũ "cố gắng hết sức": lỗi mạng / Cloudinary chỉ ghi log, KHÔNG làm hỏng thao tác chính
 * (DB đã lưu ảnh mới; ảnh cũ sót lại chỉ tốn dung lượng).
 */
export async function deleteImageSafe(publicId) {
  if (!publicId) return false;
  try {
    const ok = await deleter(publicId);
    if (!ok) console.error(`[cloudinary] Không xoá được ảnh ${publicId}`);
    return ok;
  } catch (err) {
    console.error(`[cloudinary] Lỗi xoá ảnh ${publicId}:`, err?.message ?? err);
    return false;
  }
}
