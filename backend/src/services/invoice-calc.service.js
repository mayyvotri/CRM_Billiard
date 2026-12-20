// Hàm tính tiền hóa đơn THUẦN (không đụng DB) – dùng chung cho tạo / sửa / áp voucher / thanh toán / hoàn tiền.
// Quy tắc (tài liệu mục 2.1, UC-17, UC-21, UC-63):
// - lineAmount = quantity × unitPrice (dòng giờ chơi: theo phút thực tế × đơn giá giờ, làm tròn xuống theo đồng).
// - Giảm giá cấp hóa đơn phân bổ theo tỷ lệ giá trị từng dòng, làm tròn xuống ở từng dòng, phần dư dồn dòng lớn nhất.
// - Thứ tự: giảm tay trước (trên mọi dòng), voucher sau (chỉ trên dòng voucher áp được, trên phần còn lại sau giảm tay).
// - eligibleAmount của dòng = lineAmount − allocatedDiscount nếu dòng được tích điểm (điểm tính trên tiền khách thực trả).

export const TABLE_CATEGORY = { POCKET: 'TABLE_POCKET', CARAM: 'TABLE_CARAM' };
export const isTableLine = (l) => l.category === 'TABLE_POCKET' || l.category === 'TABLE_CARAM';

/** Tiền giờ chơi của một đoạn: số phút đủ × đơn giá giờ / 60, làm tròn xuống. 105 phút × 80.000 = 140.000 (TC-M16-30). */
export function tableCharge(hourlyRate, startAt, endAt) {
  const minutes = Math.max(0, Math.floor((new Date(endAt) - new Date(startAt)) / 60000));
  return { minutes, amount: Math.floor((minutes * hourlyRate) / 60), hours: Math.round((minutes / 60) * 100) / 100 };
}

/** Dòng tiền giờ chơi cho một đoạn giờ ở một bàn */
export function makeTableLine(table, startAt, endAt) {
  const { amount, hours } = tableCharge(table.hourlyRate, startAt, endAt);
  return {
    serviceItemId: null,
    name: `Giờ chơi ${table.area === 'POCKET' ? 'Pocket' : 'Carom'} ${table.tableCode}`,
    category: TABLE_CATEGORY[table.area],
    quantity: hours,
    unitPrice: table.hourlyRate,
    lineAmount: amount,
    isPointEligible: true,
    tableCode: table.tableCode,
    startAt: new Date(startAt),
    endAt: new Date(endAt),
  };
}

/**
 * Phân bổ `amount` theo tỷ lệ `weights` (số nguyên ≥ 0): làm tròn xuống từng phần, phần dư dồn vào phần có trọng số lớn nhất.
 * Không phần nào vượt trọng số của nó (amount ≤ Σ weights).
 */
export function allocate(amount, weights) {
  const total = weights.reduce((s, w) => s + w, 0);
  if (amount <= 0 || total <= 0) return weights.map(() => 0);
  const parts = weights.map((w) => Math.floor((amount * w) / total));
  let rest = amount - parts.reduce((s, p) => s + p, 0);
  // Dồn dư vào dòng lớn nhất (nếu dòng đó đã chạm trần thì dòng lớn kế tiếp)
  const order = weights.map((w, i) => i).sort((a, b) => weights[b] - weights[a] || a - b);
  for (const i of order) {
    if (rest <= 0) break;
    const room = weights[i] - parts[i];
    const add = Math.min(room, rest);
    parts[i] += add;
    rest -= add;
  }
  return parts;
}

/** Số tiền giảm tay thực tế (PERCENT làm tròn xuống, AMOUNT không vượt tạm tính) */
export function manualDiscountOf(manual, subtotal) {
  if (!manual?.type || !manual.value) return 0;
  if (manual.type === 'PERCENT') return Math.floor((subtotal * Math.min(100, manual.value)) / 100);
  return Math.min(manual.value, subtotal);
}

/** Dòng nào voucher áp được: theo nhóm dịch vụ (rỗng = mọi nhóm) và khu vực của hóa đơn (rỗng = mọi khu). */
export function voucherLineMask(voucher, lines, area) {
  const areaOk = !voucher.applicableAreas?.length || (area && voucher.applicableAreas.includes(area));
  return lines.map((l) => Boolean(areaOk) && (!voucher.applicableCategories?.length || voucher.applicableCategories.includes(l.category)));
}

/**
 * Lý do voucher không áp được (null = áp được) + số tiền giảm. `base[i]` = phần còn lại của dòng i sau các giảm trước.
 * Trả { reason, discount }.
 */
