'use strict';

const db = require('../config/db');
const { PORTAL_TYPES, USER_ROLES } = require('../config/constants');

function normalizeAuditEntry({ actor, action, targetType, targetId = null, details = null }) {
  if (!actor || !Number.isSafeInteger(Number(actor.id))) throw new TypeError('Audit actor must be an authenticated database user.');
  if (!PORTAL_TYPES.includes(actor.portalType) || !USER_ROLES.includes(actor.role)) throw new TypeError('Audit actor portal or role is invalid.');
  if (typeof action !== 'string' || !action.trim() || action.length > 100) throw new TypeError('Audit action must contain 1 to 100 characters.');
  if (typeof targetType !== 'string' || !targetType.trim() || targetType.length > 80) throw new TypeError('Audit target type must contain 1 to 80 characters.');
  const serializedDetails = details === null ? null : JSON.stringify(details);
  if (serializedDetails && serializedDetails.length > 65535) throw new RangeError('Audit details exceed the supported size.');
  return {
    actorUserId: Number(actor.id),
    actorPortal: actor.portalType,
    actorRole: actor.role,
    action: action.trim(),
    targetType: targetType.trim(),
    targetId: targetId === null || targetId === undefined ? null : String(targetId),
    details: serializedDetails,
  };
}

async function writeAuditLog(entry, executor = db) {
  const normalized = normalizeAuditEntry(entry);
  const [result] = await executor.execute(
    `INSERT INTO audit_logs
       (actor_user_id, actor_portal, actor_role, action, target_type, target_id, details)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [normalized.actorUserId, normalized.actorPortal, normalized.actorRole,
      normalized.action, normalized.targetType, normalized.targetId, normalized.details],
  );
  return { id: result.insertId, ...normalized };
}

module.exports = { normalizeAuditEntry, writeAuditLog };
