import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { AuditLog } from '../models/AuditLog.js';
import { CUSTOM_GROUP_RE, PointConfig } from '../models/PointConfig.js';
import { PointTransaction } from '../models/PointTransaction.js';
import { Setting } from '../models/Setting.js';
import { AppError } from '../utils/AppError.js';
import { storeSettingKey } from '../utils/tenant.js';

// Màn M24 "Cấu hình quy tắc tích điểm" (UC-26 tạo, UC-27 kích hoạt / kết thúc, UC-28 mô phỏng).
// - Tại một thời điểm chỉ có tối đa 1 cấu hình ACTIVE (áp dụng toàn chuỗi).
// - Cấu hình đã phát sinh giao dịch điểm: KHÔNG sửa công thức → nhân bản thành cấu hình mới.
// - Trạng thái theo thời gian được đồng bộ khi đọc / ghi (syncPointConfigStatuses):
//   SCHEDULED tới startAt → ACTIVE (đóng cấu hình ACTIVE cũ); ACTIVE quá endAt → INACTIVE.

const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const isoOrNull = (d) => (d ? d.toISOString() : null);

// ---------------- Nhóm dịch vụ (01/01/2027) ----------------
// 4 nhóm có sẵn + nhóm chủ quán tự thêm. Xoá = ẩn (removed): cấu hình / hoá đơn cũ vẫn đọc được tên.
const BUILT_IN_GROUPS = [
  { codes: ['TABLE_POCKET', 'TABLE_CARAM'], name: 'Giờ chơi' },
  { codes: ['DRINK'], name: 'Nước uống' },
  { codes: ['FOOD'], name: 'Đồ ăn' },
  { codes: ['OTHER'], name: 'Khác' },
];
const GROUPS_KEY = 'serviceGroups';
const MAX_CUSTOM_GROUPS = 20;
const sameName = (a, b) => a.normalize('NFC').toLocaleLowerCase('vi') === b.normalize('NFC').toLocaleLowerCase('vi');
const customGroups = async () => (await Setting.findById(storeSettingKey(GROUPS_KEY)).lean())?.value ?? [];

/** [{ codes, name, custom, active }]: nhóm đã xoá vẫn trả về (active: false) để hiện tên ở cấu hình cũ */
export async function listServiceGroups() {
  return [...BUILT_IN_GROUPS.map((g) => ({ ...g, custom: false, active: true })), ...(await customGroups()).map((g) => ({ codes: [g.code], name: g.name, custom: true, active: !g.removed }))];
}

export async function addServiceGroup({ name }, { actor, requestId }) {
  const custom = await customGroups();
  const old = custom.find((g) => sameName(g.name, name));
  if (BUILT_IN_GROUPS.some((g) => sameName(g.name, name)) || (old && !old.removed)) throw new AppError('DUPLICATE', 'Nhóm này đã có', [{ field: 'body.name', message: 'Nhóm này đã có' }]);
  if (custom.filter((g) => !g.removed).length >= MAX_CUSTOM_GROUPS) throw new AppError('INVALID_STATE', `Chỉ thêm được tối đa ${MAX_CUSTOM_GROUPS} nhóm`, [{ reason: 'TOO_MANY_GROUPS' }]);
  const key = storeSettingKey(GROUPS_KEY);
  // Thêm lại nhóm đã xoá → dùng lại mã cũ
  const group = { code: old?.code ?? `NHOM_${crypto.randomBytes(4).toString('hex').toUpperCase()}`, name, removed: false };
  if (old) await Setting.updateOne({ _id: key, 'value.code': old.code }, { $set: { 'value.$': group, updatedBy: actor.id } });
  else await Setting.updateOne({ _id: key }, { $push: { value: group }, $set: { updatedBy: actor.id } }, { upsert: true });
  await AuditLog.create({ actorId: actor.id, action: 'SERVICE_GROUP_ADD', entityType: 'Setting', entityId: actor.storeId ?? actor.id, after: { code: group.code, name }, requestId });
  return { codes: [group.code], name, custom: true, active: true };
}

