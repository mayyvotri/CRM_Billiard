// Chạy dữ liệu mẫu (db ảo) cho môi trường dev. Mỗi tính năng có 1 module trong scripts/seeds/.
//
//   npm run seed                                   # chạy mọi module
//   npm run seed -- --only=campaigns               # chỉ 1 module (+ module nó phụ thuộc)
//   npm run seed -- --customer=KH000002,KH000003   # + dữ liệu riêng cho các khách này
//   npm run seed -- --staff=huy:a@x.vn,quan:b@x.vn,thinh:c@x.vn,mai:d@x.vn   # gắn dữ liệu nhân viên vào tài khoản thật
//                                                  (huy = nhân viên, quan = quản lý, thinh = chủ quán, mai = quầy;
//                                                   an = đồng nghiệp của huy, không bắt buộc: có thì mới có dữ liệu đổi ca)
//   npm run seed -- --list                         # liệt kê module
//   npm run seed:reset                             # xoá dữ liệu mẫu (có thể kèm --only)
//   npm run seed -- --store=CH002                  # ghi vào quán CH002 (mặc định: quán đang mở tạo sớm nhất)
//
// - Chạy lại không bị trùng (upsert theo tên/mã). Từ chối chạy khi NODE_ENV=production.
// - Dữ liệu mẫu KHÔNG đi qua nghiệp vụ (không trừ điểm, không tạo giao dịch điểm…): chỉ để xem giao diện.
import mongoose from 'mongoose';
import { pathToFileURL } from 'node:url';
import { Customer } from '../src/models/Customer.js';
import { Setting } from '../src/models/Setting.js';
import { Store } from '../src/models/Store.js';
import { User } from '../src/models/User.js';
import { runWithStore, storeFilter, storeSettingKey } from '../src/utils/tenant.js';
import { SEEDS } from './seeds/index.js';

// Sắp module theo dependsOn (phụ thuộc chạy trước). `only` rỗng = tất cả; có `only` thì tự kéo theo phụ thuộc.
export function resolveOrder(only = [], seeds = SEEDS) {
  const byName = new Map(seeds.map((s) => [s.name, s]));
  for (const name of only) {
    if (!byName.has(name)) throw new Error(`Không có module seed "${name}". Có: ${[...byName.keys()].join(', ')}`);
  }
  const wanted = only.length ? only : seeds.map((s) => s.name);
  const order = [];
  const visiting = new Set();
  const visit = (name) => {
    if (order.some((s) => s.name === name)) return;
    if (visiting.has(name)) throw new Error(`Phụ thuộc vòng giữa các module seed tại "${name}"`);
    const seed = byName.get(name);
    if (!seed) throw new Error(`Module seed phụ thuộc vào "${name}" nhưng module này chưa đăng ký`);
    visiting.add(name);
    for (const dep of seed.dependsOn ?? []) visit(dep);
    visiting.delete(name);
    order.push(seed);
  };
  wanted.forEach(visit);
  return order;
}

// Bảng vai → email tài khoản thật (--staff), lưu lại để lần chạy / reset sau dùng đúng tài khoản đó.
export const STAFF_ROLES = ['huy', 'quan', 'thinh', 'mai'];
const OPTIONAL_ROLES = ['an']; // đồng nghiệp của huy: không có thì bỏ qua dữ liệu đổi ca
const STAFF_KEY = () => storeSettingKey('demoStaff');
const savedStaff = async () => (await Setting.findById(STAFF_KEY()).lean())?.value ?? null;

async function checkStaff(staff) {
  for (const k of [...STAFF_ROLES, ...OPTIONAL_ROLES.filter((r) => staff[r])]) {
    if (!staff[k]) throw new Error(`--staff thiếu vai "${k}" (cần đủ ${STAFF_ROLES.join(', ')})`);
    if (!(await User.exists({ email: staff[k], status: 'ACTIVE', ...storeFilter() }))) throw new Error(`Không tìm thấy tài khoản đang hoạt động ${staff[k]} trong quán`);
  }
}

/**
 * Chạy seed. Kiểm tra mã khách TRƯỚC khi ghi bất cứ gì.
 * @returns {Promise<Array<{ name: string, result: object }>>}
 */
export async function runSeeds({ only = [], customerCodes = [], staff: chosen = null, now = Date.now() } = {}) {
  let order = resolveOrder(only);
  const staff = chosen ?? (await savedStaff());
  if (staff) {
    await checkStaff(staff);
    // Tài khoản thật: không tạo nhân viên mẫu; lịch tuần xếp sau cùng để tránh ngày đã có ca
    order = order.filter((s) => s.name !== 'users');
    order = [...order.filter((s) => s.name !== 'roster'), ...order.filter((s) => s.name === 'roster')];
  }
  const customers = [];
  for (const code of customerCodes) {
    const c = await Customer.findOne({ customerCode: code });
    if (!c) throw new Error(`Không tìm thấy khách có mã ${code}`);
    customers.push(c);
  }
  if (chosen) await Setting.updateOne({ _id: STAFF_KEY() }, { $set: { value: chosen } }, { upsert: true });
  const ctx = { now, customers, refs: {}, staff };
  const results = [];
  for (const seed of order) results.push({ name: seed.name, result: await seed.seed(ctx) });
  return results;
}

