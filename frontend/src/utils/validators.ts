// Kiểm tra dữ liệu phía client, khớp ràng buộc trong docs-api/*.yaml (backend vẫn kiểm tra lại)

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// SĐT Việt Nam: 0xxxxxxxxx, +84xxxxxxxxx, 84xxxxxxxxx; cho phép dấu cách/chấm/gạch
export const isVnPhone = (value: string) => /^(0|\+?84)\d{9}$/.test(value.replace(/[\s.-]/g, ''))

// RegisterRequest.password: 8–72 ký tự, ký tự đầu in hoa, ≥1 chữ số, ≥1 ký tự đặc biệt
export const PASSWORD_RULES = [
  { id: 'length', label: 'Tối thiểu 8 ký tự', test: (p: string) => p.length >= 8 && p.length <= 72 },
  { id: 'upper', label: 'Ký tự đầu tiên là chữ in hoa', test: (p: string) => /^[A-Z]/.test(p) },
  { id: 'digit', label: 'Có ít nhất 1 chữ số', test: (p: string) => /\d/.test(p) },
  { id: 'special', label: 'Có ít nhất 1 ký tự đặc biệt (!@#...)', test: (p: string) => /[^A-Za-z0-9]/.test(p) },
] as const
