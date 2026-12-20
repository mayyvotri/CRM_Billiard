// Response thành công theo quy ước mục 8.5: { success: true, data, meta? }
export function sendSuccess(res, data, { status = 200, meta } = {}) {
  const body = { success: true, data };
  if (meta) body.meta = meta;
  return res.status(status).json(body);
}
