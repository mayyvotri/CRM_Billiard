import { apiRequest } from './client'
import type { MyCustomer } from './me'

// Hồ sơ cá nhân (UC-07, docs-api/profile.yaml): mọi vai trò
export type Profile = {
  id: string
  email: string | null // nhân viên có thể không có email
  fullName: string
  phone: string | null
  address: string | null
  avatarUrl: string | null
  role: 'CUSTOMER' | 'STAFF' | 'BOSS' | 'ADMIN'
  hasPassword: boolean
  googleLinked: boolean
  createdAt: string
  store: { id: string; code: string; name: string; address: string | null; phone: string | null; logoUrl: string | null } | null
  staff: { employeeCode: string; position: string | null } | null
  customer: MyCustomer | null // thẻ hội viên ở quán đang chọn (khách)
}

// GET /me/profile
export async function getProfile(signal?: AbortSignal) {
  return (await apiRequest<Profile>('/me/profile', { signal })).body.data
}

// PATCH /me/profile: họ tên / địa chỉ. Lỗi: 400 VALIDATION_ERROR (details[].field: body.fullName / body.address)
export async function updateProfile(input: { fullName?: string; address?: string | null }) {
  const { body } = await apiRequest<Profile, { changedFields: string[] }>('/me/profile', { method: 'PATCH', body: input })
  return { profile: body.data, changedFields: body.meta?.changedFields ?? [] }
}

// POST /me/profile/phone/request: gửi mã 6 số về email. Lỗi: 400, 409 DUPLICATE (PHONE_TAKEN), 429 RATE_LIMITED (retryAfter)
export async function requestPhoneChange(phone: string) {
  return (await apiRequest<{ email: string; phone: string; codeExpiresAt: string; codeExpiresIn: number }>('/me/profile/phone/request', { method: 'POST', body: { phone } })).body.data
}

// POST /me/profile/phone: khách chưa có SĐT (tạo bằng Google) cập nhật lần đầu, không cần mã – bắt buộc trước khi vào app.
// Lỗi: 400 VALIDATION_ERROR, 409 DUPLICATE (PHONE_TAKEN) | INVALID_STATE (PHONE_ALREADY_SET), 403 không phải khách
export async function setInitialPhone(phone: string) {
  return (await apiRequest<Profile>('/me/profile/phone', { method: 'POST', body: { phone } })).body.data
}

// POST /me/profile/phone/verify. Lỗi: 400 (mã sai: remainingAttempts / hết hạn), 409, 429
export async function verifyPhoneChange(phone: string, code: string) {
  return (await apiRequest<Profile>('/me/profile/phone/verify', { method: 'POST', body: { phone, code } })).body.data
}

// Ảnh đại diện (mọi vai trò): PUT /me/profile/avatar { dataUrl } · DELETE gỡ ảnh. Ảnh cũ bị xoá trên Cloudinary.
export async function setAvatar(dataUrl: string | null) {
  const p = (await apiRequest<Profile>('/me/profile/avatar', dataUrl ? { method: 'PUT', body: { dataUrl } } : { method: 'DELETE' })).body.data
  avatars.clear()
  return p
}