export function voucherDiscount(voucher, lines, area, base, subtotal) {
  if (voucher.minInvoiceAmount && subtotal < voucher.minInvoiceAmount) return { reason: 'MIN_INVOICE_AMOUNT', discount: 0 };
  const areaOk = !voucher.applicableAreas?.length || (area && voucher.applicableAreas.includes(area));
  if (!areaOk) return { reason: 'AREA_NOT_APPLICABLE', discount: 0 };
  const mask = voucherLineMask(voucher, lines, area);
  const eligibleBase = base.reduce((s, b, i) => s + (mask[i] ? b : 0), 0);
  if (eligibleBase <= 0) return { reason: 'NO_ELIGIBLE_LINES', discount: 0 };
  let discount;
  if (voucher.discountType === 'PERCENT') {
    discount = Math.floor((eligibleBase * voucher.discountValue) / 100);
    if (voucher.maxDiscountAmount) discount = Math.min(discount, voucher.maxDiscountAmount);
  } else discount = Math.min(voucher.discountValue, eligibleBase);
  return { reason: null, discount };
}

/**
 * Tính lại toàn bộ hóa đơn.
 * @param {{ lines: object[], area?: string|null, manualDiscount?: {type,value}|null, vouchers?: {voucher: object, customerVoucherId, voucherCode, name}[], depositAmount?: number }} input
 * @returns lines đã có allocatedDiscount/eligibleAmount, các tổng, appliedVouchers và danh sách voucher không còn áp được.
 */
export function computeInvoice({ lines, area = null, manualDiscount = null, vouchers = [], depositAmount = 0 }) {
  const out = lines.map((l) => ({ ...l, lineAmount: l.lineAmount ?? l.quantity * l.unitPrice }));
  const subtotal = out.reduce((s, l) => s + l.lineAmount, 0);
  const manualDiscountAmount = manualDiscountOf(manualDiscount, subtotal);
  const manualAlloc = allocate(manualDiscountAmount, out.map((l) => l.lineAmount));
  const remaining = out.map((l, i) => l.lineAmount - manualAlloc[i]);
  const discounts = out.map((l, i) => manualAlloc[i]);

  const appliedVouchers = [];
  const rejected = [];
  for (const v of vouchers) {
    const { reason, discount } = voucherDiscount(v.voucher, out, area, remaining, subtotal);
    if (reason || discount <= 0) {
      rejected.push({ ...v, reason: reason ?? 'NO_ELIGIBLE_LINES' });
      continue;
    }
    const mask = voucherLineMask(v.voucher, out, area);
    const alloc = allocate(discount, remaining.map((r, i) => (mask[i] ? r : 0)));
    alloc.forEach((a, i) => {
      remaining[i] -= a;
      discounts[i] += a;
    });
    appliedVouchers.push({ customerVoucherId: v.customerVoucherId, voucherCode: v.voucherCode, name: v.name ?? v.voucher.name ?? '', discountAmount: discount });
  }

  const finalLines = out.map((l, i) => ({
    ...l,
    allocatedDiscount: discounts[i],
    eligibleAmount: l.isPointEligible ? l.lineAmount - discounts[i] : 0,
  }));
  const voucherDiscountAmount = appliedVouchers.reduce((s, v) => s + v.discountAmount, 0);
  const discountAmount = manualDiscountAmount + voucherDiscountAmount;
  const totalAmount = subtotal - discountAmount;
  return {
    lines: finalLines,
    subtotal,
    manualDiscountAmount,
    voucherDiscountAmount,
    discountAmount,
    totalAmount,
    eligibleAmount: finalLines.reduce((s, l) => s + l.eligibleAmount, 0),
    amountDue: Math.max(0, totalAmount - (depositAmount || 0)),
    appliedVouchers,
    rejectedVouchers: rejected,
  };
}

/** Số tiền tích điểm theo cấu hình: chỉ các dòng thuộc eligibleCategories (rỗng = mọi nhóm), trừ phần đã hoàn của từng dòng. */
export function eligibleForConfig(lines, config, refundedByLine = []) {
  const cats = config?.eligibleCategories ?? [];
  return lines.reduce((s, l, i) => {
    if (!l.isPointEligible || (cats.length && !cats.includes(l.category))) return s;
    const lineNet = l.lineAmount - (l.allocatedDiscount ?? 0);
    const refundedShare = Math.min(lineNet, refundedByLine[i] ?? 0);
    return s + Math.max(0, lineNet - refundedShare);
  }, 0);
}

/** Phân bổ số tiền hoàn theo tỷ lệ phần còn lại của từng dòng (khi chỉ nhập tổng tiền hoàn – mục 2.1). */
export function allocateRefund(amount, lines, refundedByLine = []) {
  const remain = lines.map((l, i) => Math.max(0, l.lineAmount - (l.allocatedDiscount ?? 0) - (refundedByLine[i] ?? 0)));
  return allocate(amount, remain);
}
