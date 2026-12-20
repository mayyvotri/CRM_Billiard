import { OAuth2Client } from 'google-auth-library';

// Xác minh ID token của Google Identity Services (UC-03).
// Kiểm tra chữ ký bằng khoá công khai của Google, aud = GOOGLE_CLIENT_ID, hạn token.
// Chỉ tin dữ liệu lấy từ token đã xác minh, không tin profile do client tự gửi.
//
// Khi chạy test (NODE_ENV=test) không có token Google thật: test thay hàm xác minh bằng
// setGoogleVerifierForTest(fn), giống cách mailer dùng `outbox`.

let client;
let testVerifier = null;

export const isGoogleConfigured = () => Boolean(process.env.GOOGLE_CLIENT_ID);

/** Trả { sub, email, emailVerified, name }. Token sai/hết hạn/sai aud -> ném lỗi. */
export async function verifyGoogleIdToken(idToken) {
  if (testVerifier) return testVerifier(idToken);

  const clientId = process.env.GOOGLE_CLIENT_ID;
  client ??= new OAuth2Client(clientId);
  const ticket = await client.verifyIdToken({ idToken, audience: clientId });
  const payload = ticket.getPayload();
  return {
    sub: payload.sub,
    email: payload.email,
    emailVerified: payload.email_verified === true,
    name: payload.name ?? null,
  };
}

export function setGoogleVerifierForTest(fn) {
  if (process.env.NODE_ENV !== 'test') throw new Error('Chỉ dùng trong test');
  testVerifier = fn;
}
