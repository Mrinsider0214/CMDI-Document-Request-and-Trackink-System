'use strict';

const mysql = require('mysql2/promise');

const required = ['DB_HOST', 'DB_USER', 'DB_NAME'];
const missing = required.filter((key) => !process.env[key]);
if (missing.length) {
  const message = `MySQL is not configured (missing ${missing.join(', ')}). MySQL-backed routes are unavailable; configure these values in .env to enable them.`;
  process.stderr.write(`Warning: ${message}\n`);
  const unavailable = new Error(message);
  const rejectUnavailable = async () => { throw unavailable; };
  module.exports = {
    isConfigured: false,
    query: rejectUnavailable,
    execute: rejectUnavailable,
    getConnection: rejectUnavailable,
    async end() {},
  };
  return;
}

const port = Number(process.env.DB_PORT || 3306);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('DB_PORT must be an integer between 1 and 65535.');
}

const pool = mysql.createPool({
  host: process.env.DB_HOST,
  port,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: Number(process.env.DB_CONNECTION_LIMIT || 10),
  maxIdle: 10,
  idleTimeout: 60000,
  queueLimit: 0,
  charset: 'utf8mb4',
  timezone: '+00:00',
  namedPlaceholders: false,
  supportBigNumbers: true,
  bigNumberStrings: true,
  decimalNumbers: false,
  dateStrings: false,
});

pool.isConfigured = true;
module.exports = pool;
