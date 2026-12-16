# Port Traffic Intelligence – Frontend

Giao diện web (HTML + JS thuần + Leaflet) cho ứng dụng phân tích giao thông tàu luồng
Cái Mép – Thị Vải. Bối cảnh dự án: xem [CLAUDE.md](CLAUDE.md).

Backend, database và Docker Compose nằm ở repo
[`marine-traffic-backend`](https://github.com/portlogisticslab-quynm/marine-traffic-backend).

## Nguyên tắc

- Frontend chỉ gọi API của backend (`/api/v1/...`), không gọi trực tiếp nhà cung cấp AIS và
  không chứa API key.
- Thời gian nhận từ backend ở UTC, hiển thị theo Asia/Ho_Chi_Minh; mọi cảnh báo hiện tuổi dữ liệu.

## Cấu trúc

```
playback.html            màn hình phát lại hành trình tàu (giai đoạn 2)
css/playback.css
js/config.js             địa chỉ API backend, hàm gọi API
js/playback-core.js      hàm thuần (nội suy, màu, giờ VN) – có unit test
js/playback.js           bản đồ Leaflet + lớp canvas vẽ tàu, thanh thời gian
tests/                   unit test (node --test)
```

## Chạy thử trên máy

1. Chạy backend (repo `marine-traffic-backend`): `docker compose up -d`, API ở `http://localhost:8000`.
   Backend mặc định cho phép trình duyệt gọi từ `http://localhost:8080` (biến `CORS_ORIGINS`).
2. Phục vụ thư mục này bằng một web server tĩnh bất kỳ, ví dụ:

   ```powershell
   cd C:\Users\PC\projects\marine-traffic-frontend
   python -m http.server 8080
   ```

3. Mở `http://localhost:8080/playback.html`. Trang dùng ES module nên không mở trực tiếp bằng
   `file://` được.

Đổi địa chỉ API: thêm `?api=https://api.example.vn` vào URL (được nhớ trong trình duyệt; `?api=`
rỗng để xóa).

## Màn hình phát lại (`playback.html`)

- Chọn ngày (giờ Việt Nam) và khoảng giờ → **Tải dữ liệu**. Ngày mặc định là ngày của bản tin
  AIS mới nhất trong database.
- Thanh thời gian, nút phát/tạm dừng (phím cách), tốc độ 1×, 2×, 5×, 10×, 30×, 60×.
- Tàu là mũi tên xoay theo heading (không có thì theo COG), màu theo loại tàu, dài theo chiều dài
  tàu khi phóng to (khi thu nhỏ: kích thước tượng trưng, tàu dài vẫn to hơn). Vệt 10 phút phía sau.
  Tàu mờ đi khi bản tin gần nhất cũ hơn 60 s; không nội suy qua khoảng trống > 10 phút.
- Nhấp vào tàu: tên, MMSI/IMO, loại, kích thước, SOG, hướng, giờ bản tin gần nhất và tuổi dữ liệu.
- Lớp bản đồ: nền OpenStreetMap, đường tim, hành lang và các đoạn luồng, gate, khu neo/bến.
- Danh sách transit trong khoảng giờ (chiều, chất lượng); nhấp để nhảy tới lúc tàu vào luồng.
- Dữ liệu được backend giảm mẫu theo độ phóng (`/api/v1/ais/history?zoom=`); khi phóng to hoặc
  kéo ra ngoài vùng đã tải, trang tự tải lại với độ chi tiết phù hợp.

## Kiểm thử

```bash
node --test
```
