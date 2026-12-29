import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { Campaign } from '../models/Campaign.js';
import { CampaignClaim } from '../models/CampaignClaim.js';
import { CampaignVoucher } from '../models/CampaignVoucher.js';
import { Customer } from '../models/Customer.js';
import { CustomerVoucher } from '../models/CustomerVoucher.js';
import { PointTransaction } from '../models/PointTransaction.js';
import { Voucher } from '../models/Voucher.js';
import { AppError } from '../utils/AppError.js';
import { getActiveCustomerOf } from './me.service.js';
import { notificationTemplates, notifySafe } from './notification.service.js';

const DAY_MS = 24 * 60 * 60 * 1000;
// Giờ Việt Nam cố định UTC+7 (dùng cho giới hạn theo tháng)
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

/**
 * Trạng thái hiển thị (UC-42 bước 4), tính theo giờ server:
 * trước claimStartAt = UPCOMING, từ claimEndAt = ENDED, hết suất = SOLD_OUT, còn lại = ACTIVE.
 */
export function displayStatusOf(c, remainingQuantity, now) {
  if (now < c.claimStartAt) return 'UPCOMING';
  if (now >= c.claimEndAt) return 'ENDED';
  if (remainingQuantity <= 0) return 'SOLD_OUT';
  return 'ACTIVE';
}

// Điều kiện Mongo cho từng tab (đều yêu cầu PUBLISHED và đã tới announceAt)
function tabFilter(tab, now) {
  const base = { status: 'PUBLISHED', announceAt: { $lte: now } };
  if (tab === 'active') return { ...base, claimStartAt: { $lte: now }, claimEndAt: { $gt: now } };
  if (tab === 'upcoming') return { ...base, claimStartAt: { $gt: now } };
  if (tab === 'ended') return { ...base, claimEndAt: { $lte: now } };
  return { ...base, claimEndAt: { $gt: now } }; // mặc định: chưa kết thúc
}

/**
 * UC-43: danh sách chương trình cho khách.
 * - Không có tab: PUBLISHED đã tới announceAt và chưa kết thúc (như trước), sắp theo hạn nhận gần nhất.
 * - tab=active | upcoming | ended; ended sắp theo kết thúc gần nhất trước.
 * - claimMode lọc FREE / POINTS. meta.counts đếm theo từng tab (có áp claimMode).
 * Kèm tồn kho tham khảo, số lượt khách đã nhận và canClaim. Kết quả nhận thật do API claim quyết định (UC-46).
 * meta.serverTime để frontend đếm ngược theo giờ server; meta.pointBalance = số dư điểm hiện tại của khách.
 * @param {object} actor req.user
 * @param {{ page: number, limit: number, tab?: string, claimMode?: string }} query
 */
