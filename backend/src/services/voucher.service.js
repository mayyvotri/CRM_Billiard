import crypto from 'node:crypto';
import { CustomerVoucher, CUSTOMER_VOUCHER_STATUS } from '../models/CustomerVoucher.js';
import { Campaign } from '../models/Campaign.js';
import { Customer } from '../models/Customer.js';
import { AuditLog } from '../models/AuditLog.js';
import { AppError } from '../utils/AppError.js';
import { maskPhone } from '../utils/phone.js';
import { customerSearchFilter } from './customer.service.js';
import { notificationTemplates, notifySafe } from './notification.service.js';
import { emitToUser } from '../sockets/emitter.js';
import { getActiveCustomerOf } from './me.service.js';

const DAY_MS = 24 * 60 * 60 * 1000;
// Voucher còn ≤ số ngày này thì làm nổi bật "sắp hết hạn" (UC-47)
export const EXPIRING_SOON_DAYS = 3;

const idOrNull = (v) => (v ? v.toString() : null);
const isoOrNull = (d) => (d ? d.toISOString() : null);

// Trạng thái hiệu lực: AVAILABLE đã quá expiresAt thì coi là EXPIRED
// (job hết hạn chưa có nên tính khi đọc, KHÔNG ghi lại DB ở đây).
const effectiveStatus = (cv, now) =>
  cv.status === 'AVAILABLE' && cv.expiresAt <= now ? 'EXPIRED' : cv.status;

// Bộ lọc Mongo cho từng trạng thái hiệu lực
function statusFilter(status, now) {
  if (status === 'AVAILABLE') return { status: 'AVAILABLE', expiresAt: { $gt: now } };
  if (status === 'EXPIRED') {
    return { $or: [{ status: 'EXPIRED' }, { status: 'AVAILABLE', expiresAt: { $lte: now } }] };
  }
  return { status };
}

function toVoucherTemplateDTO(v) {
  if (!v) return null; // mẫu đã bị xoá khỏi DB (không xảy ra ở luồng chuẩn)
  return {
    id: v._id.toString(),
    name: v.name,
    description: v.description,
    discountType: v.discountType,
    discountValue: v.discountValue,
    maxDiscountAmount: v.maxDiscountAmount,
    minInvoiceAmount: v.minInvoiceAmount,
    applicableCategories: v.applicableCategories,
    applicableAreas: v.applicableAreas,
    tableTypes: v.tableTypes ?? [],
    stackingPolicy: v.stackingPolicy,
  };
}

export function toMyVoucherDTO(cv, now) {
  const status = effectiveStatus(cv, now);
  const usable = status === 'AVAILABLE' || status === 'RESERVED';
  const daysLeft = usable ? Math.max(0, Math.ceil((cv.expiresAt - now) / DAY_MS)) : null;
  return {
    id: cv._id.toString(),
    voucherCode: cv.voucherCode,
    status,
    claimMode: cv.claimMode,
    pointsUsed: cv.pointsUsed,
    campaignId: idOrNull(cv.campaignId),
    issuedAt: cv.issuedAt.toISOString(),
    expiresAt: cv.expiresAt.toISOString(),
    usedAt: isoOrNull(cv.usedAt),
    daysLeft,
    expiringSoon: status === 'AVAILABLE' && daysLeft <= EXPIRING_SOON_DAYS,
    voucher: toVoucherTemplateDTO(cv.voucherId),
  };
}

/**
 * UC-47: kho voucher của chính khách (customerId lấy từ JWT, chặn IDOR).
 * meta.counts đếm theo trạng thái hiệu lực, không phụ thuộc bộ lọc status (dùng cho các tab).
 * Sắp xếp: AVAILABLE/RESERVED theo hạn dùng gần nhất; còn lại theo ngày nhận mới nhất.
 * @param {object} actor req.user
 * @param {{ page: number, limit: number, status?: string }} query
 */
