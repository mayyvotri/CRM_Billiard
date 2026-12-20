// Chuẩn hoá số điện thoại Việt Nam về dạng 0xxxxxxxxx (10 số).
// Ví dụ: "+84 912 345 678", "84912345678", "0912.345.678" -> "0912345678".
// Trả về null nếu không phải số di động/cố định hợp lệ.
export function normalizePhone(input) {
  if (typeof input !== 'string') return null;

  let digits = input.replace(/[\s.\-()]/g, '');
  if (digits.startsWith('+84')) digits = '0' + digits.slice(3);
  else if (digits.startsWith('84') && digits.length === 11) digits = '0' + digits.slice(2);

  return /^0[1-9]\d{8}$/.test(digits) ? digits : null;
}

// Che một phần số điện thoại cho người không có quyền customer.viewFullPhone.
// "0912345678" -> "0912***678"
export function maskPhone(phone) {
  if (!phone || phone.length < 7) return phone;
  return phone.slice(0, 4) + '***' + phone.slice(-3);
}
