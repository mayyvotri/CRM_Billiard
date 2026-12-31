import { useLayoutEffect, useRef } from 'react'
import { glassScene } from '../../components/glassScene'

// Nền phòng bida + kính lỏng + gợn nước, dùng chung cho mọi vai trò. Chỉ trang trí (aria-hidden).
export default function LiquidBackground() {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    box.current?.append(glassScene())
  }, [])
  return <div ref={box} aria-hidden="true" className="g31-back" />
}
