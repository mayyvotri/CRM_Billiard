import { paginationQuery } from './common.validator.js';
import { z } from 'zod';

// UC-43: Khách xem danh sách chương trình. Tham số lạ trên query bị bỏ qua.
// tab: active (trong khung nhận), upcoming (đã công bố, chưa mở), ended (đã kết thúc).
// Không gửi tab → như cũ: mọi chương trình đã công bố và chưa kết thúc.
export const listCampaignsQuerySchema = z.object({
  ...paginationQuery,
  tab: z.enum(['active', 'upcoming', 'ended'], { error: 'tab chỉ nhận active, upcoming hoặc ended' }).optional(),
  claimMode: z.enum(['FREE', 'POINTS'], { error: 'claimMode chỉ nhận FREE hoặc POINTS' }).optional(),
});

// UC-44/45: POST /campaigns/:id/claim
export const campaignIdParamsSchema = z.object({
  id: z.string().regex(/^[0-9a-f]{24}$/i, 'Mã chương trình không hợp lệ'),
});

// ---------------- M26 / M27: quản lý chiến dịch (UC-40..42, UC-51), quyền campaign.manage ----------------
export const ADMIN_CAMPAIGN_TABS = ['all', 'DRAFT', 'ACTIVE', 'UPCOMING', 'SOLD_OUT', 'ENDED', 'PAUSED'];
const objectId = (msg) => z.string().regex(/^[0-9a-f]{24}$/i, msg);
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Giờ có dạng HH:mm');
const isoDate = (label) => z.iso.datetime({ offset: true, error: `${label} không hợp lệ` });

export const listAdminCampaignsQuerySchema = z.object({
  ...paginationQuery,
  tab: z.enum(ADMIN_CAMPAIGN_TABS, { error: `tab chỉ nhận: ${ADMIN_CAMPAIGN_TABS.join(', ')}` }).default('all'),
  q: z.string().trim().max(100, 'Từ khoá tối đa 100 ký tự').optional(),
  claimMode: z.enum(['FREE', 'POINTS'], { error: 'claimMode chỉ nhận FREE hoặc POINTS' }).optional(),
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'month có dạng YYYY-MM')
    .optional(),
});
export const exportCampaignsQuerySchema = listAdminCampaignsQuerySchema.omit({ page: true, limit: true });

// Bản nháp (tự lưu): chỉ bắt buộc tên; các trường khác có thể thiếu
export const campaignDraftSchema = z
  .object({
    name: z.string({ error: 'Nhập tên chiến dịch' }).trim().min(1, 'Nhập tên chiến dịch').max(100, 'Tên chiến dịch tối đa 100 ký tự'),
    code: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9-]{3,30}$/, 'Mã chiến dịch gồm 3–30 chữ in hoa, số hoặc dấu -')
      .nullable()
      .optional(),
    description: z.string().trim().max(500, 'Mô tả tối đa 500 ký tự').optional(),
    claimMode: z.enum(['FREE', 'POINTS'], { error: 'Chọn hình thức phát hành' }).optional(),
    pointsRequired: z.number({ error: 'Số điểm phải là số' }).int('Số điểm phải là số nguyên').min(0, 'Số điểm không được âm').nullable().optional(),
    voucherId: objectId('Mẫu voucher không hợp lệ').nullable().optional(),
    totalQuantity: z.number({ error: 'Tổng số lượng phải là số' }).int('Tổng số lượng phải là số nguyên').min(1, 'Tổng số lượng phải lớn hơn 0').nullable().optional(),
    maxClaimsPerCustomer: z.number({ error: 'Hạn mức phải là số' }).int('Hạn mức phải là số nguyên').min(1, 'Hạn mức mỗi hội viên tối thiểu 1').nullable().optional(),
    claimStartAt: isoDate('Ngày bắt đầu').nullable().optional(),
    claimEndAt: isoDate('Ngày kết thúc').nullable().optional(),
    noEndDate: z.boolean().optional(),
    audience: z.enum(['ALL', 'CUSTOMER_LIST'], { error: 'audience chỉ nhận ALL hoặc CUSTOMER_LIST' }).optional(),
    targetCustomerIds: z.array(objectId('Mã khách không hợp lệ'), { error: 'targetCustomerIds phải là danh sách' }).max(5000, 'Tối đa 5000 khách').optional(),
    flashDrop: z
      .object({
        enabled: z.boolean(),
        openTime: z.string().nullable().optional(),
        closeTime: z.string().nullable().optional(),
        weekdays: z.array(z.number().int().min(1).max(7)).optional(),
      })
      .optional(),
  })
  .strict();

