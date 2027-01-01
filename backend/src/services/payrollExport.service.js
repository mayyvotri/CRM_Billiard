import ExcelJS from 'exceljs';
import { AuditLog } from '../models/AuditLog.js';
import { PayrollSheet } from '../models/PayrollSheet.js';
import mongoose from 'mongoose';
import { getPayrollBook } from './payroll.service.js';

// File Excel bảng lương (30/12/2026) theo đúng 2 mẫu Google Sheet của quán:
// trang đầu = "BẢNG CHỐT LƯƠNG THƯỞNG PHẠT", mỗi nhân viên 1 trang chi tiết (giờ làm bên trái, tăng ca bên phải).
// Giữ công thức để mở ra vẫn sửa số và tính lại được; result ghi sẵn cho phần mềm chỉ xem.

const fill = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const thin = { style: 'thin' };
const BORDER = { top: thin, left: thin, bottom: thin, right: thin };
const VND = '#,##0 [$đ-42A]';
const VND_DETAIL = '[$VND] #,##0;[$VND] -#,##0';
const RED = { argb: 'FFFF0000' };
const DAY_MS = 86_400_000;
const vnTimeOfDay = (iso) => ((Date.parse(iso) + 7 * 3_600_000) % DAY_MS) / DAY_MS; // giờ VN dạng phần của ngày

/** Tên trang: tối đa 31 ký tự, bỏ ký tự Excel cấm, không trùng (không phân biệt hoa thường). */
function sheetNames(rows, used) {
  return rows.map((r) => {
    const base = (r.fullName ?? 'Nhân viên').replace(/[\\/?*[\]:]/g, ' ').replace(/^'+|'+$/g, '').trim().slice(0, 26) || 'Nhân viên';
    let name = base;
    for (let i = 2; used.has(name.toLowerCase()); i += 1) name = `${base} (${i})`;
    used.add(name.toLowerCase());
    return name;
  });
}

function addTotalSheet(wb, title, payroll, names) {
  const ws = wb.addWorksheet(title, { views: [{ state: 'frozen', ySplit: 2, xSplit: 1 }] });
  [22, 18, 18, 16, 18, 16, 16, 18, 20, 36].forEach((w, i) => (ws.getColumn(i + 1).width = w));
  ws.mergeCells('A1:I1');
  const head = ws.getCell('A1');
  head.value = `BẢNG CHỐT LƯƠNG THƯỞNG PHẠT NHÂN VIÊN THÁNG ${Number(payroll.month.slice(5))}`;
  head.font = { name: 'Arial', size: 17, bold: true };
  head.alignment = { horizontal: 'center' };
  head.fill = fill('FF00FFFF');
  head.border = BORDER;
  ['TÊN NV', 'LƯƠNG', 'THƯỞNG', 'PHẠT', 'ÂM QUẦY/KHO', 'Giữ Áo', 'Trả Áo', 'ỨNG', 'THỰC NHẬN'].forEach((t, i) => {
    const c = ws.getCell(2, i + 1);
    Object.assign(c, { value: t, fill: fill('FFFFFF00'), font: { name: 'Arial' }, border: BORDER, alignment: { horizontal: i ? 'center' : 'left' } });
  });
  const KEYS = ['salary', 'bonus', 'penalty', 'shortage', 'shirtHold', 'shirtReturn', 'advance'];
  payroll.rows.forEach((r, i) => {
    const n = i + 3;
    const name = ws.getCell(n, 1);
    name.value = { text: r.fullName ?? 'Nhân viên', hyperlink: `#'${names[i].replace(/'/g, "''")}'!A1` }; // bấm tên mở trang chi tiết
    KEYS.forEach((k, j) => (ws.getCell(n, j + 2).value = r.pay[k] || (k === 'salary' ? 0 : null)));
    ws.getCell(n, 9).value = { formula: `(B${n}+C${n})-F${n}+G${n}-D${n}-E${n}-H${n}`, result: r.pay.net };
    ws.getCell(n, 10).value = r.entry.note || null;
    for (let c = 1; c <= 9; c += 1) Object.assign(ws.getCell(n, c), { font: { name: 'Arial' }, border: BORDER, ...(c > 1 ? { numFmt: VND } : {}) });
    ws.getCell(n, 10).font = { name: 'Arial' };
  });
  const last = payroll.rows.length + 2;
  const t = last + 1;
  Object.assign(ws.getCell(t, 1), { value: 'TỔNG', font: { name: 'Arial', size: 23, bold: true, color: RED }, alignment: { horizontal: 'center' }, border: BORDER });
  [...KEYS, 'net'].forEach((k, j) => {
    const L = String.fromCharCode(66 + j);
    const total = payroll.totals.pay[k];
    Object.assign(ws.getCell(t, j + 2), { value: last >= 3 ? { formula: `SUM(${L}3:${L}${last})`, result: total } : 0, numFmt: VND, border: BORDER, font: { name: 'Arial' } });
  });
}