export async function removeServiceGroup(code, { actor, requestId }) {
  const r = await Setting.updateOne({ _id: storeSettingKey(GROUPS_KEY), value: { $elemMatch: { code, removed: { $ne: true } } } }, { $set: { 'value.$.removed': true, updatedBy: actor.id } });
  if (!r.matchedCount) throw new AppError('NOT_FOUND', 'Không tìm thấy nhóm dịch vụ');
  await AuditLog.create({ actorId: actor.id, action: 'SERVICE_GROUP_REMOVE', entityType: 'Setting', entityId: actor.storeId ?? actor.id, before: { code }, requestId });
  return { code };
}

/** Mã nhóm tự thêm phải có trong quán này (mã có sẵn luôn hợp lệ) */
export async function assertServiceGroups(codes, field) {
  const custom = codes.filter((c) => CUSTOM_GROUP_RE.test(c));
  if (!custom.length) return;
  const known = new Set((await customGroups()).map((g) => g.code));
  if (custom.some((c) => !known.has(c))) throw new AppError('VALIDATION_ERROR', 'Nhóm dịch vụ không tồn tại', [{ field, message: 'Nhóm dịch vụ không tồn tại' }]);
}

/** UC-28: điểm = floor(số tiền / conversionAmount) × pointsPerUnit; dưới bill tối thiểu → 0. */
export function calculatePoints(config, amount) {
  if (!Number.isFinite(amount) || amount < config.minimumEligibleAmount || amount <= 0) return 0;
  return Math.floor(amount / config.conversionAmount) * config.pointsPerUnit;
}

/** Đồng bộ trạng thái theo thời gian thực (idempotent). */
export async function syncPointConfigStatuses(now = new Date()) {
  // Hết hạn
  await PointConfig.updateMany({ status: { $in: ['ACTIVE', 'SCHEDULED'] }, endAt: { $ne: null, $lte: now } }, { $set: { status: 'INACTIVE' } });
  // Tới giờ: kích hoạt lần lượt theo startAt (cấu hình sau đóng cấu hình trước)
  const due = await PointConfig.find({ status: 'SCHEDULED', startAt: { $lte: now } }).sort({ startAt: 1, _id: 1 });
  for (const c of due) {
    await PointConfig.updateMany({ _id: { $ne: c._id }, status: 'ACTIVE' }, { $set: { status: 'INACTIVE', endAt: c.startAt } });
    await PointConfig.updateOne({ _id: c._id, status: 'SCHEDULED' }, { $set: { status: 'ACTIVE' } });
  }
}