// Đủ điều kiện công bố / sửa chiến dịch sắp mở (service chạy trên dữ liệu đã gộp, field = body.*)
export const campaignPublishSchema = z
  .object({
    name: z.string({ error: 'Nhập tên chiến dịch' }).trim().min(1, 'Nhập tên chiến dịch').max(100, 'Tên chiến dịch tối đa 100 ký tự'),
    claimMode: z.enum(['FREE', 'POINTS'], { error: 'Chọn hình thức phát hành' }),
    pointsRequired: z.number().int().nullable(),
    voucherId: objectId('Chọn mẫu voucher').nullable().refine((v) => v !== null, 'Chọn mẫu voucher'),
    totalQuantity: z
      .number({ error: 'Nhập tổng số lượng voucher' })
      .int()
      .min(1, 'Tổng số lượng phải lớn hơn 0')
      .max(1_000_000, 'Tổng số lượng tối đa 1.000.000'),
    maxClaimsPerCustomer: z.number({ error: 'Nhập hạn mức mỗi hội viên' }).int().min(1, 'Hạn mức mỗi hội viên tối thiểu 1').max(100, 'Hạn mức mỗi hội viên tối đa 100'),
    claimStartAt: z.date({ error: 'Chọn thời gian bắt đầu' }),
    claimEndAt: z.date().nullable(),
    noEndDate: z.boolean(),
    flashDrop: z.object({ enabled: z.boolean(), openTime: z.string().nullable(), closeTime: z.string().nullable(), weekdays: z.array(z.number()) }),
  })
  .superRefine((v, ctx) => {
    const issue = (path, message) => ctx.addIssue({ code: 'custom', path, message });
    // TC-M27-04
    if (v.claimMode === 'POINTS' && !(v.pointsRequired > 0)) issue(['pointsRequired'], 'Đổi bằng điểm: số điểm phải lớn hơn 0');
    if (v.claimMode === 'POINTS' && v.pointsRequired > 1_000_000) issue(['pointsRequired'], 'Số điểm tối đa 1.000.000');
    // TC-M27-07/08
    if (!v.noEndDate) {
      if (!v.claimEndAt) issue(['claimEndAt'], 'Chọn thời gian kết thúc hoặc bật "Chiến dịch không thời hạn"');
      else if (v.claimEndAt <= v.claimStartAt) issue(['claimEndAt'], 'Ngày kết thúc phải sau ngày bắt đầu');
      else if (v.claimEndAt <= new Date()) issue(['claimEndAt'], 'Ngày kết thúc phải ở tương lai');
    }
    // TC-M27-09
    if (v.flashDrop.enabled) {
      const { openTime, closeTime, weekdays } = v.flashDrop;
      if (!hhmm.safeParse(openTime).success) issue(['flashDrop', 'openTime'], 'Giờ mở có dạng HH:mm');
      if (!hhmm.safeParse(closeTime).success) issue(['flashDrop', 'closeTime'], 'Giờ đóng có dạng HH:mm');
      else if (openTime && closeTime <= openTime) issue(['flashDrop', 'closeTime'], 'Giờ đóng phải sau giờ mở');
      if (!weekdays.length) issue(['flashDrop', 'weekdays'], 'Chọn ít nhất 1 ngày trong tuần');
    }
  });

export const adminCampaignIdParamsSchema = z.object({ id: objectId('Mã chiến dịch không hợp lệ') });
export const budgetSchema = z.object({
  quantity: z.number({ error: 'Nhập số lượng voucher tăng thêm' }).int('Số lượng phải là số nguyên').min(1, 'Số lượng tăng thêm phải lớn hơn 0').max(1_000_000, 'Tối đa 1.000.000'),
});
// PUT: lưu từng phần (tự lưu theo bước) – trường gửi lên vẫn phải hợp lệ
export const campaignUpdateSchema = campaignDraftSchema.partial();

// ---------------- M28: chi tiết chiến dịch & quản lý voucher ----------------
export const RECIPIENT_STATUS = ['AVAILABLE', 'REDEEMED', 'LOCKED', 'CANCELLED', 'EXPIRED'];
export const LOCK_REASONS = ['FRAUD', 'CUSTOMER_REQUEST', 'WRONG_ISSUANCE', 'OTHER'];
export const recipientsQuerySchema = z.object({
  ...paginationQuery,
  q: z.string().trim().max(100, 'Từ khoá tối đa 100 ký tự').optional(),
  status: z.enum(RECIPIENT_STATUS, { error: `status chỉ nhận: ${RECIPIENT_STATUS.join(', ')}` }).optional(),
});
export const recipientsExportQuerySchema = recipientsQuerySchema.omit({ page: true, limit: true });
export const campaignVoucherParamsSchema = z.object({
  id: objectId('Mã chiến dịch không hợp lệ'),
  voucherId: objectId('Mã voucher không hợp lệ'),
});
export const pauseSchema = z.object({ paused: z.boolean({ error: 'paused phải là true hoặc false' }) });
export const rulesSchema = z
  .object({
    description: z.string().trim().max(500, 'Mô tả tối đa 500 ký tự').optional(),
    maxClaimsPerCustomer: z.number({ error: 'Hạn mức phải là số' }).int().min(1, 'Hạn mức mỗi hội viên tối thiểu 1').max(100, 'Hạn mức mỗi hội viên tối đa 100').optional(),
    totalQuantity: z.number({ error: 'Tổng số lượng phải là số' }).int().min(1, 'Tổng số lượng phải lớn hơn 0').max(1_000_000, 'Tổng số lượng tối đa 1.000.000').optional(),
  })
  .strict();
// TC-M28-06: bắt buộc chọn lý do
export const lockSchema = z
  .object({
    reasonType: z.enum(LOCK_REASONS, { error: 'Chọn lý do khóa / hủy' }),
    note: z.string().trim().max(500, 'Ghi chú tối đa 500 ký tự').default(''),
    refundPoints: z.boolean().default(false),
  })
  .strict()
  .refine((v) => v.reasonType !== 'OTHER' || v.note.length >= 5, { path: ['note'], message: 'Lý do khác: nhập ghi chú tối thiểu 5 ký tự' });