export async function listMyVouchers(actor, { page, limit, status }) {
  const customer = await getActiveCustomerOf(actor);
  const now = new Date();

  const base = { customerId: customer._id };
  const filter = status ? { ...base, ...statusFilter(status, now) } : base;
  const sort =
    status === 'AVAILABLE' || status === 'RESERVED'
      ? { expiresAt: 1, _id: 1 }
      : { issuedAt: -1, _id: -1 };

  const [items, total, grouped] = await Promise.all([
    CustomerVoucher.find(filter)
      .sort(sort)
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('voucherId'),
    CustomerVoucher.countDocuments(filter),
    CustomerVoucher.aggregate([
      { $match: base },
      {
        $group: {
          _id: {
            $cond: [
              { $and: [{ $eq: ['$status', 'AVAILABLE'] }, { $lte: ['$expiresAt', now] }] },
              'EXPIRED',
              '$status',
            ],
          },
          n: { $sum: 1 },
        },
      },
    ]),
  ]);

  const counts = Object.fromEntries(CUSTOMER_VOUCHER_STATUS.map((s) => [s, 0]));
  for (const g of grouped) counts[g._id] = g.n;

  return {
    items: items.map((cv) => toMyVoucherDTO(cv, now)),
    meta: { page, limit, total, counts },
  };
}