async function nextConfigCode(now, session) {
  const year = new Date(now.getTime() + VN_OFFSET_MS).getUTCFullYear();
  const counter = await mongoose.connection.db
    .collection('counters')
    .findOneAndUpdate({ _id: `pointConfigCode-${year}` }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after', session });
  return `CR-${year}-${String(counter.seq).padStart(2, '0')}`;
}

// Thống kê giao dịch theo cấu hình: số giao dịch + tổng điểm phát hành (EARN)
async function statsByConfig(ids) {
  const rows = await PointTransaction.aggregate([
    { $match: { pointConfigId: { $in: ids } } },
    { $group: { _id: '$pointConfigId', count: { $sum: 1 }, points: { $sum: { $cond: [{ $gt: ['$points', 0] }, '$points', 0] } } } },
  ]);
  return new Map(rows.map((r) => [r._id.toString(), r]));
}

export function toConfigDTO(c, stats) {
  const s = stats?.get(c._id.toString());
  const transactionCount = s?.count ?? 0;
  return {
    id: c._id.toString(),
    code: c.code,
    name: c.name,
    conversionAmount: c.conversionAmount,
    pointsPerUnit: c.pointsPerUnit,
    minimumEligibleAmount: c.minimumEligibleAmount,
    eligibleCategories: c.eligibleCategories,
    pointValue: c.pointValue,
    startAt: c.startAt.toISOString(),
    endAt: isoOrNull(c.endAt),
    status: c.status,
    transactionCount,
    pointsIssued: s?.points ?? 0,
    // Đã phát sinh giao dịch → khoá công thức (TC-M24-08)
    locked: transactionCount > 0,
    createdAt: c.createdAt.toISOString(),
  };
}

const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Danh sách cấu hình + số đếm theo tab + "lộ trình" (gần nhất đã kết thúc / đang chạy / sắp chạy).
 */
export async function listConfigs({ status, q }, now = new Date()) {
  await syncPointConfigStatuses(now);
  const search = q ? { $or: [{ name: new RegExp(escapeRegex(q), 'i') }, { code: new RegExp(escapeRegex(q), 'i') }] } : {};
  const filter = { ...search, ...(status !== 'all' ? { status } : {}) };
  const [items, byStatus, ended, active, scheduled] = await Promise.all([
    PointConfig.find(filter).sort({ startAt: -1, _id: -1 }),
    PointConfig.aggregate([{ $match: search }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    PointConfig.findOne({ status: 'INACTIVE' }).sort({ endAt: -1, startAt: -1 }),
    PointConfig.findOne({ status: 'ACTIVE' }),
    PointConfig.findOne({ status: 'SCHEDULED' }).sort({ startAt: 1 }),
  ]);
  const timelineDocs = [ended, active, scheduled].filter(Boolean);
  const stats = await statsByConfig([...items, ...timelineDocs].map((c) => c._id));
  const counts = Object.fromEntries(byStatus.map((r) => [r._id, r.n]));
  return {
    items: items.map((c) => toConfigDTO(c, stats)),
    meta: {
      counts: { all: byStatus.reduce((s, r) => s + r.n, 0), ACTIVE: counts.ACTIVE ?? 0, SCHEDULED: counts.SCHEDULED ?? 0, INACTIVE: counts.INACTIVE ?? 0 },
      timeline: {
        ended: ended ? toConfigDTO(ended, stats) : null,
        active: active ? toConfigDTO(active, stats) : null,
        scheduled: scheduled ? toConfigDTO(scheduled, stats) : null,
      },
    },
  };
}

// Khoảng hiệu lực [start, end). Cấu hình KHÔNG có ngày kết thúc tự đóng khi cấu hình sau bắt đầu
// (syncPointConfigStatuses) → khi so với cấu hình bắt đầu muộn hơn, coi như kết thúc tại startAt của cấu hình đó.
function effectiveRange(a, b) {
  const start = a.startAt.getTime();
  if (a.endAt) return [start, a.endAt.getTime()];
  return [start, b.startAt.getTime() > start ? b.startAt.getTime() : Infinity];
}
const overlap = ([a1, a2], [b1, b2]) => a1 < b2 && b1 < a2;

/** Xung đột thời gian (TC-M24-05): trùng khoảng hiệu lực với cấu hình SCHEDULED / ACTIVE khác. */
async function findConflict({ startAt, endAt }, excludeId = null) {
  const others = await PointConfig.find({ status: { $in: ['ACTIVE', 'SCHEDULED'] }, ...(excludeId ? { _id: { $ne: excludeId } } : {}) });
  const mine = { startAt, endAt };
  return others.find((o) => overlap(effectiveRange(mine, o), effectiveRange(o, mine)));
}

function conflictError(c) {
  return new AppError('INVALID_STATE', 'Cảnh báo xung đột thời gian (Conflict Alert): khoảng hiệu lực trùng với cấu hình khác', [
    {
      field: 'body.startAt',
      reason: 'TIME_CONFLICT',
      message: `Trùng thời gian với "${c.name}"${c.code ? ` (${c.code})` : ''}`,
      conflictId: c._id.toString(),
      conflictName: c.name,
    },
  ]);
}

const audit = (session, actor, action, c, { before = null, after = null, requestId = null } = {}) =>
  AuditLog.create([{ actorId: actor.id, action, entityType: 'PointConfig', entityId: c._id, before, after, requestId }], { session });

const snapshot = (c) => ({
  code: c.code,
  name: c.name,
  conversionAmount: c.conversionAmount,
  pointsPerUnit: c.pointsPerUnit,
  minimumEligibleAmount: c.minimumEligibleAmount,
  eligibleCategories: c.eligibleCategories,
  startAt: isoOrNull(c.startAt),
  endAt: isoOrNull(c.endAt),
  status: c.status,
});

/**
 * UC-26: tạo cấu hình. startAt ≤ hiện tại → ACTIVE ngay (đóng cấu hình ACTIVE cũ); tương lai → SCHEDULED.
 */
export async function createConfig(input, { actor, requestId }, now = new Date()) {
  await assertServiceGroups(input.eligibleCategories, 'body.eligibleCategories');
  await syncPointConfigStatuses(now);
  const startAt = new Date(Math.max(Date.parse(input.startAt), now.getTime()));
  const endAt = input.endAt ? new Date(input.endAt) : null;
  if (endAt && endAt <= startAt) {
    throw new AppError('VALIDATION_ERROR', 'Dữ liệu không hợp lệ', [{ field: 'body.endAt', message: 'Ngày kết thúc phải sau ngày bắt đầu' }]);
  }
  const conflict = await findConflict({ startAt, endAt });
  if (conflict) throw conflictError(conflict);

  const activeNow = startAt <= now;
  let config;
  await mongoose.connection.transaction(async (session) => {
    if (activeNow) {
      const old = await PointConfig.find({ status: 'ACTIVE' }).session(session);
      for (const o of old) {
        const before = snapshot(o);
        o.status = 'INACTIVE';
        o.endAt = startAt;
        await o.save({ session });
        await audit(session, actor, 'POINT_CONFIG_END', o, { before, after: snapshot(o), requestId });
      }
    }
    [config] = await PointConfig.create(
      [
        {
          code: await nextConfigCode(now, session),
          name: input.name,
          conversionAmount: input.conversionAmount,
          pointsPerUnit: input.pointsPerUnit,
          minimumEligibleAmount: input.minimumEligibleAmount,
          eligibleCategories: input.eligibleCategories,
          pointValue: input.pointValue,
          startAt,
          endAt,
          status: activeNow ? 'ACTIVE' : 'SCHEDULED',
          createdBy: actor.id,
        },
      ],
      { session },
    );
    await audit(session, actor, 'POINT_CONFIG_CREATE', config, { after: snapshot(config), requestId });
  });
  return toConfigDTO(config, new Map());
}

async function findOr404(id, session = null) {
  const c = await PointConfig.findById(id).session(session);
  if (!c) throw new AppError('NOT_FOUND', 'Không tìm thấy cấu hình tích điểm');
  return c;
}

/**
 * UC-27: sửa cấu hình. Chỉ cấu hình SCHEDULED chưa có giao dịch; còn lại → 409 (dùng "Nhân bản").
 */
export async function updateConfig(id, input, { actor, requestId }, now = new Date()) {
  await assertServiceGroups(input.eligibleCategories, 'body.eligibleCategories');
  await syncPointConfigStatuses(now);
  const c = await findOr404(id);
  if (await PointTransaction.exists({ pointConfigId: c._id })) {
    throw new AppError('INVALID_STATE', 'Cấu hình đã phát sinh giao dịch, không được sửa công thức. Hãy nhân bản thành cấu hình mới', [
      { field: 'id', reason: 'FORMULA_LOCKED', message: 'Công thức đã khoá' },
    ]);
  }
  if (c.status !== 'SCHEDULED') {
    throw new AppError('INVALID_STATE', 'Chỉ sửa được cấu hình đang lên lịch. Hãy nhân bản thành cấu hình mới', [
      { field: 'id', reason: 'NOT_EDITABLE', message: 'Cấu hình không ở trạng thái SCHEDULED', status: c.status },
    ]);
  }
  const startAt = new Date(input.startAt);
  const endAt = input.endAt ? new Date(input.endAt) : null;
  if (startAt <= now) {
    throw new AppError('VALIDATION_ERROR', 'Dữ liệu không hợp lệ', [{ field: 'body.startAt', message: 'Ngày bắt đầu phải ở tương lai (muốn áp dụng ngay hãy bấm "Kích hoạt ngay")' }]);
  }
  const conflict = await findConflict({ startAt, endAt }, c._id);
  if (conflict) throw conflictError(conflict);

  const before = snapshot(c);
  Object.assign(c, {
    name: input.name,
    conversionAmount: input.conversionAmount,
    pointsPerUnit: input.pointsPerUnit,
    minimumEligibleAmount: input.minimumEligibleAmount,
    eligibleCategories: input.eligibleCategories,
    pointValue: input.pointValue,
    startAt,
    endAt,
  });
  await mongoose.connection.transaction(async (session) => {
    await c.save({ session });
    await audit(session, actor, 'POINT_CONFIG_UPDATE', c, { before, after: snapshot(c), requestId });
  });
  return toConfigDTO(c, new Map());
}

/** UC-27: "Kích hoạt ngay" cấu hình SCHEDULED → ACTIVE từ bây giờ; cấu hình ACTIVE cũ → INACTIVE (TC-M24-10). */
export async function activateConfig(id, { actor, requestId }, now = new Date()) {
  await syncPointConfigStatuses(now);
  let result;
  await mongoose.connection.transaction(async (session) => {
    const c = await findOr404(id, session);
    if (c.status !== 'SCHEDULED') {
      throw new AppError('INVALID_STATE', 'Chỉ kích hoạt được cấu hình đang lên lịch', [{ field: 'id', reason: 'NOT_SCHEDULED', status: c.status }]);
    }
    const old = await PointConfig.find({ status: 'ACTIVE' }).session(session);
    for (const o of old) {
      const before = snapshot(o);
      o.status = 'INACTIVE';
      o.endAt = now;
      await o.save({ session });
      await audit(session, actor, 'POINT_CONFIG_END', o, { before, after: snapshot(o), requestId });
    }
    const before = snapshot(c);
    c.status = 'ACTIVE';
    c.startAt = now;
    await c.save({ session });
    await audit(session, actor, 'POINT_CONFIG_ACTIVATE', c, { before, after: snapshot(c), requestId });
    result = c;
  });
  return toConfigDTO(result, await statsByConfig([result._id]));
}

/** UC-27: "Kết thúc đợt" cấu hình ACTIVE → INACTIVE ngay (TC-M24-11). */
export async function endConfig(id, { actor, requestId }, now = new Date()) {
  await syncPointConfigStatuses(now);
  const c = await findOr404(id);
  if (c.status !== 'ACTIVE') {
    throw new AppError('INVALID_STATE', 'Chỉ kết thúc được cấu hình đang chạy', [{ field: 'id', reason: 'NOT_ACTIVE', status: c.status }]);
  }
  const before = snapshot(c);
  c.status = 'INACTIVE';
  c.endAt = now;
  await mongoose.connection.transaction(async (session) => {
    await c.save({ session });
    await audit(session, actor, 'POINT_CONFIG_END', c, { before, after: snapshot(c), requestId });
  });
  return toConfigDTO(c, await statsByConfig([c._id]));
}

const ACTION_LABEL = {
  POINT_CONFIG_CREATE: 'CREATE',
  POINT_CONFIG_UPDATE: 'UPDATE',
  POINT_CONFIG_ACTIVATE: 'ACTIVATE',
  POINT_CONFIG_END: 'END',
};

/** UC-58 (phần cấu hình điểm): lịch sử tạo / sửa / kích hoạt / kết thúc, mới → cũ. */
export async function configHistory({ limit = 50 } = {}) {
  const logs = await AuditLog.find({ entityType: 'PointConfig' }).sort({ createdAt: -1, _id: -1 }).limit(limit).populate('actorId', 'fullName');
  return logs.map((l) => ({
    id: l._id.toString(),
    action: ACTION_LABEL[l.action] ?? l.action,
    configId: l.entityId.toString(),
    code: l.after?.code ?? l.before?.code ?? null,
    name: l.after?.name ?? l.before?.name ?? null,
    before: l.before,
    after: l.after,
    actorId: l.actorId?._id ? l.actorId._id.toString() : null,
    actorName: l.actorId?.fullName ?? null,
    createdAt: l.createdAt.toISOString(),
  }));
}
