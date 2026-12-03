'use strict';

const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const QRCode = require('qrcode');

function yearInManila(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric' }).format(date);
}

async function withNextTrackingCode(connection, createRequest, now = new Date()) {
  if (!connection || typeof connection.execute !== 'function') throw new TypeError('A MySQL connection is required.');
  if (typeof createRequest !== 'function') throw new TypeError('createRequest must be a function.');
  const year = yearInManila(now);
  const lockName = `cmdi_tracking_${year}`;
  const [lockRows] = await connection.execute('SELECT GET_LOCK(?, 10) AS acquired', [lockName]);
  if (Number(lockRows[0]?.acquired) !== 1) {
    const error = new Error('Could not reserve a tracking number. Please try again.');
    error.status = 503;
    error.code = 'TRACKING_SEQUENCE_BUSY';
    throw error;
  }

  try {
    const [rows] = await connection.execute(
      `SELECT COALESCE(MAX(CAST(SUBSTRING_INDEX(tracking_code, '-', -1) AS UNSIGNED)), 0) + 1 AS next_number
         FROM document_requests WHERE tracking_code LIKE ?`,
      [`CMDI-${year}-%`],
    );
    const next = Number(rows[0]?.next_number);
    if (!Number.isInteger(next) || next > 999999) throw new RangeError(`Tracking number capacity for ${year} has been reached.`);
    const trackingCode = `CMDI-${year}-${String(next).padStart(6, '0')}`;
    return await createRequest(trackingCode);
  } finally {
    await connection.execute('SELECT RELEASE_LOCK(?)', [lockName]);
  }
}

function createPickupVerificationToken({ trackingCode, studentUserId, expiresIn = '24h' }) {
  if (!/^CMDI-\d{4}-\d{6}$/.test(trackingCode || '')) throw new TypeError('A valid tracking code is required.');
  if (!Number.isSafeInteger(Number(studentUserId))) throw new TypeError('A valid student user ID is required.');
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new Error('JWT_SECRET must contain at least 32 characters.');
  return jwt.sign({
    trackingCode,
    studentUserId: Number(studentUserId),
    purpose: 'pickup-verification',
    nonce: crypto.randomBytes(12).toString('hex'),
  }, secret, { algorithm: 'HS256', expiresIn });
}

async function generatePickupQr({ trackingCode, studentUserId, studentName, documentName, releaseWindow }) {
  const token = createPickupVerificationToken({ trackingCode, studentUserId });
  const payload = JSON.stringify({ trackingCode, verificationToken: token });
  const dataUrl = await QRCode.toDataURL(payload, { errorCorrectionLevel: 'M', margin: 2, width: 320 });
  return Object.freeze({
    trackingCode,
    studentName,
    documentName,
    releaseWindow,
    verificationToken: token,
    qrDataUrl: dataUrl,
  });
}

function verifyPickupToken(token) {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new Error('JWT_SECRET must contain at least 32 characters.');
  const payload = jwt.verify(token, secret, { algorithms: ['HS256'] });
  if (payload.purpose !== 'pickup-verification') {
    const error = new Error('Token is not a pickup verification token.');
    error.status = 401;
    error.code = 'INVALID_PICKUP_TOKEN';
    throw error;
  }
  return payload;
}

module.exports = {
  yearInManila,
  withNextTrackingCode,
  createPickupVerificationToken,
  generatePickupQr,
  verifyPickupToken,
};