/** Chuẩn hoá mã khách nhập / quét: bỏ khoảng trắng, dấu # đầu, viết hoa (giống lúc áp voucher vào hóa đơn). */
export const normalizeVoucherCode = (code) => code.trim().replace(/^#/, '').toUpperCase();

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Gắn khách + chương trình phát cho danh sách voucher đã phát (1 truy vấn mỗi loại). SĐT che theo quyền. */
async function toLookupDTOs(cvs, viewer, now) {
  const [customers, campaigns] = await Promise.all([
    Customer.find({ _id: { $in: cvs.map((cv) => cv.customerId) } }).lean(),
    Campaign.find({ _id: { $in: cvs.map((cv) => cv.campaignId).filter(Boolean) } }, { name: 1 }).lean(),
  ]);
  const cById = new Map(customers.map((c) => [c._id.toString(), c]));
  const kById = new Map(campaigns.map((k) => [k._id.toString(), k]));
  const fullPhone = viewer?.permissions?.has('customer.viewFullPhone');
  return cvs.map((cv) => {
    const customer = cById.get(cv.customerId.toString());
    const campaign = cv.campaignId ? kById.get(cv.campaignId.toString()) : null;
    const hidePhone = !customer?.phone || customer.status === 'ANONYMIZED';
    return {
      ...toMyVoucherDTO(cv, now),
      lockedAt: isoOrNull(cv.lockedAt),
      campaign: campaign ? { id: campaign._id.toString(), name: campaign.name } : null,
      customer: customer
        ? {
            id: customer._id.toString(),
            customerCode: customer.customerCode,
            fullName: customer.fullName,
            phone: hidePhone ? null : fullPhone ? customer.phone : maskPhone(customer.phone),
            customerTier: customer.customerTier,
            status: customer.status,
          }
        : null,
    };
  });
}

/**
 * Tra 1 voucher đã phát theo mã (kiểm mã tại quầy), quyền customer.read.
 * Chỉ đọc. Tự giới hạn theo quán đang làm việc (tenant plugin). SĐT khách che theo quyền customer.viewFullPhone.
 * Lỗi: NOT_FOUND khi không có mã.
 * @param {string} code
 * @param {object} viewer req.user
 */
export async function findCustomerVoucherByCode(code, viewer, now = new Date()) {
  const cv = await CustomerVoucher.findOne({ voucherCode: normalizeVoucherCode(code) }).populate('voucherId');
  if (!cv) throw new AppError('NOT_FOUND', 'Không tìm thấy voucher với mã này');
  return (await toLookupDTOs([cv], viewer, now))[0];
}

const CODE_LIKE = /^#?[A-Za-z0-9_-]{3,40}$/;
// Voucher còn dùng được (đang hiệu lực / đang giữ) được ưu tiên khi tìm theo khách
const USABLE = ['AVAILABLE', 'RESERVED'];

/**
 * Gợi ý voucher đã phát (ô tìm nhanh), quyền customer.read. Từ khoá khớp:
 *  - mã voucher: đoạn bất kỳ (chỉ khi từ khoá trông như mã: ≥ 3 ký tự chữ/số/-/_);
 *  - khách sở hữu: tên (bỏ dấu), mã KH, SĐT đầy đủ / một phần (cùng điều kiện với tìm hội viên).
 * Thứ tự: mã trùng khớp hoàn toàn → mã bắt đầu bằng từ khoá → mã chứa từ khoá → voucher của khách khớp
 * (voucher còn dùng được trước, hạn gần nhất trước; rồi tới voucher khác, mới phát trước).
 * Khách đã gộp (MERGED) không tính. Không có kết quả → [].
 * @param {{ q: string, limit: number }} query
 * @param {object} viewer req.user
 */
export async function searchCustomerVouchers({ q, limit }, viewer, now = new Date()) {
  const find = (filter, sort) => CustomerVoucher.find(filter).sort(sort).limit(limit).populate('voucherId');
  const newest = { issuedAt: -1, _id: -1 };

  const byCode = async () => {
    if (!CODE_LIKE.test(q)) return [];
    const code = normalizeVoucherCode(q);
    const [exact, prefix, inside] = await Promise.all([
      CustomerVoucher.findOne({ voucherCode: code }).populate('voucherId'),
      find({ voucherCode: { $regex: '^' + escapeRegex(code) } }, newest),
      find({ voucherCode: { $regex: escapeRegex(code) } }, newest),
    ]);
    return [exact, ...prefix, ...inside];
  };

  const byCustomer = async () => {
    const customers = await Customer.find({ ...customerSearchFilter(q), status: { $ne: 'MERGED' } }, { _id: 1 }).limit(50).lean();
    if (!customers.length) return [];
    const customerId = { $in: customers.map((c) => c._id) };
    const [usable, others] = await Promise.all([
      find({ customerId, status: { $in: USABLE }, expiresAt: { $gt: now } }, { expiresAt: 1, _id: 1 }),
      find({ customerId }, newest),
    ]);
    return [...usable, ...others];
  };

  const [codeHits, customerHits] = await Promise.all([byCode(), byCustomer()]);
  const seen = new Set();
  const cvs = [...codeHits, ...customerHits].filter((cv) => cv && !seen.has(cv.id) && seen.add(cv.id)).slice(0, limit);
  return toLookupDTOs(cvs, viewer, now);
}

// ---------------- OTP voucher (21/12/2026): khách lấy mã 6 số, thu ngân nhập để tra voucher ----------------
export const VOUCHER_OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_TRIES = 8;

/** HMAC-SHA256 (khoá bí mật của server) → không đoán ngược 6 số từ DB. */
export const hashVoucherOtp = (otp) =>
  crypto.createHmac('sha256', process.env.JWT_ACCESS_SECRET ?? 'voucher-otp').update(`voucher-otp:${otp}`).digest('hex');

/**
 * Khách lấy mã OTP 6 số cho 1 voucher CÒN DÙNG ĐƯỢC của chính mình (sống 10 phút, lấy lại → mã cũ mất hiệu lực).
 * OTP không trùng với OTP đang hiệu lực khác trong quán (unique index storeId + otpHash).
 * Lỗi: FORBIDDEN (không phải khách), NOT_FOUND (không phải voucher của mình), INVALID_STATE (đã dùng / hết hạn / khoá).
 * @param {object} actor req.user
 * @param {string} id customerVoucher id
 */
export async function issueVoucherOtp(actor, id, now = new Date()) {
  const customer = await getActiveCustomerOf(actor);
  const cv = await CustomerVoucher.findOne({ _id: id, customerId: customer._id });
  if (!cv) throw new AppError('NOT_FOUND', 'Không tìm thấy voucher');
  const status = effectiveStatus(cv, now);
  if (status !== 'AVAILABLE') {
    throw new AppError('INVALID_STATE', 'Voucher không còn dùng được', [{ field: 'status', reason: 'VOUCHER_NOT_USABLE', status }]);
  }
  const expiresAt = new Date(Math.min(now.getTime() + VOUCHER_OTP_TTL_MS, cv.expiresAt.getTime()));
  for (let i = 0; i < OTP_MAX_TRIES; i += 1) {
    const otp = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    const otpHash = hashVoucherOtp(otp);
    // Giải phóng OTP trùng đã hết hạn của voucher khác (để unique index không chặn oan)
    await CustomerVoucher.updateMany({ otpHash, otpExpiresAt: { $lte: now } }, { $set: { otpHash: null, otpExpiresAt: null } });
    try {
      // Chỉ cấp khi voucher vẫn AVAILABLE (chống race với lúc thu ngân đang giữ mã cho hoá đơn)
      const r = await CustomerVoucher.updateOne({ _id: cv._id, status: 'AVAILABLE' }, { $set: { otpHash, otpExpiresAt: expiresAt } });
      if (!r.matchedCount) throw new AppError('INVALID_STATE', 'Voucher không còn dùng được', [{ field: 'status', reason: 'VOUCHER_NOT_USABLE' }]);
      return { otp, expiresAt: expiresAt.toISOString(), ttlSeconds: Math.round((expiresAt - now) / 1000) };
    } catch (err) {
      if (err?.code !== 11000) throw err; // trùng OTP đang hiệu lực của voucher khác → thử số khác
    }
  }
  throw new AppError('INTERNAL_ERROR', 'Không tạo được mã OTP, vui lòng thử lại');
}

/**
 * 1 voucher của chính khách (customerId lấy từ JWT, chặn IDOR). Màn "Dùng voucher" gọi lặp mỗi vài giây khi đang mở QR / OTP
 * để biết ngay lúc thu ngân xác nhận (status REDEEMED + usedDiscountAmount) → hiện popup thành công.
 * Lỗi: NOT_FOUND khi không có hoặc của khách khác.
 */
export async function getMyVoucher(actor, id, now = new Date()) {
  const customer = await getActiveCustomerOf(actor);
  const cv = await CustomerVoucher.findOne({ _id: id, customerId: customer._id }).populate('voucherId');
  if (!cv) throw new AppError('NOT_FOUND', 'Không tìm thấy voucher');
  return { ...toMyVoucherDTO(cv, now), usedDiscountAmount: cv.usedDiscountAmount ?? null };
}

/**
 * Thu ngân tra voucher theo OTP 6 số khách đọc (quyền customer.read), trong quán đang làm việc.
 * OTP sai / hết hạn → NOT_FOUND. Trả cùng dạng với tra theo mã (kèm voucherCode để gắn vào hoá đơn).
 */
export async function findCustomerVoucherByOtp(otp, viewer, now = new Date()) {
  const cv = await CustomerVoucher.findOne({ otpHash: hashVoucherOtp(otp), otpExpiresAt: { $gt: now } }).populate('voucherId');
  if (!cv) throw new AppError('NOT_FOUND', 'Mã OTP không đúng hoặc đã hết hạn');
  return (await toLookupDTOs([cv], viewer, now))[0];
}

// ===================== Xác nhận dùng voucher tại quầy (quét QR / OTP) =====================

/** Số tiền giảm của 1 voucher cho hoá đơn orderAmount (VND, làm tròn xuống, không vượt quá hoá đơn). */
export function counterDiscountOf(v, orderAmount) {
  const raw = v.discountType === 'PERCENT' ? Math.floor((orderAmount * v.discountValue) / 100) : v.discountValue;
  const capped = v.discountType === 'PERCENT' && v.maxDiscountAmount ? Math.min(raw, v.maxDiscountAmount) : raw;
  return Math.min(capped, orderAmount);
}

/**
 * Thu ngân xác nhận khách đã dùng voucher tại quầy (sau khi quét QR / nhập OTP), quyền voucher.verify.
 * AVAILABLE → REDEEMED bằng update có điều kiện (2 máy cùng bấm: chỉ 1 máy thành công), xoá OTP, ghi verifiedBy/usedAt
 * (tính vào KPI "Voucher & Quà đã giao" của nhân viên). Mẫu có "HĐ tối thiểu" → bắt buộc orderAmount và phải đủ mức.
 * Lỗi: NOT_FOUND; VOUCHER_ALREADY_USED (đã dùng); VOUCHER_EXPIRED (hết hạn); INVALID_STATE (đang giữ cho HĐ / khoá / huỷ,
 * hoặc vừa bị máy khác xác nhận); VALIDATION_ERROR (thiếu số tiền HĐ); VOUCHER_NOT_APPLICABLE (HĐ chưa đủ mức tối thiểu).
 * @param {string} id customerVoucher id
 * @param {{ orderAmount?: number }} input
 */
export async function redeemAtCounter(id, { orderAmount }, { actor, requestId }, now = new Date()) {
  const cv = await CustomerVoucher.findById(id).populate('voucherId');
  if (!cv) throw new AppError('NOT_FOUND', 'Không tìm thấy voucher');
  const status = effectiveStatus(cv, now);
  if (status === 'REDEEMED') throw new AppError('VOUCHER_ALREADY_USED', 'Voucher đã được sử dụng', [{ field: 'id', reason: 'ALREADY_REDEEMED' }]);
  if (status === 'EXPIRED') throw new AppError('VOUCHER_EXPIRED', 'Voucher đã hết hạn', [{ field: 'id', reason: 'EXPIRED' }]);
  if (status !== 'AVAILABLE') {
    const message = status === 'RESERVED' ? 'Voucher đang được giữ cho một hóa đơn khác' : status === 'LOCKED' ? 'Voucher đang bị khóa' : 'Voucher đã bị hủy';
    throw new AppError('INVALID_STATE', message, [{ field: 'id', reason: `VOUCHER_${status}`, status }]);
  }
  const tpl = cv.voucherId;
  const min = tpl?.minInvoiceAmount ?? 0;
  if (min > 0 && orderAmount === undefined) {
    const message = 'Voucher yêu cầu hóa đơn tối thiểu, nhập số tiền hóa đơn để kiểm tra';
    throw new AppError('VALIDATION_ERROR', message, [{ field: 'body.orderAmount', message }]);
  }
  if (orderAmount !== undefined && orderAmount < min) {
    throw new AppError('VOUCHER_NOT_APPLICABLE', `Hóa đơn chưa đủ ${min.toLocaleString('vi-VN')}đ để dùng voucher này`, [
      { field: 'body.orderAmount', reason: 'MIN_INVOICE_NOT_MET', minInvoiceAmount: min },
    ]);
  }
  const discountAmount = orderAmount !== undefined && tpl ? counterDiscountOf(tpl, orderAmount) : null;

  const updated = await CustomerVoucher.findOneAndUpdate(
    { _id: cv._id, status: 'AVAILABLE', expiresAt: { $gt: now } },
    {
      $set: {
        status: 'REDEEMED',
        usedAt: now,
        verifiedBy: actor.id,
        usedOrderAmount: orderAmount ?? null,
        usedDiscountAmount: discountAmount,
        otpHash: null,
        otpExpiresAt: null,
      },
    },
    { returnDocument: 'after' },
  ).populate('voucherId');
  if (!updated) throw new AppError('INVALID_STATE', 'Voucher vừa được xác nhận ở máy khác', [{ field: 'id', reason: 'CONCURRENT_UPDATE' }]);

  // Audit: không lưu thông tin cá nhân của khách
  await AuditLog.create({
    actorId: actor.id,
    action: 'VOUCHER_REDEEM_AT_COUNTER',
    entityType: 'CustomerVoucher',
    entityId: cv._id,
    before: { status: 'AVAILABLE' },
    after: { status: 'REDEEMED', voucherCode: cv.voucherCode, orderAmount: orderAmount ?? null, discountAmount },
    requestId,
  });
  // Báo cho khách: realtime (màn "Dùng voucher" hiện popup ngay, voucher biến khỏi danh sách) + chuông thông báo.
  // Mất kết nối realtime thì màn của khách vẫn tự thấy qua GET /vouchers/my/:id (hỏi lặp dự phòng).
  const owner = await Customer.findById(cv.customerId, { userId: 1 }).lean();
  emitToUser(owner?.userId, 'voucher:redeemed', { ...toMyVoucherDTO(updated, now), usedDiscountAmount: discountAmount });
  await notifySafe(
    owner?.userId,
    { ...notificationTemplates.voucherUsed({ voucherName: tpl?.name ?? 'Voucher', voucherCode: cv.voucherCode, discountAmount }), referenceId: cv._id },
  );
  const [voucher] = await toLookupDTOs([updated], actor, now);
  return { voucher, orderAmount: orderAmount ?? null, discountAmount };
}
