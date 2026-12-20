import { z } from 'zod';
import { TIER_CODES } from '../services/tier.service.js';

// Hạng thành viên (chủ quán cấu hình cho quán mình, quyền point.config)

const tier = z.object({
  code: z.enum(TIER_CODES, { error: `code chỉ nhận: ${TIER_CODES.join(', ')}` }),
  minPoints: z
    .number({ error: 'Ngưỡng điểm phải là số' })
    .int('Ngưỡng điểm phải là số nguyên')
    .min(0, 'Ngưỡng điểm không được âm')
    .max(100_000_000, 'Ngưỡng điểm quá lớn'),
  // Quyền lợi của hạng (văn bản tự do, cập nhật sau)
  benefits: z.string().trim().max(1000, 'Quyền lợi tối đa 1000 ký tự').optional(),
});

export const updateTierConfigSchema = z
  .object({
    tiers: z.array(tier, { error: 'tiers phải là danh sách 4 hạng' }),
    // Số ngày không có hoá đơn tích điểm thì tụt 1 hạng; 0 = không tụt hạng
    inactivityDays: z
      .number({ error: 'Số ngày không hoạt động phải là số' })
      .int('Số ngày không hoạt động phải là số nguyên')
      .min(0, 'Số ngày không hoạt động không được âm')
      .max(3650, 'Tối đa 3650 ngày'),
  })
  .superRefine((v, ctx) => {
    const codes = v.tiers.map((t) => t.code);
    if (codes.length !== TIER_CODES.length || TIER_CODES.some((c) => !codes.includes(c))) {
      ctx.addIssue({ code: 'custom', path: ['tiers'], message: 'Cần đủ 4 hạng: Member, Bạc, Vàng, Bạch kim (mỗi hạng 1 lần)' });
      return;
    }
    const by = Object.fromEntries(v.tiers.map((t) => [t.code, t.minPoints]));
    if (by.MEMBER !== 0) ctx.addIssue({ code: 'custom', path: ['tiers', codes.indexOf('MEMBER'), 'minPoints'], message: 'Hạng Member luôn bắt đầu từ 0 điểm' });
    for (let i = 1; i < TIER_CODES.length; i += 1) {
      if (by[TIER_CODES[i]] <= by[TIER_CODES[i - 1]]) {
        ctx.addIssue({
          code: 'custom',
          path: ['tiers', codes.indexOf(TIER_CODES[i]), 'minPoints'],
          message: 'Ngưỡng điểm phải tăng dần: Member < Bạc < Vàng < Bạch kim',
        });
      }
    }
  });
