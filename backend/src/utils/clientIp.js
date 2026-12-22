// Địa chỉ mạng thật của người gọi + so "cùng mạng" (chấm công phải cùng Wi-Fi với máy của quán).
//
// Production: frontend gọi THẲNG Render (không qua Vercel) cho các API chấm công. Phía trước Render là Cloudflare,
// Cloudflare tự ghi địa chỉ thật vào CF-Connecting-IP (client không giả được). Gọi qua Vercel thì địa chỉ này là của
// Vercel → không khớp máy của quán → bị chặn (an toàn). KHÔNG dùng X-Forwarded-For vì client tự gửi được.
// Dev / test: không có Cloudflare → địa chỉ kết nối trực tiếp (req.socket).

export function clientIp(req) {
  const cf = req.get('CF-Connecting-IP');
  if (cf) return cf.trim();
  return req.socket?.remoteAddress ?? req.ip ?? null;
}

// Mạng của 1 địa chỉ: IPv4 = cả địa chỉ (cả quán dùng chung 1 địa chỉ ra Internet);
// IPv6 = 64 bit đầu (mọi máy trong cùng Wi-Fi có chung tiền tố /64). "::ffff:1.2.3.4" = IPv4.
export function networkOf(ip) {
  if (!ip || typeof ip !== 'string') return null;
  let s = ip.trim().toLowerCase();
  if (s.startsWith('::ffff:') && s.includes('.')) s = s.slice(7);
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(s)) return `v4:${s}`;
  if (!s.includes(':')) return null;
  s = s.split('%')[0];
  const [head, tail = ''] = s.split('::');
  const h = head ? head.split(':') : [];
  const t = s.includes('::') ? (tail ? tail.split(':') : []) : [];
  const groups = s.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return `v6:${groups.slice(0, 4).map((g) => g.padStart(4, '0')).join(':')}`;
}

/** Che bớt để hiện cho người dùng: v4 116.99.28.* · v6 2001:0ee0:4f12:* */
export function maskNetwork(net) {
  if (!net) return null;
  if (net.startsWith('v4:')) return net.slice(3).split('.').slice(0, 3).join('.') + '.*';
  return net.slice(3).split(':').slice(0, 3).join(':') + ':*';
}
