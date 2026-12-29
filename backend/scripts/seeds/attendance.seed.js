import mongoose from 'mongoose';
import { Attendance } from '../../src/models/Attendance.js';
import { AttendanceRequest } from '../../src/models/AttendanceRequest.js';
import { Shift } from '../../src/models/Shift.js';
import { DAY, DEMO_PREFIX, HOUR, MINUTE, UPSERT } from './_helpers.js';
import { staffIdsOf } from './users.seed.js';

// Dữ liệu mẫu cho Dashboard nhân viên (chấm công, lịch làm việc) và màn "Lịch & Chấm công" của chủ quán.
// Nhân viên mẫu (module users, loại "Nhân viên"): Huy (huy@demo.diemhen.vn / Demo@12345), An.
// Quân là quản lý: xếp ca, duyệt công, vào ca / tan ca tự do (không có lịch). Thu ngân (Mai, Lan…) là tài khoản quầy, không chấm công.
// Đủ trạng thái hiển thị:
//   - Huy: 8 ngày công đã qua (đúng giờ / trễ / về sớm / quên tan ca có đơn sửa công chờ duyệt / quên tan ca chưa gửi đơn /
//     tăng ca chờ duyệt / tăng ca đã duyệt / vào ca đột xuất đã duyệt) + ca hôm nay bắt đầu sau 20 phút → thử được nút chấm công, + ca 2 ngày tới.
//   - Hôm nay: An (trong ca) và Quân (quản lý) đang làm, Huy chưa tới giờ.
//   - Tài khoản thật (--staff): bỏ ngày hôm qua và ca hôm nay để không chồng ca thật; ca đang làm do module tasks tạo.
//   - Duyệt công: 1 đơn sửa công + 1 tăng ca + 1 vào ca đột xuất đang chờ; 1 tăng ca + 1 vào ca đột xuất đã duyệt.
const oid = (n) => new mongoose.Types.ObjectId(`d3a0a77e0000${String(n).padStart(12, '0')}`);
const VN = 7 * HOUR;
const vnDay = (t) => new Date(t + VN).toISOString().slice(0, 10);
const SHIFT_NAMES = { day: `${DEMO_PREFIX}Ca ngày`, soon: `${DEMO_PREFIX}Ca tối` };
const ALL_IDS = Array.from({ length: 40 }, (_, i) => oid(i + 1));