export async function listCampaignsForCustomer(actor, { page, limit, tab, claimMode }) {
  const customer = await getActiveCustomerOf(actor);
  const now = new Date();

  // Đối tượng: chiến dịch CUSTOMER_LIST chỉ hiện với khách trong danh sách (M31 kích cầu)
  const audience = { $or: [{ audience: { $ne: 'CUSTOMER_LIST' } }, { targetCustomerIds: customer._id }] };
  const withMode = (f) => ({ ...(claimMode ? { ...f, claimMode } : f), ...audience });
  const filter = withMode(tabFilter(tab, now));
  const sort = tab === 'ended' ? { claimEndAt: -1, _id: -1 } : { claimEndAt: 1, _id: 1 };

  const [campaigns, total, active, upcoming, ended] = await Promise.all([
    Campaign.find(filter)
      .sort(sort)
      .skip((page - 1) * limit)
      .limit(limit),
    Campaign.countDocuments(filter),
    Campaign.countDocuments(withMode(tabFilter('active', now))),
    Campaign.countDocuments(withMode(tabFilter('upcoming', now))),
    Campaign.countDocuments(withMode(tabFilter('ended', now))),
  ]);

  const ids = campaigns.map((c) => c._id);
  const [stock, claims, links] = await Promise.all([
    CampaignVoucher.aggregate([
      { $match: { campaignId: { $in: ids } } },
      {
        $group: {
          _id: '$campaignId',
          total: { $sum: '$totalQuantity' },
          remaining: { $sum: '$remainingQuantity' },
        },
      },
    ]),
    CustomerVoucher.aggregate([
      { $match: { customerId: customer._id, campaignId: { $in: ids } } },
      { $group: { _id: '$campaignId', n: { $sum: 1 } } },
    ]),
    CampaignVoucher.find({ campaignId: { $in: ids } }, { campaignId: 1, voucherId: 1 }).populate('voucherId', 'applicableAreas tableTypes').lean(),
  ]);
  // Ghi chú "chỉ áp dụng cho bàn nào": khách biết trước khi nhận / đổi điểm
  const tablesOf = new Map(links.filter((l) => l.voucherId).map((l) => [l.campaignId.toString(), l.voucherId]));
  const stockOf = new Map(stock.map((s) => [s._id.toString(), s]));
  const claimedOf = new Map(claims.map((s) => [s._id.toString(), s.n]));

  const items = campaigns.map((c) => {
    const id = c._id.toString();
    const totalQuantity = stockOf.get(id)?.total ?? 0;
    const remainingQuantity = stockOf.get(id)?.remaining ?? 0;
    const myClaimedCount = claimedOf.get(id) ?? 0;
    const displayStatus = displayStatusOf(c, remainingQuantity, now);
    const enoughPoints = c.claimMode === 'FREE' || customer.pointBalance >= c.pointsRequired;
    return {
      id,
      name: c.name,
      description: c.description,
      bannerUrl: c.bannerUrl,
      campaignType: c.campaignType,
      claimMode: c.claimMode,
      pointsRequired: c.pointsRequired,
      announceAt: c.announceAt.toISOString(),
      claimStartAt: c.claimStartAt.toISOString(),
      claimEndAt: c.claimEndAt.toISOString(),
      maxClaimsPerCustomer: c.maxClaimsPerCustomer,
      displayStatus,
      totalQuantity,
      remainingQuantity,
      myClaimedCount,
      voucher: tablesOf.has(id) ? { applicableAreas: tablesOf.get(id).applicableAreas ?? [], tableTypes: tablesOf.get(id).tableTypes ?? [] } : null,
      canClaim: displayStatus === 'ACTIVE' && myClaimedCount < c.maxClaimsPerCustomer && enoughPoints,
    };
  });

  return {
    items,
    meta: {
      page,
      limit,
      total,
      counts: { active, upcoming, ended },
      pointBalance: customer.pointBalance,
      serverTime: now.toISOString(),
    },
  };
}

// ---- UC-44 / UC-45 / UC-46: nhận voucher ----

