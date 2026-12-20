import { AppError } from '../utils/AppError.js';

// Kiểm tra req.body / req.query / req.params bằng Zod schema.
// Dữ liệu hợp lệ (đã trim, ép kiểu, bỏ trường lạ) được ghi vào req.validated.
//   router.post('/', validate({ body: createCustomerSchema }), controller)
export function validate(schemas) {
  return (req, res, next) => {
    req.validated = {};
    const details = [];

    for (const part of ['params', 'query', 'body']) {
      if (!schemas[part]) continue;
      const result = schemas[part].safeParse(req[part] ?? {});
      if (result.success) {
        req.validated[part] = result.data;
      } else {
        for (const issue of result.error.issues) {
          details.push({ field: [part, ...issue.path].join('.'), message: issue.message });
        }
      }
    }

    if (details.length) {
      return next(new AppError('VALIDATION_ERROR', 'Dữ liệu không hợp lệ', details));
    }
    return next();
  };
}