function addStaffSheet(wb, name, row, detail) {
  const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 2 }] });
  [10, 9, 9, 15, 12, 18, 6, 10, 9, 9, 15, 12, 18].forEach((w, i) => (ws.getColumn(i + 1).width = w));
  ws.mergeCells('A1:G1');
  ws.mergeCells('H1:M1');
  ws.getCell('A1').value = `Tên nhân viên: ${row.fullName ?? 'Nhân viên'}`;
  ws.getCell('H1').value = 'Tăng Ca';
  for (const a of ['A1', 'H1']) Object.assign(ws.getCell(a), { font: { name: 'Calibri', size: 20 }, alignment: { horizontal: 'center' } });
  const HEAD = ['Ngày', 'Giờ vào', 'Giờ ra', 'Tổng giờ làm', 'Giá tiền/h', 'Tổng tiền'];
  for (const from of [1, 8]) {
    HEAD.forEach((t, i) => Object.assign(ws.getCell(2, from + i), { value: t, fill: fill('FFFFFF00'), font: { name: 'Calibri', bold: true, color: RED }, alignment: { horizontal: 'center' } }));
  }
  const { rows, total } = detail.table;
  const put = (n, from, day, p, dayRate) => {
    const col = (i) => ws.getCell(n, from + i);
    const [D, E] = [ws.getColumn(from + 3).letter, ws.getColumn(from + 4).letter];
    Object.assign(col(0), { value: `Ngày ${day}`, font: { name: 'Calibri', color: { argb: 'FFC55A11' } } });
    Object.assign(col(1), { value: p?.inAt ? vnTimeOfDay(p.inAt) : null, numFmt: 'h:mm' });
    Object.assign(col(2), { value: p?.outAt ? vnTimeOfDay(p.outAt) : null, numFmt: 'h:mm' });
    Object.assign(col(3), { value: (p?.minutes ?? 0) / 1440, numFmt: '[h]:mm' });
    Object.assign(col(4), { value: p?.rate ?? dayRate ?? null, numFmt: '#,##0' });
    Object.assign(col(5), { value: { formula: `ROUND(ROUND(${D}${n}*1440,0)*${E}${n}/60,0)`, result: p?.amount ?? 0 }, numFmt: VND_DETAIL, font: { name: 'Calibri', color: RED } });
  };
  rows.forEach((r, i) => {
    put(i + 3, 1, r.day, r.work, r.rate);
    put(i + 3, 8, r.day, r.overtime, r.overtimeRate);
  });
  const last = rows.length + 2;
  const t = last + 3;
  ws.getCell(t, 1).value = 'Tổng cộng';
  const sum = (L, result, numFmt, font) => Object.assign(ws.getCell(`${L}${t}`), { value: { formula: `SUM(${L}3:${L}${last})`, result }, numFmt, font: { name: 'Calibri', bold: true, ...font } });
  sum('D', total.workMinutes / 1440, '[h]:mm');
  sum('F', total.workAmount, VND_DETAIL, { color: RED });
  sum('K', total.overtimeMinutes / 1440, '[h]:mm');
  sum('M', total.overtimeAmount, VND_DETAIL, { color: RED });
}

/** GET /payroll/export?month=: 1 file, trang tổng + mỗi nhân viên 1 trang. */
export async function exportPayroll(query, { actor, requestId }, now = new Date()) {
  const { payroll, details } = await getPayrollBook(query, now, actor);
  const wb = new ExcelJS.Workbook();
  const title = `Lương Tháng ${Number(payroll.month.slice(5))} ${payroll.month.slice(0, 4)}`;
  const names = sheetNames(payroll.rows, new Set([title.toLowerCase(), 'history']));
  addTotalSheet(wb, title, payroll, names);
  payroll.rows.forEach((r, i) => addStaffSheet(wb, names[i], r, details[r.id]));
  const sheet = await PayrollSheet.findOne({ month: payroll.month }, { _id: 1 }).lean();
  await AuditLog.create({
    actorId: actor.id, action: 'PAYROLL_EXPORT', entityType: 'PayrollSheet', entityId: sheet?._id ?? new mongoose.Types.ObjectId(actor.id),
    before: null, after: { month: payroll.month, staff: payroll.rows.length }, requestId: requestId ?? null,
  });
  return {
    filename: `bang-luong-${payroll.month}.xlsx`,
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from(await wb.xlsx.writeBuffer()),
  };
}
