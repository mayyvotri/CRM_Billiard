// Chính sách điểm dùng chung (đặc tả §15, ghi chú F-11).
// Quyết định của người dùng: toàn bộ số dư hết hạn nếu khách không có giao dịch điểm nào
// trong POINT_EXPIRY_DAYS ngày kể từ giao dịch gần nhất.
// TODO(UC-67): chuyển sang Cấu hình hệ thống để Boss chỉnh được.

// Số ngày không phát sinh giao dịch điểm thì số dư hết hạn
export const POINT_EXPIRY_DAYS = 365;

// Còn ≤ số ngày này tới hạn thì cảnh báo "sắp hết hạn" trên Ví điểm
export const POINT_EXPIRY_WARNING_DAYS = 30;
