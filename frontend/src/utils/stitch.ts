// Tiện ích dùng chung cho các màn auth dựng theo Stitch (tách khỏi file component để Fast Refresh hoạt động)

export const OTP_LENGTH = 6
export const emptyOtp = () => Array<string>(OTP_LENGTH).fill('')

// 59 → "00:59", 868 → "14:28"
export const mmss = (seconds: number) =>
  `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
