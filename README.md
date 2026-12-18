# ORGO Organic

Ứng dụng bán thực phẩm hữu cơ dùng Node.js, Express, EJS và MongoDB.

## Chạy trên Windows

Khởi động MongoDB, mở PowerShell ở thư mục chứa `package.json` và chạy:

```powershell
npm.cmd ci --include=dev
Copy-Item .env.example .env
```

Chỉ sao chép khi chưa có `.env`. Trong `.env`, kiểm tra `MONGODB_URI` và đặt hai chuỗi bí mật riêng cho `JWT_SECRET` và `SESSION_SECRET`. Sau đó chạy:

```powershell
npm.cmd run dev
```

Mở [http://localhost:3000](http://localhost:3000). Nếu đổi cổng, cập nhật cả `APP_URL`. Điền các biến `MAIL_*` để gửi OTP, email đặt lại mật khẩu và xác nhận đơn hàng. Điền các biến `PAYMENT_BANK_*` để hiển thị lựa chọn chuyển khoản thủ công.

Nếu gặp `EADDRINUSE`, kiểm tra xem ORGO đã chạy ở cửa sổ terminal khác chưa. Bạn có thể mở phiên đang chạy hoặc nhấn `Ctrl+C` trong terminal của phiên đó trước khi chạy lại. Nếu cổng do ứng dụng khác sử dụng, đổi `PORT` và `APP_URL` trong `.env`, rồi khởi động lại ORGO.

### Gửi email khôi phục qua Gmail

Trong `.env`, đặt `MAIL_HOST=smtp.gmail.com`, `MAIL_PORT=587` và dùng cùng một địa chỉ Gmail gửi thư cho `MAIL_USER` và `MAIL_FROM`. Điền mật khẩu ứng dụng Google vào `MAIL_PASS`. Địa chỉ email dùng để đăng nhập ORGO là địa chỉ người nhận và được nhập trên màn hình quên mật khẩu. Sau khi lưu cấu hình, khởi động lại `npm.cmd run dev`. [Hướng dẫn mật khẩu ứng dụng của Google](https://support.google.com/accounts/answer/185833)

`npm.cmd run seed` nạp tài khoản, sản phẩm và bài viết mẫu. Lệnh này xóa dữ liệu ở nhiều bộ sưu tập, vì vậy hãy đặt `MONGODB_URI` trỏ đến cơ sở dữ liệu thử nghiệm trống trước khi chạy.
