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
index.html               trang chính (giai đoạn 6): 4 tab Bản đồ trực tiếp · Rủi ro va chạm · Phân tích giao thông · Năng lực luồng
css/live.css, js/live.js bản đồ trực tiếp (WebSocket + đồng bộ lại REST), danh sách cảnh báo, bộ lọc, đăng nhập
js/live-core.js          hàm thuần của bản đồ trực tiếp (tuổi dữ liệu, bộ lọc, gộp delta, kiểm tra seq) – có unit test
playback.html            màn hình phát lại hành trình tàu (giai đoạn 2)
review.html              ghi nhãn chuyên gia cho tình huống gặp tàu (giai đoạn 3)
analytics.html           dashboard giao thông và năng lực luồng (giai đoạn 4, Plotly)
capacity.html            mô phỏng năng lực luồng: chạy kịch bản, kết quả, đường biên an toàn – năng lực (giai đoạn 5)
css/playback.css, css/review.css, css/analytics.css, css/capacity.css
js/config.js             địa chỉ API backend, hàm gọi API
js/playback-core.js      hàm thuần (nội suy, màu, giờ VN) – có unit test
js/playback.js           bản đồ Leaflet + lớp canvas vẽ tàu, thanh thời gian
js/review-core.js        hàm thuần của trang ghi nhãn (biểu đồ, bộ lọc, định dạng) – có unit test
js/review.js             phát lại một encounter, biểu đồ DCPA/D_meet, form gắn nhãn
js/analytics-core.js     hàm thuần của dashboard (khung thời gian VN, CSV, chuỗi dữ liệu) – có unit test
js/analytics.js          gọi API /traffic/* và /tide/windows, vẽ biểu đồ Plotly, xuất CSV/Excel
js/capacity-core.js      hàm thuần của trang mô phỏng (KTC, đường biên, nhóm kịch bản) – có unit test
js/capacity.js           gọi API /capacity/*, chạy mô phỏng nền và theo dõi tiến độ, vẽ đường biên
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

3. Mở `http://localhost:8080/` (trang chính, bản đồ trực tiếp), `http://localhost:8080/playback.html` (phát lại) hoặc
   `http://localhost:8080/review.html?date=2026-12-14` (ghi nhãn tình huống gặp tàu), hoặc
   `http://localhost:8080/analytics.html?date=2026-11-01&days=30` (dashboard giao thông).
   Trang dùng ES module nên không mở trực tiếp bằng `file://` được.

Đổi địa chỉ API: thêm `?api=https://api.example.vn` vào URL (được nhớ trong trình duyệt; `?api=`
rỗng để xóa).

## Trang chính – bản đồ trực tiếp (`index.html`)

- Banner cố định: "Công cụ hỗ trợ phân tích – không thay thế VTS", trạng thái trạm thu (bản
  tin/phút, tuổi bản tin cuối), chấm kết nối (xanh = trực tiếp, vàng = đang kết nối, đỏ = mất
  kết nối, tự nối lại sau 1, 2, 4 … tối đa 30 s).
- Tàu vẽ theo heading (không có thì COG, không có cả hai thì hình tròn), màu theo loại, mờ dần
  theo tuổi dữ liệu; > 3 phút màu xám; > 10 phút ẩn (bật "Hiện tàu mất tín hiệu" để thấy, gạch
  chéo). Ngưỡng do backend gửi (`live.stale_after_s`, `live.hide_after_s`).
- Cặp tàu cảnh báo: đường nối hai tàu, nhãn `D_meet … · t_meet m:ss`, màu theo mức (cao đỏ,
  trung bình cam). Nhãn luôn hiện khi phóng to ≥ 14 hoặc ≤ 12 cảnh báo, còn lại di chuột/chạm
  để xem. Danh sách bên phải (điện thoại/iPad dọc: nút "Cảnh báo" mở bảng trượt từ dưới lên),
  nhấp để phóng tới cặp tàu; mỗi cảnh báo hiện tuổi dữ liệu.
- Bộ lọc: loại tàu, chiều dài, đoạn luồng, mức rủi ro, chỉ hiện tàu đang có cảnh báo.
- Tab "Rủi ro va chạm": bảng cảnh báo đang mở và đã đóng (1–24 giờ), so sánh route-aware và std.
  Tab 3–4 nhúng `analytics.html` và `capacity.html`.
- Đăng nhập (nút góc phải): token lưu trong trình duyệt, các trang khác dùng chung. Khách = vai
  trò Viewer (chỉ bản đồ, có thể trễ N phút theo hợp đồng dữ liệu); cảnh báo và tab 2–4 cần
  Researcher trở lên.
- Giao thức: mở WebSocket `/api/v1/ws/live`, nhận `hello` rồi gọi `GET /api/v1/ais/live?bbox=…`
  và `GET /api/v1/collision/current` để đồng bộ; sau đó áp dụng `delta`. Mỗi message có `seq`
  tăng 1; thấy lệch seq hoặc mất kết nối thì đồng bộ lại bằng REST.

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

## Trang ghi nhãn chuyên gia (`review.html`)

- Lọc tình huống gặp tàu theo ngày, số ngày, mức rủi ro tối thiểu, loại, đoạn luồng, "chỉ ca chưa
  gắn nhãn" → **Tải danh sách**. Danh sách xếp theo thời điểm hai tàu gần nhau nhất.
- Chọn một tình huống: bản đồ zoom quanh cặp tàu (tàu A xanh, tàu B cam), phát lại 1–30×; biểu đồ
  khoảng cách thực, DCPA chuẩn (đỏ) và D_meet theo luồng (xanh) theo thời gian, vạch đứt là thời
  điểm cảnh báo. Nhấp biểu đồ để tua.
- Chọn **An toàn / Cần chú ý / Nguy hiểm** (phím 1/2/3), ghi chú, tên người gắn nhãn →
  **Lưu nhãn** hoặc **Lưu và sang ca tiếp** (phím N: ca chưa gắn nhãn kế tiếp).
- Nếu backend đặt `LABEL_TOKEN`, nhập mã trong mục "Mã ghi nhãn" (lưu trong trình duyệt này).
- Mức rủi ro là chỉ báo xung đột tiềm năng, không phải xác suất va chạm; không thay thế VTS.

## Dashboard giao thông và năng lực (`analytics.html`)

- Bộ lọc một hàng: từ ngày, số ngày (tối đa 93), đoạn, chiều, cỡ tàu → **Cập nhật** (đổi đoạn /
  chiều / cỡ tàu thì tự cập nhật).
- Biểu đồ: lưu lượng theo giờ trong ngày và theo ngày; headway tại cổng đầu đoạn (chọn đoạn để đổi
  cổng, mặc định G2 – đầu S3); tốc độ theo đoạn và cỡ tàu (vạch nhỏ = P85); chiếm dụng block theo
  UIC 406 với đường ngưỡng; thời gian chờ ở khu neo P50/P95 theo lý do **suy luận**; cơ cấu cỡ tàu;
  cửa sổ triều cho một ngày và một mớn nước; bảng tóm tắt theo đoạn.
- Nút **CSV** trên từng biểu đồ tải dữ liệu đang hiển thị (UTF-8 có BOM, mở được bằng Excel);
  **Xuất Excel** tải file .xlsx nhiều sheet từ backend (`/api/v1/traffic/export.xlsx`).
- Dòng trên cùng luôn hiện lần chạy phân tích gần nhất, phiên bản tham số và tuổi dữ liệu; khi dữ
  liệu là kịch bản tổng hợp sẽ có nhãn **DỮ LIỆU TỔNG HỢP**.
- Plotly tải từ unpkg (có kiểm tra SRI).

## Kiểm thử

```bash
node --test
```

## Triển khai (giai đoạn 7)

- Cloudflare Pages build từ repo này (không cần build step, thư mục gốc), tên miền `marine-traffic.ose.vn`.
  Production branch phải là nhánh có `index.html` (hiện là `claude/project-thread-3wl07m`; đổi về `main`
  sau khi gộp PR). `main` lúc này chỉ có khung giai đoạn 0 nên trang gốc trả 404.
- Trên `marine-traffic.ose.vn`, `js/config-core.js` chọn backend: `https://api-traffic.ose.vn` (Worker
  ose-failover: VPS trước, máy nhà chỉ đọc sau); chỉ khi không tới được Worker (lỗi mạng, 502, 504)
  thì gửi lại **đúng lần gọi đó** sang `https://api-traffic-home.ose.vn`. 503 = chỉ đọc, không chuyển.
  WebSocket bản đồ trực tiếp đi thẳng `wss://api-traffic-vps.ose.vn`.
- `?api=<url>` ghim một backend (nhớ trong trình duyệt), `?api=` (rỗng) bỏ ghim.
- `_headers`: header bảo mật (iframe chỉ cho cùng nguồn: các tab của index.html nhúng analytics.html, capacity.html) và cache 5 phút cho js/css.