/** Xoá dữ liệu mẫu theo thứ tự ngược (module phụ thuộc xoá trước). */
export async function runReset({ only = [], now = Date.now() } = {}) {
  // Reset 1 module thì cũng reset các module đang phụ thuộc vào nó? Không: chỉ xoá đúng module được chọn.
  const order = only.length ? resolveOrder(only).filter((s) => only.includes(s.name)) : resolveOrder();
  const staff = await savedStaff();
  const results = [];
  for (const seed of [...order].reverse()) results.push({ name: seed.name, result: await seed.reset({ now, staff }) });
  if (staff && !only.length) await Setting.deleteOne({ _id: STAFF_KEY() });
  return results;
}

function parseArgs(argv) {
  const args = { reset: false, list: false, only: [], customerCodes: [], staff: null, storeCode: null };
  const list = (v, flag) => {
    const items = (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!items.length) throw new Error(`Thiếu giá trị sau ${flag}`);
    return items;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--reset') args.reset = true;
    else if (a === '--list') args.list = true;
    else if (a.startsWith('--only=')) args.only.push(...list(a.slice(7), '--only'));
    else if (a === '--only') args.only.push(...list(argv[++i], '--only'));
    else if (a.startsWith('--customer=')) args.customerCodes.push(...list(a.slice(11), '--customer'));
    else if (a === '--customer') args.customerCodes.push(...list(argv[++i], '--customer'));
    else if (a.startsWith('--staff=')) args.staff = Object.fromEntries(list(a.slice(8), '--staff').map((x) => x.split(':').map((s) => s.trim().toLowerCase())));
    else if (a.startsWith('--store=')) args.storeCode = list(a.slice(8), '--store')[0];
    else if (a === '--store') args.storeCode = list(argv[++i], '--store')[0];
    else throw new Error(`Tham số không hợp lệ: ${a}`);
  }
  return args;
}

const printResults = (title, results) => {
  console.log(title);
  for (const { name, result } of results) {
    const parts = Object.entries(result).map(([k, v]) => `${v} ${k}`);
    console.log(`  - ${name}: ${parts.join(', ')}`);
  }
};

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.list) {
    for (const s of resolveOrder()) {
      const deps = s.dependsOn?.length ? ` (cần: ${s.dependsOn.join(', ')})` : '';
      console.log(`  ${s.name.padEnd(12)} ${s.description}${deps}`);
    }
    return;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Không chạy dữ liệu mẫu trên môi trường production (NODE_ENV=production).');
  }
  resolveOrder(args.only); // báo tên module sai trước khi kết nối DB
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('Chưa có MONGODB_URI trong file .env');

  await mongoose.connect(uri, { dbName: 'diem_hen_crm' });
  try {
    await mongoose.connection.syncIndexes();
    // Nhiều quán: dữ liệu mẫu ghi vào 1 quán (mọi document nghiệp vụ tự gắn storeId của quán đó)
    const store = args.storeCode
      ? await Store.findOne({ code: args.storeCode.toUpperCase() })
      : await Store.findOne({ status: 'ACTIVE' }).sort({ createdAt: 1 });
    if (args.storeCode && !store) throw new Error(`Không tìm thấy quán có mã ${args.storeCode}`);
    if (!store && (await Store.estimatedDocumentCount()) > 0) throw new Error('Không có quán nào đang mở để ghi dữ liệu mẫu');
    if (store) console.log(`Quán: ${store.code} – ${store.name}`);
    const inStore = (fn) => runWithStore(store?._id ?? null, fn);
    if (args.reset) {
      printResults('Đã xoá dữ liệu mẫu:', await inStore(() => runReset({ only: args.only })));
    } else {
      printResults('Đã tạo / cập nhật dữ liệu mẫu:', await inStore(() => runSeeds(args)));
      if (!args.customerCodes.length) {
        console.log('Gợi ý: thêm --customer=<mã khách> để tạo dữ liệu riêng cho khách (voucher, ...)');
      }
    }
  } finally {
    await mongoose.disconnect();
  }
}

// Chỉ chạy khi gọi trực tiếp bằng node (test import hàm, không kết nối DB thật)
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((err) => {
    console.error(`Lỗi: ${err.message}`);
    process.exitCode = 1;
  });
}
