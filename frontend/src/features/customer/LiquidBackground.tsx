import loginBg from '../../assets/login-bg.jpg'

// Nền "liquid" của giao diện khách hàng: logo Điểm Hẹn mờ (như màn Đăng nhập) + các khối chất lỏng
// đỏ thẫm / tím than trôi và biến dạng chậm phía sau nội dung. Chỉ trang trí (aria-hidden).
// Style ở src/styles/customer-theme.css; prefers-reduced-motion → đứng yên.
export default function LiquidBackground() {
  return (
    <div aria-hidden="true" className="cust-liquid">
      <div className="cust-liquid-logo" style={{ backgroundImage: `url(${loginBg})` }} />
      <div className="cust-liquid-blobs">
        <div className="cust-blob cust-blob--1" />
        <div className="cust-blob cust-blob--2" />
        <div className="cust-blob cust-blob--3" />
        <div className="cust-blob cust-blob--4" />
      </div>
      <div className="cust-liquid-veil" />
    </div>
  )
}
