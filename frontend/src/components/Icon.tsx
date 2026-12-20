// Icon Material Symbols như trong HTML của Stitch: <span class="material-symbols-outlined">person</span>
// Chỉ để trang trí → aria-hidden, test không truy vấn theo icon.
// Cỡ chữ đặt bằng inline style (`size`): CSS của Google Fonts đặt cứng `font-size: 24px` cho
// .material-symbols-outlined và không nằm trong @layer, nên sẽ đè class Tailwind v4 (text-[20px]...).
type Props = { name: string; size?: number; className?: string; filled?: boolean }

export function Icon({ name, size = 24, className = '', filled = false }: Props) {
  return (
    <span
      aria-hidden="true"
      className={`material-symbols-outlined shrink-0 select-none ${className}`}
      style={{ fontSize: size, ...(filled ? { fontVariationSettings: "'FILL' 1" } : {}) }}
    >
      {name}
    </span>
  )
}