// Mã voucher ngẫu nhiên, bỏ ký tự dễ nhầm (0/O, 1/I/L). Unique index voucherCode là chốt chặn cuối.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
// prefix (tiền tố của mẫu, M25): PKT50 → "PKT50-" + 6 ký tự; không có → "VC" + 10 ký tự
export function newVoucherCode(prefix = null) {
  const n = prefix ? 6 : 10;
  const tail = Array.from(crypto.randomBytes(n), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  return prefix ? `${prefix}-${tail}` : `VC${tail}`;
}

// Mã giao dịch điểm tăng dần PT00000001... (bộ đếm nguyên tử trong counters, chạy trong transaction).
// Dùng chung cho mọi nghiệp vụ ghi sổ điểm (claim voucher, đổi quà...).
export async function nextPointTransactionCode(session) {
  const counter = await mongoose.connection.db
    .collection('counters')
    .findOneAndUpdate(
      { _id: 'pointTransactionCode' },
      { $inc: { seq: 1 } },
      { upsert: true, returnDocument: 'after', session },
    );
  return 'PT' + String(counter.seq).padStart(8, '0');
}

// Đầu tháng hiện tại theo giờ VN (mốc UTC) — cho monthlyCapPerCustomer
/**
 * Khung giờ vàng (Flash Drop, M27): đang trong giờ mở–đóng (giờ VN) của ngày được chọn?
 * weekdays: 1 = Thứ 2 … 7 = Chủ nhật. Không bật → luôn true.
 */
export function inFlashWindow(campaign, now) {
  const f = campaign.flashDrop;
  if (!f?.enabled) return true;
  const vn = new Date(now.getTime() + VN_OFFSET_MS);
  const weekday = vn.getUTCDay() === 0 ? 7 : vn.getUTCDay();
  const hm = `${String(vn.getUTCHours()).padStart(2, '0')}:${String(vn.getUTCMinutes()).padStart(2, '0')}`;
  return (f.weekdays ?? []).includes(weekday) && hm >= f.openTime && hm < f.closeTime;
}

function vnMonthStart(now) {
  const vn = new Date(now.getTime() + VN_OFFSET_MS);
  return new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), 1) - VN_OFFSET_MS);
}

function toClaimedVoucherDTO(cv, voucher) {
  return {
    id: cv._id.toString(),
    voucherCode: cv.voucherCode,
    status: cv.status,
    claimMode: cv.claimMode,
    pointsUsed: cv.pointsUsed,
    issuedAt: cv.issuedAt.toISOString(),
    expiresAt: cv.expiresAt.toISOString(),
    voucher: {
      id: voucher._id.toString(),
      name: voucher.name,
      description: voucher.description,
      discountType: voucher.discountType,
      discountValue: voucher.discountValue,
      maxDiscountAmount: voucher.maxDiscountAmount,
      minInvoiceAmount: voucher.minInvoiceAmount,
      applicableAreas: voucher.applicableAreas ?? [],
      tableTypes: voucher.tableTypes ?? [],
    },
  };
}

/**
 * Các bước nhận voucher, chạy TRONG transaction (UC-46).
 * Lượt nhận, tồn kho, điểm, sổ cái và voucher commit cùng nhau hoặc rollback cùng nhau.
 */
