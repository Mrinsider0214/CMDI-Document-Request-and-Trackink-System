'use strict';

require('dotenv').config();

const path = require('node:path');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const db = require('./src/config/db');
const { ensureSuperAdminAccount, reconcileMikaellaStudentMasterRecord, purgeOrphanedNikkolaiRecords } = require('./src/services/superAdminSeedService');
const { reconcileMikaellaCmdiStore } = require('./server/services/clearanceDecisionRepo');
const errorHandler = require('./src/middleware/errorHandler');
const studentAuthRoutes = require('./src/routes/studentAuth.routes');
const adminAuthRoutes = require('./src/routes/adminAuth.routes');
const documentsRoutes = require('./src/routes/documents.routes');
const studentRoutes = require('./src/routes/student.routes');
const staffRoutes = require('./src/routes/staff.routes');
const adminRoutes = require('./src/routes/admin.routes');
const clearanceRoutes = require('./server/routes/clearanceRoutes');
const registrarRoutes = require('./src/routes/registrar.routes');

const app = express();
const port = Number(process.env.PORT || 3000);
const publicDirectory = path.join(__dirname, 'public');
const allowedOrigins = String(process.env.CORS_ORIGIN || `http://localhost:${port}`)
  .split(',').map((origin) => origin.trim()).filter(Boolean);

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535.');
}

app.disable('x-powered-by');
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      ...helmet.contentSecurityPolicy.getDefaultDirectives(),
      'script-src': ["'self'", 'https://cdnjs.cloudflare.com', 'https://unpkg.com'],
      'connect-src': ["'self'", 'http://localhost:3000', 'https://*.supabase.co', 'wss://*.supabase.co'],
      'img-src': ["'self'", 'data:', 'blob:'],
      frameSrc: ["'self'", 'blob:'],
    },
  },
}));
app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(Object.assign(new Error('Origin is not allowed by CORS.'), { status: 403, code: 'CORS_ORIGIN_DENIED' }));
  },
  methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Authorization', 'Content-Type'],
  credentials: true,
  maxAge: 600,
}));
app.use(express.json({ limit: '1mb', strict: true }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));

app.get('/api/health', async (req, res, next) => {
  try {
    await db.query('SELECT 1');
    res.json({ success: true, data: { status: 'ok' } });
  } catch (error) {
    next(error);
  }
});

app.get('/', (req, res) => res.sendFile(path.join(publicDirectory, 'student.html')));

// Authentication endpoints receive a conservative baseline limiter.
app.use('/api/auth', rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 100,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { success: false, error: { code: 'AUTH_RATE_LIMITED', message: 'Too many authentication attempts. Try again later.' } },
}));

app.use('/api/auth/student', studentAuthRoutes);
app.use('/api/auth/admin', adminAuthRoutes);
app.use('/api/documents', documentsRoutes);
app.use('/api/student', studentRoutes);
app.use('/api/staff', staffRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/clearance', clearanceRoutes);
app.use('/api/registrar', registrarRoutes);

app.use(express.static(publicDirectory, { index: false, dotfiles: 'deny', fallthrough: true }));
app.use('/api', (req, res) => res.status(404).json({
  success: false,
  error: { code: 'API_ROUTE_NOT_FOUND', message: 'The requested API route does not exist.' },
}));
app.use(errorHandler);

if (require.main === module) {
  const server = app.listen(port, () => {
    process.stdout.write(`CMDI tracking server listening on port ${port} (${process.env.TZ || 'Asia/Manila'}).\n`);
    if (db.isConfigured !== false) {
      Promise.all([ensureSuperAdminAccount(), reconcileMikaellaStudentMasterRecord(), reconcileMikaellaCmdiStore(), purgeOrphanedNikkolaiRecords()]).catch((error) => {
        const detail = error.code || error.message || 'connection failed';
        process.stderr.write(`Warning: Super Admin startup upsert failed; MySQL-backed login may be unavailable. ${detail}\n`);
      });
    }
  });

  const shutdown = (signal) => {
    server.close(async (closeError) => {
      try { await db.end(); } catch (dbError) {
        process.stderr.write(`Database pool shutdown failed: ${dbError.message}\n`);
      }
      if (closeError) process.exitCode = 1;
      process.stdout.write(`${signal}: server stopped.\n`);
    });
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

module.exports = app;
