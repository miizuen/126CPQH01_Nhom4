Phần 2: Sơ đồ & Luồng nghiệp vụ của hệ thống ORGO

Dự án được thiết kế theo mô hình Sàn thương mại điện tử đa vai trò (4 Actors) kết hợp Cộng đồng kiến thức hữu cơ:

1. Bốn vai trò (RBAC – Phân quyền tại auth.middleware.js)
Khách hàng (USER): Mua sắm, quản lý giỏ hàng, đặt hàng, theo dõi đơn và đánh giá nông sản.
Nhà vườn / Người bán (SELLER): Đăng bán nông sản hữu cơ, xử lý đơn hàng, theo dõi doanh thu ví và gửi yêu cầu rút tiền.
Chuyên gia (EXPERT): Viết bài cẩm nang dinh dưỡng, công thức nấu ăn, mẹo chọn rau sạch và gắn link sản phẩm gợi ý.
Quản trị viên (ADMIN): Giám sát thống kê doanh thu toàn sàn, quản lý & phân quyền người dùng, theo dõi toàn bộ đơn hàng.
2. Năm luồng nghiệp vụ cốt lõi trong code
Luồng 1: Đăng ký, Xác thực OTP & Đăng nhập (auth.controller.js)
Người dùng đăng ký → mật khẩu được mã hóa bằng bcryptjs (User.js) → hệ thống sinh mã OTP lưu vào collection otps và gửi qua Gmail (mail.service.js).
Khi đăng nhập thành công → hệ thống cấp JWT kết hợp Express Session (lưu session vào MongoDB qua connect-mongo) để xác thực và phân quyền vào đúng giao diện của từng Actor.
Luồng 2: Mua sắm, Giỏ hàng & Thanh toán (cart.routes.js, checkout.routes.js)
Khách duyệt sản phẩm ở /shop (lọc theo danh mục, giá, đánh giá, chuẩn hữu cơ, tìm kiếm text) → xem chi tiết tại /products/:slug hoặc /shop/:slug.
Thêm vào giỏ (carts) → áp mã giảm giá (discountcodes, kiểm tra lượt dùng và đơn tối thiểu).
Vào /checkout: chọn/nhập địa chỉ giao hàng (shippingaddresses), chọn phương thức thanh toán (COD hoặc chuyển khoản).
Khi bấm Đặt hàng:
Hệ thống kiểm tra tồn kho (product.stock >= item.quantity) và trừ tồn kho ngay ($inc: { stock: -item.quantity }).
Tạo document mới trong orders với status: 'PENDING'.
Tăng usedCount của mã giảm giá, xóa giỏ hàng (carts), và gửi email xác nhận đơn hàng.
Luồng 3: Xử lý đơn hàng & Ví doanh thu Nhà vườn (seller.routes.js)
Seller xem đơn tại /seller/orders và cập nhật trạng thái tuần tự theo quy trình chặt chẽ:
PENDING
→
CONFIRMED
→
SHIPPING
→
DELIVERED
PENDING→CONFIRMED→SHIPPING→DELIVERED
Điểm nhấn nghiệp vụ tại bước DELIVERED:
Đơn hàng tự động chuyển paymentStatus = 'PAID'.
Hệ thống tính doanh thu nhà vườn = 90% tổng đơn (sàn giữ 10% phí nền tảng), cộng thẳng vào wallets.balance.
Ghi 1 bản ghi CREDIT vào transactionlogs để minh bạch dòng tiền.
Rút tiền (/seller/wallet/payout): Seller gửi yêu cầu rút tiền → tạo payoutrequests, đồng thời cộng số tiền đó vào wallets.lockedAmount (khóa tạm để tránh rút trùng) và ghi log LOCK trong transactionlogs.
Luồng 4: Đánh giá sản phẩm & Hồ sơ khách hàng (user.routes.js)
Khách hàng xem lịch sử đơn tại /user/orders, quản lý địa chỉ/thông tin/mật khẩu tại /user/profile, và viết đánh giá (reviews) cho nông sản đã mua.
Luồng 5: Kênh Chuyên gia & Quản trị sàn (expert.routes.js, admin.routes.js)
Expert: Tạo bài viết thuộc 4 chuyên mục (BLOG, RECIPE, FAQ, NEWS) lưu vào articles để hiển thị trên /blog, tăng tương tác và điều hướng người đọc về trang sản phẩm.
Admin: Truy cập /admin để xem tổng user, tổng sản phẩm, tổng đơn hàng, và tính tổng doanh thu các đơn DELIVERED bằng Order.aggregate(...) của MongoDB; đồng thời quản lý phân quyền user (/admin/users) và đơn hàng toàn sàn (/admin/orders).