async function claimInTransaction(actor, customerId, campaignId, session) {
  const now = new Date();

  // 1. Campaign đã công bố và đang trong khung nhận (giờ server)
  const campaign = await Campaign.findOne({
    _id: campaignId,
    status: 'PUBLISHED',
    announceAt: { $lte: now },
  }).session(session);
  if (!campaign) throw new AppError('NOT_FOUND', 'Không tìm thấy chương trình');
  // Chiến dịch dành cho danh sách khách: khách ngoài danh sách coi như không tồn tại
  if (campaign.audience === 'CUSTOMER_LIST' && !campaign.targetCustomerIds.some((id) => id.equals(customerId))) {
    throw new AppError('NOT_FOUND', 'Không tìm thấy chương trình');
  }
  if (now < campaign.claimStartAt || now >= campaign.claimEndAt) {
    throw new AppError('CAMPAIGN_NOT_OPEN', 'Chương trình chưa mở hoặc đã kết thúc', [
      {
        field: 'campaign',
        message: 'Ngoài khung giờ nhận',
        claimStartAt: campaign.claimStartAt.toISOString(),
        claimEndAt: campaign.claimEndAt.toISOString(),
      },
    ]);
  }

  // 1a. Boss tạm dừng phát hành (M28): voucher đã nhận vẫn dùng bình thường
  if (campaign.paused) {
    throw new AppError('CAMPAIGN_NOT_OPEN', 'Chương trình đang tạm dừng phát hành', [{ field: 'campaign', message: 'Tạm dừng phát hành', reason: 'PAUSED' }]);
  }

  // 1b. Khung giờ vàng (Flash Drop): ngoài giờ / ngày được chọn → chưa mở
  if (!inFlashWindow(campaign, now)) {
    throw new AppError('CAMPAIGN_NOT_OPEN', `Chưa tới khung giờ nhận (${campaign.flashDrop.openTime} – ${campaign.flashDrop.closeTime})`, [
      { field: 'campaign', message: 'Ngoài khung giờ vàng', reason: 'OUTSIDE_FLASH_WINDOW', openTime: campaign.flashDrop.openTime, closeTime: campaign.flashDrop.closeTime, weekdays: campaign.flashDrop.weekdays },
    ]);
  }

  // 2. Giới hạn mỗi khách (tổng và theo tháng)
  const claimedCount = await CampaignClaim.countDocuments({ campaignId: campaign._id, customerId }).session(session);
  if (claimedCount >= campaign.maxClaimsPerCustomer) {
    throw new AppError(
      'CLAIM_LIMIT_REACHED',
      `Bạn đã nhận tối đa ${campaign.maxClaimsPerCustomer} voucher của chương trình này`,
      [{ field: 'campaign', message: 'Đã đạt giới hạn mỗi khách', maxClaimsPerCustomer: campaign.maxClaimsPerCustomer }],
    );
  }
  if (campaign.monthlyCapPerCustomer) {
    const monthCount = await CampaignClaim.countDocuments({
      campaignId: campaign._id,
      customerId,
      claimedAt: { $gte: vnMonthStart(now) },
    }).session(session);
    if (monthCount >= campaign.monthlyCapPerCustomer) {
      throw new AppError('CLAIM_LIMIT_REACHED', 'Bạn đã nhận đủ số voucher của chương trình trong tháng này', [
        { field: 'campaign', message: 'Đã đạt giới hạn tháng', monthlyCapPerCustomer: campaign.monthlyCapPerCustomer },
      ]);
    }
  }

  // 3. Đủ điểm: kiểm tra sớm để báo rõ; trừ thật ở bước 6 bằng update có điều kiện
  const points = campaign.claimMode === 'POINTS' ? campaign.pointsRequired : 0;
  const insufficient = (balance) =>
    new AppError('INSUFFICIENT_POINTS', `Không đủ điểm (cần ${points} điểm, ví hiện có ${balance} điểm)`, [
      { field: 'pointBalance', message: 'Không đủ điểm', pointsRequired: points, pointBalance: balance },
    ]);
  const fresh = await Customer.findById(customerId).session(session);
  if (points > 0 && fresh.pointBalance < points) throw insufficient(fresh.pointBalance);

  // 4. Ghi lượt nhận: unique (campaignId, customerId, claimSeq) chặn 2 request đồng thời của cùng khách
  const [claim] = await CampaignClaim.create(
    [{ campaignId: campaign._id, customerId, claimSeq: claimedCount + 1, claimedAt: now }],
    { session },
  );

  // 5. Giữ 1 suất: chỉ giảm khi còn > 0 (không âm, không cấp vượt)
  const allocation = await CampaignVoucher.findOneAndUpdate(
    { campaignId: campaign._id, remainingQuantity: { $gt: 0 } },
    { $inc: { remainingQuantity: -1, claimedQuantity: 1 } },
    { sort: { _id: 1 }, new: true, session },
  );
  if (!allocation) throw new AppError('SOLD_OUT', 'Chương trình đã hết voucher');

  const voucher = await Voucher.findById(allocation.voucherId).session(session);
  if (!voucher) throw new AppError('INVALID_STATE', 'Mẫu voucher của chương trình không còn tồn tại');

  // 6. Trừ điểm có điều kiện (POINTS)
  let pointBalance = fresh.pointBalance;
  if (points > 0) {
    const updated = await Customer.findOneAndUpdate(
      { _id: customerId, status: 'ACTIVE', pointBalance: { $gte: points } },
      { $inc: { pointBalance: -points, totalPointsSpent: points } },
      { new: true, session },
    );
    if (!updated) throw insufficient(fresh.pointBalance);
    pointBalance = updated.pointBalance;
  }

  // 7. Cấp voucher cho khách, hạn dùng theo mẫu voucher
  const [customerVoucher] = await CustomerVoucher.create(
    [
      {
        voucherCode: newVoucherCode(voucher.codePrefix),
        customerId,
        voucherId: voucher._id,
        campaignId: campaign._id,
        claimMode: campaign.claimMode,
        pointsUsed: points,
        status: 'AVAILABLE',
        issuedAt: now,
        expiresAt: new Date(now.getTime() + voucher.validDurationDays * DAY_MS),
      },
    ],
    { session },
  );
  await CampaignClaim.updateOne({ _id: claim._id }, { customerVoucherId: customerVoucher._id }, { session });

  // 8. Sổ cái điểm CLAIM_VOUCHER (POINTS)
  if (points > 0) {
    await PointTransaction.create(
      [
        {
          transactionCode: await nextPointTransactionCode(session),
          customerId,
          type: 'CLAIM_VOUCHER',
          points: -points,
          balanceBefore: pointBalance + points,
          balanceAfter: pointBalance,
          customerVoucherId: customerVoucher._id,
          description: `Đổi điểm lấy voucher "${campaign.name}" (${customerVoucher.voucherCode})`,
          performedBy: mongoose.isValidObjectId(actor.id) ? actor.id : null,
        },
      ],
      { session },
    );
  }

  const [stock] = await CampaignVoucher.aggregate([
    { $match: { campaignId: campaign._id } },
    { $group: { _id: null, remaining: { $sum: '$remainingQuantity' } } },
  ]).session(session);

  return {
    customerVoucher: toClaimedVoucherDTO(customerVoucher, voucher),
    pointsUsed: points,
    pointBalance,
    campaign: {
      id: campaign._id.toString(),
      remainingQuantity: stock?.remaining ?? 0,
      myClaimedCount: claimedCount + 1,
    },
  };
}

