import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import UpdatePrompt from './components/UpdatePrompt'
import { initInstallPrompt } from './pwa/installPrompt'

// Giữ sự kiện "cài ứng dụng" ngay từ lúc mở trang (trình duyệt bắn trước khi đăng nhập)
initInstallPrompt()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    {/* PWA: báo có phiên bản mới */}
    <UpdatePrompt />
  </StrictMode>,
)
