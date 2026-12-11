'use strict';

const bcrypt = require('bcryptjs');
const db = require('../config/db');

const SUPER_ADMIN = Object.freeze({
  full_name: 'CMDI Super Admin',
  school_or_emp_id: 'ADMIN-001',
  email: 'superadmin@cmdi.edu.ph',
  password: '1234567890',
  portal_type: 'staff',
  role: 'SUPER_ADMIN',
});
const MIKAELLA = Object.freeze({
  full_name: 'Mikaella Atienza', student_id: '01-COLL-24-1232',
  institutional_email: 'mikaella@cmdi.edu.ph', program_level: 'COLLEGE', program: 'BSIS',
});
const ORPHANED_NIKKOLAIASUNCION = Object.freeze({ student_id: '26157', institutional_email: 'nikkolaiasuncion@cmdi.edu.ph' });

async function purgeOrphanedNikkolaiRecords() {
  if (db.isConfigured === false) return { purged: false, reason: 'database_not_configured' };
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [users] = await connection.execute(
      'SELECT id FROM users WHERE UPPER(TRIM(school_or_emp_id)) = ? OR LOWER(TRIM(email)) = LOWER(?) FOR UPDATE',
      [ORPHANED_NIKKOLAIASUNCION.student_id, ORPHANED_NIKKOLAIASUNCION.institutional_email],
    );
    const userIds = new Set(users.map((row) => String(row.id)));
    const [requests] = await connection.execute(
      'SELECT id, student_user_id FROM document_requests WHERE id = ? OR student_user_id IN (SELECT id FROM users WHERE UPPER(TRIM(school_or_emp_id)) = ? OR LOWER(TRIM(email)) = LOWER(?)) FOR UPDATE',
      [ORPHANED_NIKKOLAIASUNCION.student_id, ORPHANED_NIKKOLAIASUNCION.student_id, ORPHANED_NIKKOLAIASUNCION.institutional_email],
    );
    for (const request of requests) userIds.add(String(request.student_user_id));
    if (userIds.size) {
      const placeholders = [...userIds].map(() => '?').join(',');
      await connection.execute(`DELETE FROM clearance_records WHERE student_user_id IN (${placeholders})`, [...userIds]);
      await connection.execute(`DELETE FROM document_requests WHERE student_user_id IN (${placeholders}) OR id = ?`, [...userIds, ORPHANED_NIKKOLAIASUNCION.student_id]);
    } else {
      await connection.execute('DELETE FROM document_requests WHERE id = ?', [ORPHANED_NIKKOLAIASUNCION.student_id]);
    }
    await connection.commit();
    return { purged: true, requests: requests.length, users: userIds.size };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function reconcileMikaellaStudentMasterRecord() {
  if (db.isConfigured === false) return { seeded: false, reason: 'database_not_configured' };
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [tombstones] = await connection.execute(
      'SELECT student_id, institutional_email FROM student_master_tombstones WHERE UPPER(TRIM(student_id)) = ? OR LOWER(TRIM(institutional_email)) = LOWER(?) FOR UPDATE',
      [MIKAELLA.student_id, MIKAELLA.institutional_email],
    );
    if (tombstones.length) {
      const idKeys = [...new Set([...tombstones.map((row) => String(row.student_id || '').trim().toUpperCase()).filter(Boolean), '01-COLL-24-9999'])];
      const emailKeys = [...new Set(tombstones.map((row) => String(row.institutional_email || '').trim().toLowerCase()).filter(Boolean))];
      const clauses = [];
      const params = [];
      if (idKeys.length) { clauses.push(`UPPER(TRIM(school_or_emp_id)) IN (${idKeys.map(() => '?').join(',')})`); params.push(...idKeys); }
      if (emailKeys.length) { clauses.push(`LOWER(TRIM(email)) IN (${emailKeys.map(() => '?').join(',')})`); params.push(...emailKeys); }
      const [deletedUsers] = await connection.execute(
        `SELECT id FROM users WHERE portal_type = 'student' AND (${clauses.join(' OR ')}) FOR UPDATE`, params,
      );
      const userIds = deletedUsers.map((row) => row.id);
      if (userIds.length) {
        const placeholders = userIds.map(() => '?').join(',');
        await connection.execute(`DELETE FROM clearance_records WHERE student_user_id IN (${placeholders})`, userIds);
        await connection.execute(`DELETE FROM document_requests WHERE student_user_id IN (${placeholders})`, userIds);
      }
      const masterClauses = [];
      const masterParams = [];
      if (idKeys.length) { masterClauses.push(`UPPER(TRIM(student_id)) IN (${idKeys.map(() => '?').join(',')})`); masterParams.push(...idKeys); }
      if (emailKeys.length) { masterClauses.push(`LOWER(TRIM(institutional_email)) IN (${emailKeys.map(() => '?').join(',')})`); masterParams.push(...emailKeys); }
      await connection.execute(`DELETE FROM student_master_records WHERE ${masterClauses.join(' OR ')}`, masterParams);
      if (userIds.length) {
        const placeholders = userIds.map(() => '?').join(',');
        await connection.execute(`DELETE FROM users WHERE id IN (${placeholders}) AND portal_type = 'student'`, userIds);
      }
      await connection.commit();
      return { seeded: false, reason: 'student_identity_tombstoned' };
    }
    const [orphanUsers] = await connection.execute(
      "SELECT id, email FROM users WHERE portal_type = 'student' AND UPPER(TRIM(school_or_emp_id)) = '01-COLL-24-9999' FOR UPDATE",
    );
    const [canonicalUsers] = await connection.execute(
      "SELECT id FROM users WHERE portal_type = 'student' AND UPPER(TRIM(school_or_emp_id)) = ? FOR UPDATE",
      [MIKAELLA.student_id],
    );
    let canonicalUserId = canonicalUsers[0]?.id || null;
    for (const orphan of orphanUsers) {
      await connection.execute('DELETE FROM clearance_records WHERE student_user_id = ?', [orphan.id]);
      if (!canonicalUserId && String(orphan.email || '').trim().toLowerCase() === MIKAELLA.institutional_email) {
        await connection.execute(
          'UPDATE users SET full_name = ?, school_or_emp_id = ?, email = ?, program_level = ?, strand_or_course = ?, is_active = 1 WHERE id = ?',
          [MIKAELLA.full_name, MIKAELLA.student_id, MIKAELLA.institutional_email, MIKAELLA.program_level, MIKAELLA.program, orphan.id],
        );
        canonicalUserId = orphan.id;
      } else {
        await connection.execute("UPDATE users SET is_active = 0 WHERE id = ?", [orphan.id]);
      }
    }
    await connection.execute("DELETE FROM student_master_records WHERE UPPER(TRIM(student_id)) = '01-COLL-24-9999'");
    const [masters] = await connection.execute(
      'SELECT id, user_id, program_level, program FROM student_master_records WHERE UPPER(TRIM(student_id)) = ? ORDER BY is_active DESC, id LIMIT 1 FOR UPDATE',
      [MIKAELLA.student_id],
    );
    const master = masters[0];
    const userId = canonicalUserId;
    if (master) {
      await connection.execute(
        'UPDATE student_master_records SET user_id = COALESCE(user_id, ?), full_name = ?, student_id = ?, institutional_email = ?, program_level = ?, program = ?, is_active = 1 WHERE id = ?',
        [userId, MIKAELLA.full_name, MIKAELLA.student_id, MIKAELLA.institutional_email, master.program_level || MIKAELLA.program_level, master.program || MIKAELLA.program, master.id],
      );
    } else {
      await connection.execute(
        'INSERT INTO student_master_records (user_id, full_name, student_id, institutional_email, program_level, program) VALUES (?, ?, ?, ?, ?, ?)',
        [userId, MIKAELLA.full_name, MIKAELLA.student_id, MIKAELLA.institutional_email, MIKAELLA.program_level, MIKAELLA.program],
      );
    }
    await connection.commit();
    return { seeded: true };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally { connection.release(); }
}

async function ensureSuperAdminAccount() {
  if (db.isConfigured === false) return { seeded: false, reason: 'database_not_configured' };
  const rounds = Number(process.env.BCRYPT_SALT_ROUNDS || 12);
  if (!Number.isInteger(rounds) || rounds < 10 || rounds > 15) throw new Error('BCRYPT_SALT_ROUNDS must be an integer from 10 through 15.');
  const passwordHash = await bcrypt.hash(SUPER_ADMIN.password, rounds);
  const [matches] = await db.execute('SELECT id FROM users WHERE email = ? LIMIT 1', [SUPER_ADMIN.email]);
  const existingId = matches[0]?.id || null;
  let employeeId = SUPER_ADMIN.school_or_emp_id;
  for (let suffix = 1; suffix <= 100; suffix += 1) {
    const [conflicts] = await db.execute(
      `SELECT id FROM users WHERE portal_type = 'staff' AND school_or_emp_id = ?
        AND id <> COALESCE(?, 0) LIMIT 1`,
      [employeeId, existingId],
    );
    if (!conflicts.length) break;
    employeeId = `ADMIN-SUPER-${suffix}`;
    if (suffix === 100) throw new Error('Unable to allocate a unique Super Admin employee ID.');
  }
  if (matches.length) {
    await db.execute(
      `UPDATE users SET full_name = ?, school_or_emp_id = ?, password_hash = ?, portal_type = ?, role = ?,
              program_level = NULL, strand_or_course = NULL, is_active = TRUE
        WHERE id = ?`,
      [SUPER_ADMIN.full_name, employeeId, passwordHash, SUPER_ADMIN.portal_type, SUPER_ADMIN.role, matches[0].id],
    );
    return { seeded: true, updated: true };
  }
  await db.execute(
    `INSERT INTO users (full_name, school_or_emp_id, email, password_hash, portal_type, role,
                        program_level, strand_or_course, is_active)
     VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, TRUE)`,
    [SUPER_ADMIN.full_name, employeeId, SUPER_ADMIN.email, passwordHash,
      SUPER_ADMIN.portal_type, SUPER_ADMIN.role],
  );
  return { seeded: true, updated: false };
}

module.exports = { ensureSuperAdminAccount, reconcileMikaellaStudentMasterRecord, purgeOrphanedNikkolaiRecords };