/**
 * UC-44 (FREE) / UC-45 (POINTS) / UC-46: khách nhận voucher từ chương trình.
 * customerId lấy từ JWT. Toàn bộ chạy trong 1 transaction; lỗi ở bước nào cũng rollback.
 * Lỗi: NOT_FOUND, CAMPAIGN_NOT_OPEN, CLAIM_LIMIT_REACHED, SOLD_OUT, INSUFFICIENT_POINTS (+ lỗi hồ sơ khách).
 * @param {object} actor req.user
 * @param {string} campaignId
 */
export async function claimCampaign(actor, campaignId) {
  const customer = await getActiveCustomerOf(actor);
  const session = await mongoose.startSession();
  try {
    let result;
    // withTransaction tự thử lại khi xung đột ghi (nhiều khách cùng giành 1 suất)
    await session.withTransaction(async () => {
      result = await claimInTransaction(actor, customer._id, campaignId, session);
    });
    // UC-52: thông báo tạo SAU khi commit; lỗi tạo thông báo không làm hỏng lượt nhận
    const cv = result.customerVoucher;
    await notifySafe(actor.id, {
      ...notificationTemplates.voucherClaimed({
        voucherName: cv.voucher.name,
        pointsUsed: result.pointsUsed,
        voucherCode: cv.voucherCode,
        expiresAt: cv.expiresAt,
      }),
      referenceId: cv.id,
    });
    return result;
  } catch (err) {
    // Trùng claimSeq: request song song của chính khách này đã nhận trước
    if (err?.code === 11000 && Object.hasOwn(err.keyPattern || {}, 'claimSeq')) {
      throw new AppError('CLAIM_LIMIT_REACHED', 'Bạn đã nhận voucher của chương trình này');
    }
    throw err;
  } finally {
    await session.endSession();
  }
}
