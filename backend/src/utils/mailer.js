import nodemailer from 'nodemailer';

// Gửi email qua Gmail SMTP. Cấu hình trong .env:
//   GMAIL=địa chỉ gmail gửi đi
//   APP_PASSWORD_GMAIL=App Password 16 ký tự (Google Account -> Security -> App passwords)
//
// Khi chạy test (NODE_ENV=test) KHÔNG gửi thật: email được lưu vào `outbox` để test đọc mã.
// Khi dev mà chưa cấu hình Gmail: in nội dung ra terminal.
export const outbox = [];

let transporter;
function getTransporter() {
  if (!transporter) {
    transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: process.env.GMAIL, pass: process.env.APP_PASSWORD_GMAIL },
    });
  }
  return transporter;
}

// attachments (tuỳ chọn): [{ filename, content: Buffer, contentType }] – báo cáo gửi tự động (M31)
export async function sendMail({ to, subject, text, html, attachments }) {
  if (process.env.NODE_ENV === 'test') {
    outbox.push({ to, subject, text, attachments });
    return;
  }

  if (!process.env.GMAIL || !process.env.APP_PASSWORD_GMAIL) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Chưa cấu hình GMAIL / APP_PASSWORD_GMAIL');
    }
    console.warn(`[mailer] Chưa cấu hình Gmail, in email ra terminal:\n  To: ${to}\n  ${subject}\n  ${text}`);
    return;
  }

  await getTransporter().sendMail({ from: `"Điểm Hẹn" <${process.env.GMAIL}>`, to, subject, text, html, attachments });
}

export function sendVerificationCodeMail(to, code, minutes) {
  return sendMail({
    to,
    subject: `Mã xác thực Điểm Hẹn: ${code}`,
    text: `Mã xác thực tài khoản Điểm Hẹn của bạn là ${code}. Mã có hiệu lực trong ${minutes} phút. Không chia sẻ mã này cho bất kỳ ai.`,
    html: `<p>Mã xác thực tài khoản <b>Điểm Hẹn</b> của bạn là:</p>
<p style="font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p>
<p>Mã có hiệu lực trong ${minutes} phút. Không chia sẻ mã này cho bất kỳ ai.</p>`,
  });
}

// UC-06: mã đặt lại mật khẩu
export function sendPasswordResetCodeMail(to, code, minutes) {
  return sendMail({
    to,
    subject: `Mã đặt lại mật khẩu Điểm Hẹn: ${code}`,
    text: `Mã đặt lại mật khẩu tài khoản Điểm Hẹn của bạn là ${code}. Mã có hiệu lực trong ${minutes} phút. Nếu bạn không yêu cầu đặt lại mật khẩu, hãy bỏ qua email này. Không chia sẻ mã cho bất kỳ ai.`,
    html: `<p>Mã đặt lại mật khẩu tài khoản <b>Điểm Hẹn</b> của bạn là:</p>
<p style="font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p>
<p>Mã có hiệu lực trong ${minutes} phút. Nếu bạn không yêu cầu đặt lại mật khẩu, hãy bỏ qua email này.</p>
<p>Không chia sẻ mã này cho bất kỳ ai.</p>`,
  });
}

// M23: OTP ký duyệt điều chỉnh điểm vượt ngưỡng
export function sendAdjustmentApprovalOtpMail(to, code, minutes, summary) {
  return sendMail({
    to,
    subject: `Mã OTP duyệt điều chỉnh điểm: ${code}`,
    text: `Mã OTP để ký duyệt ${summary} là ${code}. Mã có hiệu lực trong ${minutes} phút. Không chia sẻ mã này cho bất kỳ ai.`,
    html: `<p>Mã OTP để ký duyệt <b>${summary}</b> là:</p>
<p style="font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p>
<p>Mã có hiệu lực trong ${minutes} phút. Không chia sẻ mã này cho bất kỳ ai.</p>`,
  });
}

// M32 (UC-08): gửi thông tin đăng nhập cho nhân viên mới / mật khẩu tạm được cấp lại
export function sendStaffCredentialsMail(to, { fullName, employeeCode, tempPassword, expiresHours, mustChange, isReset }) {
  const title = isReset ? 'Mật khẩu tạm mới cho tài khoản nhân viên' : 'Tài khoản nhân viên Điểm Hẹn của bạn';
  const changeNote = mustChange
    ? `Mật khẩu tạm có hiệu lực ${expiresHours} giờ. Bạn phải đổi mật khẩu ngay ở lần đăng nhập đầu tiên.`
    : 'Vui lòng đổi mật khẩu sau khi đăng nhập.';
  return sendMail({
    to,
    subject: `${title} (${employeeCode})`,
    text: `Xin chào ${fullName},\nMã nhân viên: ${employeeCode}\nEmail đăng nhập: ${to}\nMật khẩu tạm: ${tempPassword}\n${changeNote}\nKhông chia sẻ mật khẩu này cho bất kỳ ai.`,
    html: `<p>Xin chào <b>${fullName}</b>,</p>
<p>Mã nhân viên: <b>${employeeCode}</b><br/>Email đăng nhập: <b>${to}</b></p>
<p>Mật khẩu tạm:</p>
<p style="font-size:22px;font-weight:bold;letter-spacing:2px">${tempPassword}</p>
<p>${changeNote}</p><p>Không chia sẻ mật khẩu này cho bất kỳ ai.</p>`,
  });
}

// M32: mã xác thực 2 lớp khi Boss đăng nhập
export function sendLoginTwoFactorMail(to, code, minutes) {
  return sendMail({
    to,
    subject: `Mã đăng nhập 2 lớp Điểm Hẹn: ${code}`,
    text: `Mã xác thực đăng nhập tài khoản quản trị Điểm Hẹn là ${code}. Mã có hiệu lực trong ${minutes} phút. Nếu không phải bạn đang đăng nhập, hãy đổi mật khẩu ngay.`,
    html: `<p>Mã xác thực đăng nhập tài khoản quản trị <b>Điểm Hẹn</b> là:</p>
<p style="font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p>
<p>Mã có hiệu lực trong ${minutes} phút. Nếu không phải bạn đang đăng nhập, hãy đổi mật khẩu ngay.</p>`,
  });
}

// UC-07: mã xác nhận đổi số điện thoại ở Hồ sơ cá nhân (chỉ hiện SĐT mới dạng che)
export function sendPhoneChangeCodeMail(to, code, minutes, maskedPhone) {
  return sendMail({
    to,
    subject: `Mã xác nhận đổi số điện thoại Điểm Hẹn: ${code}`,
    text: `Bạn vừa yêu cầu đổi số điện thoại tài khoản Điểm Hẹn sang ${maskedPhone}. Mã xác nhận là ${code}, có hiệu lực trong ${minutes} phút. Nếu không phải bạn yêu cầu, hãy bỏ qua email này và đổi mật khẩu. Không chia sẻ mã cho bất kỳ ai.`,
    html: `<p>Bạn vừa yêu cầu đổi số điện thoại tài khoản <b>Điểm Hẹn</b> sang <b>${maskedPhone}</b>. Mã xác nhận là:</p>
<p style="font-size:28px;font-weight:bold;letter-spacing:6px">${code}</p>
<p>Mã có hiệu lực trong ${minutes} phút. Nếu không phải bạn yêu cầu, hãy bỏ qua email này và đổi mật khẩu.</p>
<p>Không chia sẻ mã này cho bất kỳ ai.</p>`,
  });
}
