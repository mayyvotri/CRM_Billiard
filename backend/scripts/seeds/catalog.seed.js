import { ServiceItem } from '../../src/models/ServiceItem.js';
import { Table } from '../../src/models/Table.js';
import { DEMO_PREFIX, HOUR, UPSERT, demoCodeRegex } from './_helpers.js';

// Dữ liệu mẫu cho màn M18 "Danh mục dịch vụ & bàn chơi" (UC-B01) + sơ đồ bàn POS (M16, M36).
// - Dịch vụ: SKU DEMO-*, đủ 3 nhóm, có món "Không tích điểm" và món "Ngừng bán".
// - Bàn: 12 Pocket (P01–P12) + 8 Carom (C01–C08), mô tả bắt đầu "[Mẫu]". Trạng thái: trống / giữ chỗ có cọc /
//   bảo trì / ngừng dùng. Bàn "đang chơi" cần hóa đơn PENDING → do module staff (M36) tạo qua phiên bàn.
// - Bàn trùng mã với bàn THẬT (không có "[Mẫu]") thì bỏ qua, không ghi đè. Reset chỉ xoá bàn mẫu không có phiên chơi.

export const DEMO_TABLE_TAG = '[Mẫu]';

const ITEMS = [
  ['DRK-001', 'Cà phê Muối Cung Đình', 'DRINK', 'Ly', 35_000, true, 'ACTIVE'],
  ['DRK-002', 'Trà Đào Cam Sả Hoàng Gia', 'DRINK', 'Ly', 42_000, true, 'ACTIVE'],
  ['DRK-003', 'Monster Energy', 'DRINK', 'Lon', 30_000, true, 'ACTIVE'],
  ['DRK-004', 'Bia Heineken', 'DRINK', 'Lon', 35_000, false, 'ACTIVE'], // bia không tích điểm
  ['DRK-005', 'Nước suối Aquafina', 'DRINK', 'Chai', 15_000, true, 'ACTIVE'],
  ['FOD-001', 'Mì Cay Bò Trứng Xúc Xích', 'FOOD', 'Tô', 55_000, true, 'ACTIVE'],
  ['FOD-002', 'Khô mực nướng', 'FOOD', 'Đĩa', 60_000, true, 'ACTIVE'],
  ['FOD-003', 'Đậu phộng rang', 'FOOD', 'Đĩa', 25_000, true, 'ACTIVE'],
  ['ACC-001', 'Găng tay Predator Pro Carbon', 'OTHER', 'Chiếc', 150_000, true, 'ACTIVE'],
  ['ACC-002', 'Lơ xanh Master Korea', 'OTHER', 'Viên', 20_000, false, 'INACTIVE'], // ngừng bán
];

function demoTables(now) {
  const list = [];
  for (let i = 1; i <= 12; i += 1) list.push({ tableCode: `P${String(i).padStart(2, '0')}`, area: 'POCKET', name: i % 3 === 2 ? 'Rasson Ox Carbon' : 'Aileex 9020 Pro', hourlyRate: 90_000 });
  for (let i = 1; i <= 8; i += 1) list.push({ tableCode: `C${String(i).padStart(2, '0')}`, area: 'CARAM', name: 'Hollywood Pro Am', hourlyRate: 120_000 });
  const extra = {
    P04: { status: 'MAINTENANCE', maintenanceNote: 'Thay nỉ Simonis 860', maintenanceUntil: new Date(now + 3 * HOUR) },
    P12: { status: 'INACTIVE' },
    P03: { reservation: { customerName: 'Hoàng Nam (mẫu)', phone: '0390091003', reserveAt: new Date(now + 40 * 60 * 1000), depositAmount: 100_000, note: 'Khách đặt qua điện thoại', createdAt: new Date(now - 2 * HOUR) } },
    C02: { reservation: { customerName: 'Nguyễn Tuấn (mẫu)', phone: '0390091004', reserveAt: new Date(now + 2 * HOUR), depositAmount: 100_000, note: '', createdAt: new Date(now - HOUR) } },
  };
  return list.map((t) => ({ status: 'ACTIVE', maintenanceNote: '', maintenanceUntil: null, reservation: null, ...t, description: `${DEMO_TABLE_TAG} Bàn ${t.area === 'POCKET' ? 'Pocket' : 'Carom'} ${t.tableCode}`, ...extra[t.tableCode] }));
}

export const DEMO_TABLE_CODES = demoTables(Date.now()).map((t) => t.tableCode);

export default {
  name: 'catalog',
  description: 'M18: 10 dịch vụ (3 nhóm, có không tích điểm / ngừng bán) + 20 bàn (trống / giữ chỗ / bảo trì / ngừng dùng)',
  dependsOn: [],

  async seed({ now, refs }) {
    refs.serviceItems = {};
    for (const [code, name, category, unit, unitPrice, isPointEligible, status] of ITEMS) {
      const it = await ServiceItem.findOneAndUpdate(
        { sku: `${DEMO_PREFIX}${code}` },
        { $set: { name, category, unit, unitPrice, isPointEligible, status } },
        UPSERT,
      );
      refs.serviceItems[code] = it;
    }
    let tables = 0;
    const skipped = [];
    refs.tables = {};
    for (const t of demoTables(now)) {
      const existing = await Table.findOne({ tableCode: t.tableCode }, { description: 1, session: 1 }).lean();
      if (existing && !existing.description?.startsWith(DEMO_TABLE_TAG)) {
        skipped.push(t.tableCode);
        continue;
      }
      // Không đè phiên đang chơi (do module khác / thao tác thật tạo)
      const set = { ...t };
      const doc = await Table.findOneAndUpdate({ tableCode: t.tableCode }, { $set: set }, UPSERT);
      refs.tables[t.tableCode] = doc;
      tables += 1;
    }
    return { 'dịch vụ': ITEMS.length, bàn: tables, ...(skipped.length ? { 'bỏ qua (bàn thật trùng mã)': skipped.join(', ') } : {}) };
  },

  async reset() {
    const items = await ServiceItem.deleteMany({ sku: demoCodeRegex() });
    const tables = await Table.deleteMany({ tableCode: { $in: DEMO_TABLE_CODES }, description: new RegExp(`^\\${DEMO_TABLE_TAG}`), session: null });
    return { 'dịch vụ': items.deletedCount, bàn: tables.deletedCount };
  },
};
