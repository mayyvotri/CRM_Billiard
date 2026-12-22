import { AppError } from '../utils/AppError.js';

// Chặn request nếu người dùng thiếu BẤT KỲ permission nào được yêu cầu.
// Dùng sau authenticate: router.post('/', authenticate, authorize('customer.write'), ...)
export function authorize(...required) {
  return (req, res, next) => {
    const granted = req.user?.permissions;
    if (!granted || !required.every((p) => granted.has(p))) {
      return next(new AppError('FORBIDDEN', 'Bạn không có quyền thực hiện thao tác này'));
    }
    return next();
  };
}

// Cho qua nếu có ÍT NHẤT 1 permission trong danh sách (vd tài khoản nhân viên: user.manage hoặc staff.manage)
export function authorizeAny(...anyOf) {
  return (req, res, next) => {
    const granted = req.user?.permissions;
    if (!granted || !anyOf.some((p) => granted.has(p))) {
      return next(new AppError('FORBIDDEN', 'Bạn không có quyền thực hiện thao tác này'));
    }
    return next();
  };
}
