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
//   - Huy: 10 ngày công đã qua (đúng giờ / trễ / về sớm / quên tan ca có đơn sửa công chờ duyệt / quên tan ca chưa gửi đơn /
//     tăng ca chờ duyệt / tăng ca đã duyệt / vào ca đột xuất đã duyệt) + ca hôm nay bắt đầu sau 20 phút → thử được nút chấm công, + ca 2 ngày tới.
//   - Giao ca: hôm gần nhất An vào thay Huy lúc hết ca, Huy ở lại thêm có lý do (tăng ca chờ duyệt)
//   - Bỏ ca: 2 lần của Huy (1 chờ cuối tháng đánh giá, 1 đã phạt 50.000đ)
//   - Ca khuya tới hết khách: 1 ca chờ quản lý duyệt giờ ra (Huy đã bấm tan ca, An quên bấm), 1 ca đã duyệt 02:30 (Huy bấm 03:00, quản lý sửa lại)
//   - Làm 2 ca trong ngày: 1 ngày của Huy (Tối 16:00 + Ca 21h), tách ở 21:00, ca sau tính mức tăng ca
//   - Hôm nay: An (trong ca) và Quân (quản lý) đang làm, Huy chưa tới giờ.
//   - Tài khoản thật (--staff): bỏ ngày hôm qua và ca hôm nay để không chồng ca thật; ca đang làm do module tasks tạo.
//   - Duyệt công: 1 đơn sửa công + 1 tăng ca + 1 vào ca đột xuất đang chờ; 1 tăng ca + 1 vào ca đột xuất đã duyệt.
const oid = (n) => new mongoose.Types.ObjectId(`d3a0a77e0000${String(n).padStart(12, '0')}`);
const VN = 7 * HOUR;
const vnDay = (t) => new Date(t + VN).toISOString().slice(0, 10);
const SHIFT_NAMES = { day: `${DEMO_PREFIX}Ca ngày`, soon: `${DEMO_PREFIX}Ca tối` };
const ALL_IDS = Array.from({ length: 50 }, (_, i) => oid(i + 1));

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
    const putAttendance = (n, { userId, shift, name, start, end, inAt, outAt = null, late = 0, early = 0, status, overtime = 0, flags = [], worked, label, walkout, relief, fix }) =>
      Attendance.findOneAndUpdate(
        { _id: oid(n) },
        {
          $set: {
            userId, workDate: vnDay(start), shiftId: shift ? oid(shift) : null, shiftName: shift ? name : (label ?? null),
            plannedStartAt: shift ? new Date(start) : null, plannedEndAt: shift ? new Date(end) : null,
            checkInAt: new Date(inAt), checkOutAt: outAt ? new Date(outAt) : null, lateMinutes: late, earlyMinutes: early,
            workedMinutes: worked ?? (status === 'CLOSED' ? Math.floor((outAt - inAt) / MINUTE) : 0), overtimeMinutes: overtime, flags, status, ...(walkout && { walkout }), ...(relief && { relief }), ...(fix && { fix }),
          },
          ...(walkout && relief && fix ? {} : { $unset: { ...(walkout ? {} : { walkout: 1 }), ...(relief ? {} : { relief: 1 }), ...(fix ? {} : { fix: 1 }) } }),
        },
        UPSERT,
      );
    const putRequest = (n, body) => AttendanceRequest.findOneAndUpdate({ _id: oid(n) }, { $set: body }, UPSERT);

    // Các ngày đã qua của Huy: 16:00–23:00 giờ VN
    const midnight = Math.floor((now + VN) / DAY) * DAY - VN;
    // fixed: quản lý đã sửa giờ từ bảng lương
    // soonIn: vào ca sớm mấy phút, không thay ai, chờ quản lý duyệt
    // missing: quên tan ca (request = đã gửi đơn sửa công) · ot: tăng ca (phút về muộn ngoài khung ca + 15 phút)
    const past = [{ ot: 50, otStatus: 'PENDING' }, { late: 12 }, { missing: true, request: true }, { early: 25, soonIn: 60 }, { missing: true }, { offSchedule: true }, { late: 35, fixed: true }, { ot: 30, otStatus: 'APPROVED' }, { walkout: { penalty: null } }, { walkout: { penalty: 50000 } }];
    const back = staff ? 2 : 1; // ngày công gần nhất cách hôm nay mấy ngày
    let requests = 0;
    for (const [i, p] of past.entries()) {
      const shiftNo = i < 8 ? i + 1 : i + 5; // 9–12 dành cho ca hôm nay và sắp tới
      const start = midnight - (i + back) * DAY + 16 * HOUR;
      const end = start + 7 * HOUR;
      await putShift(shiftNo, { name: SHIFT_NAMES.soon, start, end, staffIds: (p.offSchedule ? [id.an] : [id.huy, id.an]).filter(Boolean), status: 'CLOSED' });
      const inAt = start + ((p.late ?? 0) - (p.soonIn ?? 0)) * MINUTE;
      const outAt = p.missing ? null : p.walkout ? start + 3 * HOUR : p.ot ? end + (15 + p.ot) * MINUTE : end - (p.early ?? 0) * MINUTE;
      const paid = p.ot ? Math.floor((end + 15 * MINUTE - inAt) / MINUTE) : undefined;
      await putAttendance(i + 21, {
        userId: id.huy, shift: p.offSchedule ? null : shiftNo, name: SHIFT_NAMES.soon, start, end, inAt,
        outAt, late: p.late ?? 0, early: p.walkout ? 240 : (p.early ?? 0), status: p.missing ? 'MISSING_OUT' : 'CLOSED',
        overtime: p.ot ?? 0, worked: p.ot ? paid + (p.otStatus === 'APPROVED' ? p.ot : 0) : p.soonIn ? Math.floor((outAt - start) / MINUTE) : undefined,
        walkout: p.walkout && {
          reason: 'Bỏ ra ngoài không báo, gọi không nghe máy', from: 'OPEN', markedBy: id.thinh, markedAt: new Date(outAt + HOUR), note: '',
          penalty: p.walkout.penalty, reviewedBy: p.walkout.penalty == null ? null : id.thinh, reviewedAt: p.walkout.penalty == null ? null : new Date(outAt + HOUR),
        },
        // Giao ca: An vào thay đúng giờ hết ca, Huy ở lại thêm vì khách đông
        relief: i === 0 && id.an ? { userId: id.an, attendanceId: oid(36), at: new Date(end) } : undefined,
        fix: p.fixed && { reason: 'Điện thoại hết pin, vào muộn hơn giờ đã chấm', by: id.thinh, at: new Date(end + HOUR), added: false },
        flags: p.soonIn ? ['EARLY_PENDING'] : p.fixed ? ['CORRECTED'] : p.walkout ? ['WALKOUT'] : p.offSchedule ? ['UNSCHEDULED'] : p.ot ? [p.otStatus === 'APPROVED' ? 'OVERTIME_APPROVED' : 'OVERTIME_PENDING'] : [],
      });
      if (p.ot) {
        requests += 1;
        await putRequest(i + 1, {
          userId: id.huy, attendanceId: oid(i + 21), type: 'OVERTIME', minutes: p.ot, reason: 'Khách đông, ở lại phụ', requestedCheckOutAt: null,
          status: p.otStatus, reviewedBy: p.otStatus === 'APPROVED' ? id.thinh : null, reviewedAt: p.otStatus === 'APPROVED' ? new Date(outAt + HOUR) : null,
          reviewNote: p.otStatus === 'APPROVED' ? 'Ở lại dọn kho' : null, createdAt: new Date(outAt),
        });
      }
      if (p.soonIn) {
        requests += 1;
        await putRequest(i + 1, {
          userId: id.huy, attendanceId: oid(i + 21), type: 'EARLY', waiting: 'MANAGER', minutes: p.soonIn, requestedCheckInAt: new Date(inAt), workDate: vnDay(start), requestedCheckOutAt: null,
          reason: 'Quản lý nhờ vào sớm vì khách đông', status: 'PENDING', reviewedBy: null, reviewedAt: null, reviewNote: null, createdAt: new Date(inAt),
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

    // Lượt của An vào thay Huy (ngày công gần nhất)
    if (id.an) {
      const start = midnight - back * DAY + 23 * HOUR;
      await putShift(15, { name: `${DEMO_PREFIX}Ca khuya`, start, end: start + HOUR, staffIds: [id.an], status: 'CLOSED' });
      await putAttendance(36, { userId: id.an, shift: 15, name: `${DEMO_PREFIX}Ca khuya`, start, end: start + HOUR, inAt: start, outAt: start + HOUR, status: 'CLOSED' });
    }

    // Ca khuya tới hết khách: chờ duyệt giờ ra và đã duyệt
    if (id.an) {
      for (const [k, closed] of [false, true].entries()) {
        const start = midnight - (past.length + back + 1 + k) * DAY + 22 * HOUR;
        const closeAt = new Date(start + 4.5 * HOUR);
        const name = `${DEMO_PREFIX}Ca khuya`;
        await putShift(16 + k, { name, start, end: null, staffIds: [id.huy, id.an], status: 'CLOSED' });
        await Shift.updateOne({ _id: oid(16 + k) }, {
          $set: { untilClose: true, plannedEndAt: null, endAt: null, ...(closed && { closing: { at: closeAt, by: id.thinh, setAt: new Date(start + 11 * HOUR) } }) },
          ...(closed ? {} : { $unset: { closing: 1 } }),
        });
        const line = { shift: 16 + k, name, start, end: null, inAt: start };
        await putAttendance(37 + 2 * k, { ...line, userId: id.huy, outAt: closed ? closeAt.getTime() : start + 5 * HOUR, status: 'CLOSED', worked: closed ? 270 : 0, flags: closed ? [] : ['CLOSE_PENDING'] });
        await putAttendance(38 + 2 * k, { ...line, userId: id.an, outAt: closed ? closeAt.getTime() : null, status: closed ? 'CLOSED' : 'MISSING_OUT' });
        await Attendance.updateMany({ _id: { $in: [oid(37 + 2 * k), oid(38 + 2 * k)] } }, { $set: { plannedEndAt: null, closeAt: closed ? closeAt : null, closeBy: closed ? id.thinh : null, pressedOutAt: null } });
        if (closed) await Attendance.updateOne({ _id: oid(37 + 2 * k) }, { $set: { pressedOutAt: new Date(start + 5 * HOUR) } });
      }
    }

    // Làm 2 ca trong ngày: vào ca 1 lần, tự tách ở 21:00 (ca sau tính mức tăng ca)
    {
      const start = midnight - (past.length + back + 3) * DAY + 16 * HOUR;
      const cut = start + 5 * HOUR;
      const late = `${DEMO_PREFIX}Ca 21h`;
      await putShift(18, { name: SHIFT_NAMES.soon, start, end: start + 7 * HOUR, staffIds: [id.huy], status: 'CLOSED' });
      await putShift(19, { name: late, start: cut, end: cut + 5 * HOUR, staffIds: [id.huy], status: 'CLOSED' });
      await putAttendance(41, { userId: id.huy, shift: 18, name: SHIFT_NAMES.soon, start, end: start + 7 * HOUR, inAt: start, outAt: cut, status: 'CLOSED' });
      await Attendance.updateOne({ _id: oid(41) }, { $set: { continuedAt: new Date(cut) } });
      await putAttendance(42, { userId: id.huy, shift: 19, name: late, start: cut, end: cut + 5 * HOUR, inAt: cut, outAt: cut + 5 * HOUR, status: 'CLOSED' });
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

    return { 'ca làm việc': 16 + (id.an ? 3 : 0) - (staff ? 2 : 0) - (busy ? 1 : 0), 'lượt chấm công': past.length + 2 + (id.an ? 5 : 0) + (staff ? 0 : 3), 'đơn sửa công / tăng ca / đột xuất': requests };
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
