const { db } = require('./db');
const { ApiError } = require('./service');
const { localDate } = require('./desk');

const list = db.prepare('SELECT * FROM blood_pressure WHERE date >= ? AND date <= ? ORDER BY date DESC, period DESC');
const get = db.prepare('SELECT * FROM blood_pressure WHERE date = ? AND period = ?');
const save = db.prepare(`INSERT INTO blood_pressure
  (date, period, systolic, diastolic, pulse, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(date, period) DO UPDATE SET systolic=excluded.systolic, diastolic=excluded.diastolic,
  pulse=excluded.pulse, note=excluded.note, updated_at=excluded.updated_at`);
const remove = db.prepare('DELETE FROM blood_pressure WHERE id = ?');

function validDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const d = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === date;
}

function listReadings(month) {
  if (typeof month !== 'string' || !validDate(`${month}-01`)) throw new ApiError('月份格式不对');
  return list.all(`${month}-01`, `${month}-31`);
}

function integer(value, label, max) {
  if (!['string', 'number'].includes(typeof value) || !/^\d+$/.test(String(value))) throw new ApiError(`${label}请填写正整数`);
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1 || n > max) throw new ApiError(`${label}请填写 1–${max} 之间的整数，并核对单位`);
  return n;
}

function saveReading(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError('记录格式不对');
  const { date, period } = body;
  if (!validDate(date)) throw new ApiError('日期格式不对');
  if (date > localDate(Date.now())) throw new ApiError('不能记录未来日期的血压');
  if (!['morning', 'afternoon'].includes(period)) throw new ApiError('请选择早上或下午');
  // 这里只校验录入格式，不按数值判断健康状况。
  const systolic = integer(body.systolic, '高压', 400);
  const diastolic = integer(body.diastolic, '低压', 400);
  if (systolic <= diastolic) throw new ApiError('高压应大于低压，请核对是否填反');
  const pulse = body.pulse === '' || body.pulse == null ? null : integer(body.pulse, '心率', 300);
  if (body.note != null && typeof body.note !== 'string') throw new ApiError('备注格式不对');
  const note = (body.note || '').trim();
  if (note.length > 500) throw new ApiError('备注最多 500 个字');
  const now = Date.now();
  save.run(date, period, systolic, diastolic, pulse, note, now, now);
  return get.get(date, period);
}

function deleteReading(id) {
  if (!remove.run(id).changes) throw new ApiError('记录不存在', 404);
}

module.exports = { listReadings, saveReading, deleteReading };
