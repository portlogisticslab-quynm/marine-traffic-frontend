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
css/   style
js/    mã JavaScript (Leaflet, gọi API)
```

Giai đoạn 0 chỉ tạo khung thư mục; giao diện được xây ở các giai đoạn sau.
