import type { HeroContent } from '../../components/StitchAuth'

// Nội dung panel hero bên trái theo từng màn Stitch.
// Đã bỏ số liệu giả trong thiết kế (10%/25%, "24 bàn hoạt động", thẻ VIP mẫu, "SHA-256", "2FA"...).

export const LOGIN_HERO: HeroContent = {
  badge: 'Portal thành viên đẳng cấp',
  title: (
    <>
      Cổng Hội Viên &amp; Quản Lý <br className="hidden sm:inline" />
      Điểm Hẹn CRM
    </>
  ),
  subtitle: 'Hệ sinh thái tiện ích câu lạc bộ 3 băng và lỗ tiêu chuẩn thi đấu. Theo dõi điểm thưởng, voucher và giờ vàng của bạn.',
  items: [
    { icon: 'auto_mode', title: 'Tự động tích điểm mỗi giờ chơi', description: 'Quy đổi đồ uống & giờ chơi miễn phí' },
    { icon: 'redeem', title: 'Kho voucher giờ vàng & quà sinh nhật', description: 'Ưu đãi riêng cho hội viên Điểm Hẹn' },
    { icon: 'receipt_long', title: 'Tra cứu lịch sử Pocket & Carom minh bạch', description: 'Hóa đơn và lịch sử điểm chi tiết' },
  ],
}

export const REGISTER_HERO: HeroContent = {
  badge: 'Đặc quyền hội viên',
  title: (
    <>
      Tích điểm mỗi lần ghé, <br />
      <span className="text-secondary-fixed">săn voucher mỗi tuần</span>
    </>
  ),
  subtitle:
    'Tham gia hội viên câu lạc bộ bida Điểm Hẹn để nhận giờ chơi miễn phí, giảm giá bàn Pocket/Carom và đổi thức uống đặc quyền.',
  items: [
    { icon: 'percent', title: 'Tích điểm tự động', description: 'Mọi hóa đơn giờ chơi & đồ uống đều quy đổi điểm ngay.' },
    { icon: 'confirmation_number', title: 'Kho voucher giờ vàng độc quyền', description: 'Vé chơi miễn phí dịp sinh nhật và giảm giá giờ vàng.' },
    { icon: 'workspace_premium', title: 'Đổi quà bằng điểm', description: 'Dùng điểm tích lũy đổi thức uống và giờ chơi.' },
  ],
}

export const VERIFY_HERO: HeroContent = {
  badge: 'Hệ thống hội viên',
  title: 'Xác thực danh tính an toàn',
  subtitle: 'Bảo vệ số dư điểm thưởng, voucher ưu đãi và lịch sử chơi Carom / Pocket của bạn trong toàn hệ thống.',
  items: [
    { icon: 'shield_person', title: 'Mã xác thực dùng một lần', description: 'Mã 6 số gửi về Gmail, hết hạn sau 10 phút.' },
    { icon: 'badge', title: 'Kích hoạt thẻ hội viên', description: 'Nhận mã khách và bắt đầu tích điểm ngay.' },
  ],
}

