# Mẫu tài liệu OpenAPI (docs-api/<module>.yaml)

Mẫu sống (đầy đủ, nên mở ra đọc): `docs-api/customers.yaml`

## Khung một file module mới

```yaml
openapi: 3.1.0
info:
  title: Điểm Hẹn CRM – <Module> API
  version: 0.1.0
  description: |
    <Mô tả module>. Quy ước chung: xem phần description của docs-api/customers.yaml.
servers:
  - url: http://localhost:5001/api/v1
tags:
  - name: <Module>
paths:
  /<module>/{id}/pay:
    post:
      tags: [<Module>]
      operationId: pay<Entity>          # camelCase, duy nhất -> frontend dùng làm tên hàm gọi API
      summary: <Tên UC> (UC-xx)
      description: |
        Hành vi đặc biệt mà frontend cần biết (trả 200 thay vì lỗi, trường bị che...).
        **Quyền cần có:** `<permission>` (Boss, Staff).
      security:
        - BearerAuth: []
      parameters:
        - { name: id, in: path, required: true, schema: { type: string } }
        - name: Idempotency-Key          # chỉ với API tiền/điểm/voucher
          in: header
          required: true
          description: UUID frontend sinh cho mỗi lần thao tác; gửi lại đúng key khi retry
          schema: { type: string, format: uuid }
      requestBody: { ... }
      responses:
        '200': { ... }                   # example lấy từ response thật khi chạy test
        '400': { $ref: './customers.yaml#/components/responses/ValidationError' }
        '401': { $ref: './customers.yaml#/components/responses/Unauthenticated' }
        '403': { $ref: './customers.yaml#/components/responses/Forbidden' }
        '409':
          description: INVALID_STATE – hóa đơn không còn PENDING
          content:
            application/json:
              schema: { $ref: './customers.yaml#/components/schemas/ErrorResponse' }
              example: { success: false, error: { code: INVALID_STATE, message: ... } }
components:
  securitySchemes:
    BearerAuth: { type: http, scheme: bearer, bearerFormat: JWT }
  schemas: { ... }
```

## Quy tắc
- Mô tả **đúng như code đã test**, không mô tả tính năng chưa làm.
- Mỗi endpoint có: `operationId`, `summary` kèm mã UC, quyền cần có, request schema + example,
  **mọi** status code có thể trả về, mỗi status một example.
- Liệt kê từng mã lỗi nghiệp vụ (409/422...) riêng kèm ý nghĩa để frontend hiển thị đúng thông báo.
- Response lỗi chung (400/401/403/500) và `ErrorResponse` dùng `$ref` sang `customers.yaml`, không chép lại.
- `required` liệt kê đúng trường luôn có; trường có thể null ghi `type: [string, 'null']`.
- Tiền ghi rõ "(VND, số nguyên)", thời gian `format: date-time`.
- Kiểm tra cú pháp: `ruby -ryaml -e 'YAML.load_file("docs-api/<module>.yaml"); puts "OK"'`
