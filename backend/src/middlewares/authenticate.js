import jwt from 'jsonwebtoken';
import { AppError } from '../utils/AppError.js';
import { resolvePermissions, staffTypeOf } from '../utils/permissions.js';
import { runWithStore } from '../utils/tenant.js';
import { User } from '../models/User.js';
import { Store } from '../models/Store.js';

// Trạng thái tài khoản nội bộ bị chặn ngay cả khi access token còn hạn (UC-09: khóa là đá ra ngay)
const BLOCKED_STATUSES = ['LOCKED', 'INACTIVE'];
const INTERNAL_ROLES = ['STAFF', 'BOSS', 'ADMIN'];
const STORE_ROLES = ['STAFF', 'BOSS'];

// Xác thực Access Token trong header "Authorization: Bearer <token>".
// Payload token: { sub: userId, role, permissions?: [], revoked?: [], customerId?: string | null, storeId?: string | null }.
// Token do auth.service.js (issueTokens) cấp.
// Với STAFF / BOSS / ADMIN: tra thêm trạng thái tài khoản trong DB mỗi request -> bị khóa thì 401 ngay
// (quyết định 23/11/2026, M32). Khách hàng không tra để giữ API khách nhanh.
//
// Nhiều quán (14/12/2026): xác định quán đang làm việc rồi chạy phần còn lại của request trong ngữ cảnh quán đó
// (utils/tenant.js) để mọi truy vấn collection nghiệp vụ tự lọc theo quán.
// - BOSS / STAFF: quán lấy từ DB (users.storeId), không tin token; quán bị khoá -> 401.
// - CUSTOMER: quán = thẻ hội viên đang chọn (storeId trong token, đi cùng customerId).
// - ADMIN: không có quán -> không lọc (Admin không có quyền nghiệp vụ).
export async function authenticate(req, res, next) {
  const header = req.get('Authorization') || '';
  const [scheme, token] = header.split(' ');

  if (scheme !== 'Bearer' || !token) {
    return next(new AppError('UNAUTHENTICATED', 'Bạn chưa đăng nhập'));
  }

  let user;
  try {
    user = await resolveAccessToken(token);
  } catch (err) {
    return next(err);
  }
  req.user = user;
  return runWithStore(user.storeId, () => next());
}

/**
 * Kiểm tra access token + trạng thái tài khoản / quán, trả `req.user`. Dùng chung cho REST (authenticate)
 * và kết nối realtime (sockets/index.js). Ném AppError UNAUTHENTICATED / FORBIDDEN như mô tả ở trên.
 */
export async function resolveAccessToken(token) {
  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_ACCESS_SECRET);
  } catch {
    throw new AppError('UNAUTHENTICATED', 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn');
  }

  let storeId = null;
  let staffType = null;
  if (INTERNAL_ROLES.includes(payload.role)) {
    const user = await User.findById(payload.sub).select('status storeId staffType').lean();
    // Loại tài khoản nhân viên lấy từ DB (đổi loại có hiệu lực ngay, không tin token)
    if (user) staffType = staffTypeOf({ role: payload.role, staffType: user.staffType });
    if (user && BLOCKED_STATUSES.includes(user.status)) {
      throw new AppError('UNAUTHENTICATED', 'Tài khoản đã bị khóa, vui lòng liên hệ quản lý', [{ reason: 'ACCOUNT_DISABLED' }]);
    }
    if (STORE_ROLES.includes(payload.role) && user) {
      if (user.storeId) {
        const store = await Store.findById(user.storeId).select('status').lean();
        if (!store || store.status !== 'ACTIVE') {
          throw new AppError('UNAUTHENTICATED', 'Quán đang bị khóa, vui lòng liên hệ quản trị hệ thống', [{ reason: 'STORE_LOCKED' }]);
        }
        storeId = String(user.storeId);
      } else if ((await Store.estimatedDocumentCount()) > 0) {
        // Đã chạy chế độ nhiều quán mà tài khoản nội bộ chưa gắn quán -> không cho thấy dữ liệu của mọi quán
        throw new AppError('FORBIDDEN', 'Tài khoản chưa được gán vào quán nào, vui lòng liên hệ quản trị hệ thống', [{ reason: 'NO_STORE' }]);
      }
    }
  } else {
    storeId = payload.storeId ?? null;
  }

  return {
    id: payload.sub,
    role: payload.role,
    // Có với role CUSTOMER: dùng để chặn IDOR (khách chỉ xem dữ liệu của chính mình)
    customerId: payload.customerId ?? null,
    // Quán đang làm việc (null với ADMIN)
    storeId,
    // Nhân viên: COUNTER (tài khoản quầy) / EMPLOYEE (nhân viên); vai trò khác: null
    staffType,
    permissions: resolvePermissions(payload.role, payload.permissions, payload.revoked, staffType),
  };
}