export default {
  name: 'attendance',
  description: 'Chấm công + lịch làm việc: đúng giờ / trễ / về sớm / quên tan ca / tăng ca / ngoài lịch / chưa vào; đơn sửa công + tăng ca chờ duyệt',
  dependsOn: ['users'],

  async seed({ now, staff }) {
    const id = await staffIdsOf(['quan', 'an', 'huy', 'thinh'], staff);

    const putShift = (n, { name, start, end, staffIds, status = 'SCHEDULED' }) =>
      Shift.findOneAndUpdate(
        { _id: oid(n) },
        {
          $set: {
            code: `${DEMO_PREFIX}CA-CC-${n}`, name, shiftDate: vnDay(start), startAt: new Date(start), plannedStartAt: new Date(start), plannedEndAt: new Date(end),
            endAt: status === 'CLOSED' ? new Date(end) : null, staffIds, scheduledBy: id.thinh, status,
          },
        },
        UPSERT,
      );
    const putAttendance = (n, { userId, shift, name, start, end, inAt, outAt = null, late = 0, early = 0, status, overtime = 0, flags = [], worked, label }) =>
      Attendance.findOneAndUpdate(
        { _id: oid(n) },
        {
          $set: {
            userId, workDate: vnDay(start), shiftId: shift ? oid(shift) : null, shiftName: shift ? name : (label ?? null),
            plannedStartAt: shift ? new Date(start) : null, plannedEndAt: shift ? new Date(end) : null,
            checkInAt: new Date(inAt), checkOutAt: outAt ? new Date(outAt) : null, lateMinutes: late, earlyMinutes: early,
            workedMinutes: worked ?? (status === 'CLOSED' ? Math.floor((outAt - inAt) / MINUTE) : 0), overtimeMinutes: overtime, flags, status,
          },
        },
        UPSERT,
      );
    const putRequest = (n, body) => AttendanceRequest.findOneAndUpdate({ _id: oid(n) }, { $set: body }, UPSERT);

    // Các ngày đã qua của Huy: 16:00–23:00 giờ VN
    const midnight = Math.floor((now + VN) / DAY) * DAY - VN;
    // missing: quên tan ca (request = đã gửi đơn sửa công) · ot: tăng ca (phút về muộn ngoài khung ca + 15 phút)
    const past = [{ ot: 50, otStatus: 'PENDING' }, { late: 12 }, { missing: true, request: true }, { early: 25 }, { missing: true }, { offSchedule: true }, { late: 35 }, { ot: 30, otStatus: 'APPROVED' }];
    const back = staff ? 2 : 1; // ngày công gần nhất cách hôm nay mấy ngày
    let requests = 0;
    for (const [i, p] of past.entries()) {
      const start = midnight - (i + back) * DAY + 16 * HOUR;
      const end = start + 7 * HOUR;
      await putShift(i + 1, { name: SHIFT_NAMES.soon, start, end, staffIds: (p.offSchedule ? [id.an] : [id.huy, id.an]).filter(Boolean), status: 'CLOSED' });
      const inAt = start + (p.late ?? 0) * MINUTE;
      const outAt = p.missing ? null : p.ot ? end + (15 + p.ot) * MINUTE : end - (p.early ?? 0) * MINUTE;
      const paid = p.ot ? Math.floor((end + 15 * MINUTE - inAt) / MINUTE) : undefined;
      await putAttendance(i + 21, {
        userId: id.huy, shift: p.offSchedule ? null : i + 1, name: SHIFT_NAMES.soon, start, end, inAt,
        outAt, late: p.late ?? 0, early: p.early ?? 0, status: p.missing ? 'MISSING_OUT' : 'CLOSED',
        overtime: p.ot ?? 0, worked: p.ot ? paid + (p.otStatus === 'APPROVED' ? p.ot : 0) : undefined,
        flags: p.offSchedule ? ['UNSCHEDULED'] : p.ot ? [p.otStatus === 'APPROVED' ? 'OVERTIME_APPROVED' : 'OVERTIME_PENDING'] : [],
      });
      if (p.ot) {
        requests += 1;
        await putRequest(i + 1, {
          userId: id.huy, attendanceId: oid(i + 21), type: 'OVERTIME', minutes: p.ot, reason: null, requestedCheckOutAt: null,
          status: p.otStatus, reviewedBy: p.otStatus === 'APPROVED' ? id.thinh : null, reviewedAt: p.otStatus === 'APPROVED' ? new Date(outAt + HOUR) : null,
          reviewNote: p.otStatus === 'APPROVED' ? 'Ở lại dọn kho' : null, createdAt: new Date(outAt),
        });
      }
      if (p.offSchedule) {
        requests += 1;
        await putRequest(i + 1, {
          userId: id.huy, attendanceId: oid(i + 21), type: 'UNSCHEDULED', minutes: 0, requestedCheckInAt: new Date(inAt), workDate: vnDay(inAt), requestedCheckOutAt: null,
          reason: 'Quán thiếu người, vào làm thay', status: 'APPROVED', reviewedBy: id.thinh, reviewedAt: new Date(inAt + 10 * MINUTE), reviewNote: null, createdAt: new Date(inAt),
        });
      }
      if (p.request) {
        requests += 1;
        await putRequest(i + 1, {
          userId: id.huy, attendanceId: oid(i + 21), type: 'CORRECTION', minutes: 0, requestedCheckOutAt: new Date(end),
          reason: 'Điện thoại hết pin nên quên chấm tan ca', status: 'PENDING', reviewedBy: null, reviewedAt: null, reviewNote: null,
          createdAt: new Date(end + 14 * HOUR),
        });
      }
    }

    // Đơn vào ca đột xuất còn chờ duyệt (hôm Huy không có ca)
    const askAt = midnight - (past.length + back) * DAY + 17 * HOUR;
    requests += 1;
    await putRequest(15, {
      userId: id.huy, attendanceId: oid(35), type: 'UNSCHEDULED', minutes: 0, requestedCheckInAt: new Date(askAt), workDate: vnDay(askAt), requestedCheckOutAt: null,
      reason: 'Khách đông, quản lý gọi vào phụ', status: 'PENDING', reviewedBy: null, reviewedAt: null, reviewNote: null, createdAt: new Date(askAt),
    });

    // Hôm nay (tính theo giờ chạy seed): 1 ca đang diễn ra, 1 ca sắp tới; 2 ngày sau có lịch
    const dayStart = now - 3 * HOUR;
    const dayEnd = now + 4 * HOUR;
    if (!staff) await putShift(9, { name: SHIFT_NAMES.day, start: dayStart, end: dayEnd, staffIds: [id.an] });
    if (!staff) await putShift(10, { name: SHIFT_NAMES.soon, start: now + 20 * MINUTE, end: now + 8 * HOUR, staffIds: [id.huy, id.an].filter(Boolean) });
    const tomorrow = vnDay(midnight + DAY);
    const busy = staff && (await Shift.exists({ _id: { $ne: oid(11) }, shiftDate: tomorrow, staffIds: id.huy }));
    if (!busy) await putShift(11, { name: SHIFT_NAMES.day, start: midnight + DAY + 9 * HOUR, end: midnight + DAY + 16 * HOUR, staffIds: [id.huy] });
    await putShift(12, { name: SHIFT_NAMES.soon, start: midnight + 2 * DAY + 16 * HOUR, end: midnight + 2 * DAY + 23 * HOUR, staffIds: [id.huy, id.an].filter(Boolean) });
    const today = { shift: 9, name: SHIFT_NAMES.day, start: dayStart, end: dayEnd };
    if (!staff) await putAttendance(31, { ...today, userId: id.an, inAt: dayStart, status: 'OPEN' });
    // Quản lý không có ca: 1 lượt đã xong hôm qua, hôm nay đang làm
    if (!staff) {
      const free = { userId: id.quan, label: 'Quản lý' };
      const y = midnight - DAY + 9 * HOUR;
      await putAttendance(32, { ...free, start: y, inAt: y, outAt: y + 8 * HOUR, status: 'CLOSED' });
      await putAttendance(33, { ...free, start: dayStart, inAt: dayStart, status: 'OPEN' });
    }

    return { 'ca làm việc': 12 - (staff ? 2 : 0) - (busy ? 1 : 0), 'lượt chấm công': past.length + (staff ? 0 : 3), 'đơn sửa công / tăng ca / đột xuất': requests };
  },

  async reset() {
    const [a, s, r] = await Promise.all([
      Attendance.deleteMany({ _id: { $in: ALL_IDS } }),
      Shift.deleteMany({ _id: { $in: ALL_IDS } }),
      AttendanceRequest.deleteMany({ _id: { $in: ALL_IDS } }),
    ]);
    return { 'lượt chấm công đã xoá': a.deletedCount, 'ca đã xoá': s.deletedCount, 'đơn đã xoá': r.deletedCount };
  },
};
