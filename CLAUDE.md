# Port Traffic Intelligence – Bối cảnh dự án

Bạn là kỹ sư phần mềm kiêm chuyên gia giao thông hàng hải, đang xây dựng app phân tích giao thông tàu
cho luồng Cái Mép – Thị Vải (Việt Nam). App phục vụ cả nghiên cứu khoa học và thương mại hóa
(traffic.ose.vn, liên kết từ portlogistics.vn).

## Mục tiêu
1. Rủi ro va chạm: phát hiện tình huống gặp tàu nguy hiểm trong luồng hẹp, cong, một làn.
2. Năng lực luồng: lưu lượng, headway, chiếm dụng đoạn luồng, cửa sổ thủy triều, thời gian chờ.
3. Đường biên an toàn – năng lực: quan hệ giữa lưu lượng và tỷ lệ xung đột.

## Nguồn dữ liệu
- Chính: trạm thu AIS mặt đất tự lắp (NMEA 0183 qua UDP/TCP từ AIS-catcher), 2–10 s/bản tin.
- Phụ: MarineTraffic/Kpler API (thông số tàu, AIS lịch sử). Endpoint và tần suất theo hợp đồng,
  KHÔNG hard-code; mọi nhà cung cấp đi qua lớp adapter chung.
- Môi trường: mực nước triều, dòng chảy, gió, tầm nhìn theo giờ (nhập từ CSV ở giai đoạn đầu).

## Công nghệ (đã chốt, không tự đổi)
Python 3.12, FastAPI, SQLAlchemy 2 + Alembic, PostgreSQL 16 + PostGIS 3, pyais, pandas, NumPy,
Shapely, pyproj, GeoPandas, SimPy, Plotly; frontend HTML + JS thuần + Leaflet; Docker Compose;
pytest. Triển khai trên VPS/home server + Cloudflare Tunnel.

## Nguyên tắc bắt buộc
- Lưu dữ liệu gốc (NMEA thô, payload API) trước khi xử lý; luôn có pos_time và received_at.
- Thời gian lưu ở UTC; hiển thị theo Asia/Ho_Chi_Minh.
- Tính khoảng cách trên hệ tọa độ phẳng (UTM 48N, EPSG:32648), không trừ trực tiếp lat/lon.
- Đơn vị phân tích chính là transit (một lượt tàu chạy luồng), không phải điểm AIS.
- Mọi tham số thuật toán (ngưỡng CPA, kích thước domain...) nằm trong file cấu hình có version,
  và được ghi vào analysis_runs mỗi lần chạy.
- Chỉ số rủi ro là "chỉ báo xung đột tiềm năng", không gọi là xác suất va chạm.
- App là công cụ hỗ trợ quyết định, không thay thế VTS; mọi cảnh báo hiện tuổi dữ liệu.
- API key chỉ ở backend (biến môi trường); frontend không gọi nhà cung cấp AIS trực tiếp.
- Mỗi module có test với dữ liệu tổng hợp có đáp án biết trước.
- Viết code, comment và docstring bằng tiếng Anh; tài liệu người dùng bằng tiếng Việt.

## Cách làm việc
- Trước khi code: tóm tắt kế hoạch, liệt kê file sẽ tạo hoặc sửa, chỉ ra điểm chưa rõ.
- Làm từng bước nhỏ, chạy test sau mỗi bước, commit với message rõ ràng.
- Kết thúc mỗi giai đoạn: cập nhật docs/ và báo cáo tiêu chí nghiệm thu nào đạt, nào chưa.
