import { CustomerVoucher, CUSTOMER_VOUCHER_STATUS } from '../models/CustomerVoucher.js';
import { Campaign } from '../models/Campaign.js';
import { Customer } from '../models/Customer.js';
import { AppError } from '../utils/AppError.js';
import { maskPhone } from '../utils/phone.js';
import { customerSearchFilter } from './customer.service.js';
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
