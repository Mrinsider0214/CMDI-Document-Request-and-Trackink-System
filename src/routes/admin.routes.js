'use strict';

const express = require('express');
const db = require('../config/db');
const authenticateJWT = require('../middleware/authenticateJWT');
const requirePortal = require('../middleware/requirePortal');
const requireRoles = require('../middleware/requireRoles');
const { writeAuditLog } = require('../services/auditService');

const router = express.Router();
const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
router.use(authenticateJWT, requirePortal('staff'), requireRoles('I.T.'));

router.get('/settings', asyncRoute(async (req, res) => {
  const [rows] = await db.execute('SELECT id, cutoff_start, cutoff_end, peak_season_tor, updated_at FROM system_settings WHERE id = 1');
  if (!rows.length) return res.status(404).json({ success: false, error: { code: 'SETTINGS_NOT_FOUND', message: 'System settings have not been initialized.' } });
  return res.json({ success: true, data: rows[0] });
}));

router.patch('/settings', asyncRoute(async (req, res) => {
  const body = req.body || {};
  const allowed = new Set(['cutoff_start', 'cutoff_end', 'peak_season_tor']);
  const fields = Object.keys(body);
  if (!fields.length || fields.some((field) => !allowed.has(field))) {
    return res.status(400).json({ success: false, error: { code: 'INVALID_SETTINGS_UPDATE', message: 'Provide one or more allowed settings fields only.' } });
  }
  const [currentRows] = await db.execute('SELECT cutoff_start, cutoff_end, peak_season_tor FROM system_settings WHERE id = 1');
  const current = currentRows[0];
  if (!current) return res.status(404).json({ success: false, error: { code: 'SETTINGS_NOT_FOUND', message: 'System settings have not been initialized.' } });
  const updated = { ...current, ...body };
  const validTime = (value) => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value);
  if (!validTime(updated.cutoff_start) || !validTime(updated.cutoff_end) || updated.cutoff_start >= updated.cutoff_end) {
    return res.status(400).json({ success: false, error: { code: 'INVALID_CUTOFF_WINDOW', message: 'Cutoff times must be valid and the start must be earlier than the end.' } });
  }
  if (typeof updated.peak_season_tor !== 'boolean' && updated.peak_season_tor !== 0 && updated.peak_season_tor !== 1) {
    return res.status(400).json({ success: false, error: { code: 'INVALID_PEAK_SEASON_VALUE', message: 'peak_season_tor must be boolean.' } });
  }

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [lockedRows] = await connection.execute('SELECT cutoff_start, cutoff_end, peak_season_tor FROM system_settings WHERE id = 1 FOR UPDATE');
    const before = lockedRows[0];
    if (!before) {
      const error = new Error('System settings have not been initialized.'); error.status = 404; error.code = 'SETTINGS_NOT_FOUND'; throw error;
    }
    const after = { ...before, ...body };
    if (!validTime(after.cutoff_start) || !validTime(after.cutoff_end) || after.cutoff_start >= after.cutoff_end) {
      const error = new Error('Cutoff times must be valid and the start must be earlier than the end.'); error.status = 400; error.code = 'INVALID_CUTOFF_WINDOW'; throw error;
    }
    await connection.execute(
      `UPDATE system_settings SET cutoff_start = ?, cutoff_end = ?, peak_season_tor = ?, updated_by_user_id = ? WHERE id = 1`,
      [after.cutoff_start, after.cutoff_end, after.peak_season_tor, req.user.id],
    );
    await writeAuditLog({ actor: req.user, action: 'SYSTEM_SETTINGS_UPDATED', targetType: 'system_settings', targetId: '1',
      details: { before, after } }, connection);
    await connection.commit();
    return res.json({ success: true, data: after });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}));

router.get('/audit-log', asyncRoute(async (req, res) => {
  const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) return res.status(400).json({ success: false, error: { code: 'INVALID_LIMIT', message: 'limit must be an integer from 1 to 200.' } });
  const filters = [];
  const params = [];
  if (typeof req.query.action === 'string' && req.query.action.trim()) { filters.push('action = ?'); params.push(req.query.action.trim()); }
  if (typeof req.query.target_type === 'string' && req.query.target_type.trim()) { filters.push('target_type = ?'); params.push(req.query.target_type.trim()); }
  if (typeof req.query.actor_role === 'string' && req.query.actor_role.trim()) { filters.push('actor_role = ?'); params.push(req.query.actor_role.trim()); }
  if (typeof req.query.search === 'string' && req.query.search.trim()) {
    const term = `%${req.query.search.trim().slice(0, 120)}%`;
    filters.push('(action LIKE ? OR target_type LIKE ? OR target_id LIKE ? OR CAST(details AS CHAR) LIKE ?)');
    params.push(term, term, term, term);
  }
  const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
  params.push(limit);
  const [rows] = await db.execute(
    `SELECT id, actor_user_id, actor_portal, actor_role, action, target_type, target_id, details, created_at
       FROM audit_logs ${where} ORDER BY created_at DESC, id DESC LIMIT ?`,
    params,
  );
  return res.json({ success: true, data: { entries: rows } });
}));

router.get('/staff-directory', asyncRoute(async (req, res) => {
  const [accounts] = await db.execute(
    "SELECT id, full_name, school_or_emp_id, email, role, is_active, created_at FROM users WHERE portal_type = 'staff' ORDER BY role, full_name",
  );
  return res.json({ success: true, data: { accounts } });
}));

router.patch('/staff-directory/:id/status', asyncRoute(async (req, res) => {
  if (!/^\d+$/.test(req.params.id) || typeof req.body?.is_active !== 'boolean') {
    return res.status(400).json({ success: false, error: { code: 'INVALID_ACCOUNT_STATUS', message: 'Provide a valid account ID and boolean is_active value.' } });
  }
  if (Number(req.params.id) === req.user.id && req.body.is_active === false) {
    return res.status(409).json({ success: false, error: { code: 'CANNOT_DEACTIVATE_SELF', message: 'You cannot deactivate the account you are currently using.' } });
  }
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      "SELECT id, full_name, role, is_active FROM users WHERE id = ? AND portal_type = 'staff' FOR UPDATE",
      [req.params.id],
    );
    const account = rows[0];
    if (!account) {
      const error = new Error('Staff account was not found.');
      error.status = 404;
      error.code = 'STAFF_ACCOUNT_NOT_FOUND';
      throw error;
    }
    await connection.execute('UPDATE users SET is_active = ? WHERE id = ?', [req.body.is_active, account.id]);
    await writeAuditLog({
      actor: req.user,
      action: req.body.is_active ? 'STAFF_ACCOUNT_ACTIVATED' : 'STAFF_ACCOUNT_DEACTIVATED',
      targetType: 'user',
      targetId: account.id,
      details: {
        fullName: account.full_name,
        role: account.role,
        previousActive: Boolean(account.is_active),
        active: req.body.is_active,
      },
    }, connection);
    await connection.commit();
    return res.json({ success: true, data: { id: Number(account.id), is_active: req.body.is_active } });
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}));

module.exports = router;