// Ảnh của người khác (GET /me/store/avatars?ids=): gom mọi id cần trong cùng 1 lượt vẽ thành 1 lần gọi, nhớ 1 phút.
// Lỗi thì bỏ qua: màn hình hiện chữ cái đầu của tên.
const AVATAR_TTL_MS = 60_000
const avatars = new Map<string, { url: string | null; at: number }>()
const waiting = new Set<string>()
const avatarListeners = new Set<() => void>()
export const avatarOf = (id: string | null | undefined) => (id ? (avatars.get(id)?.url ?? null) : null)
export function onAvatars(fn: () => void) {
  avatarListeners.add(fn)
  return () => void avatarListeners.delete(fn)
}
export function needAvatar(id: string | null | undefined) {
  if (!id || !/^[a-f\d]{24}$/i.test(id) || waiting.has(id) || Date.now() - (avatars.get(id)?.at ?? 0) < AVATAR_TTL_MS) return
  waiting.add(id)
  if (waiting.size === 1) queueMicrotask(loadAvatars)
}
function loadAvatars() {
  const all = [...waiting]
  waiting.clear()
  for (let i = 0; i < all.length; i += 100) {
    const ids = all.slice(i, i + 100)
    ids.forEach((id) => avatars.set(id, { url: avatarOf(id), at: Date.now() }))
    apiRequest<Record<string, string>>(`/me/store/avatars?ids=${ids.join(',')}`)
      .then(({ body }) => {
        ids.forEach((id) => avatars.set(id, { url: body.data[id] ?? null, at: Date.now() }))
        avatarListeners.forEach((fn) => fn())
      })
      .catch(() => {})
  }
}
// PATCH /me/store: chủ quán sửa tên (2–100 ký tự) / địa chỉ (≤ 200, null = xoá) / SĐT quán (di động hoặc số bàn). meta.changed = có đổi thật
export async function updateMyStore(input: { name?: string; address?: string | null; phone?: string | null }) {
  const { body } = await apiRequest<Profile, { changed: boolean }>('/me/store', { method: 'PATCH', body: input })
  return { profile: body.data, changed: body.meta?.changed ?? true }
}
// Logo quán (chủ quán): PUT /me/store/logo { dataUrl } · DELETE gỡ logo
export async function setStoreLogo(dataUrl: string | null) {
  return (await apiRequest<Profile>('/me/store/logo', dataUrl ? { method: 'PUT', body: { dataUrl } } : { method: 'DELETE' })).body.data
}

export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp']
export const IMAGE_MAX_BYTES = 2 * 1024 * 1024 // mức backend nhận, tính sau khi đã thu nhỏ
const SOURCE_MAX_BYTES = 30 * 1024 * 1024 // ảnh gốc người dùng chọn
const KEEP_BYTES = 500 * 1024 // ảnh nhẹ sẵn thì gửi nguyên
const MAX_SIDE = 1024 // px cạnh dài: dư nét cho ảnh đại diện / logo

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('Không đọc được tệp ảnh'))
    reader.readAsDataURL(file)
  })
}

/** Thu nhỏ ảnh về cạnh dài tối đa MAX_SIDE. Ảnh PNG / WEBP giữ nền trong suốt nếu không quá nặng, còn lại xuất JPEG. */
async function shrinkImage(file: File): Promise<string> {
  const url = URL.createObjectURL(file)
  try {
    const img = new Image()
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('Không đọc được tệp ảnh'))
      img.src = url
    })
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Trình duyệt không xử lý được ảnh này')
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    if (file.type !== 'image/jpeg') {
      const out = canvas.toDataURL('image/webp', 0.85) // máy không hỗ trợ WEBP sẽ trả về PNG
      if (out.length * 0.75 <= IMAGE_MAX_BYTES) return out
      ctx.globalCompositeOperation = 'destination-over' // JPEG không có nền trong suốt → lót nền trắng
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }
    return canvas.toDataURL('image/jpeg', 0.85)
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** Kiểm tra ảnh, tự thu nhỏ ảnh nặng (ảnh chụp điện thoại 5–15MB) rồi trả data URL base64. Sai → ném Error có câu báo tiếng Việt. */
export async function readImageFile(file: File): Promise<string> {
  if (!IMAGE_TYPES.includes(file.type)) throw new Error('Chỉ nhận ảnh JPG, PNG hoặc WEBP')
  if (file.size > SOURCE_MAX_BYTES) throw new Error('Ảnh tối đa 30MB')
  return file.size <= KEEP_BYTES ? readAsDataUrl(file) : shrinkImage(file)
}

// Logo / tên quán vừa đổi (Hồ sơ cá nhân của chủ quán) → khung quản trị tải lại thương hiệu quán ở góc trái
const STORE_BRAND_EVENT = 'store-brand-changed'
export const emitStoreBrandChanged = () => window.dispatchEvent(new Event(STORE_BRAND_EVENT))
export function onStoreBrandChanged(fn: () => void) {
  window.addEventListener(STORE_BRAND_EVENT, fn)
  return () => window.removeEventListener(STORE_BRAND_EVENT, fn)
}
