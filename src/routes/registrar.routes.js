'use strict';

const express = require('express');
const multer = require('multer');
const { createClient } = require('@supabase/supabase-js');
const db = require('../config/db');
const authenticateJWT = require('../middleware/authenticateJWT');
const requirePortal = require('../middleware/requirePortal');
const requireRoles = require('../middleware/requireRoles');
const {
  normalizeImportRows,
  parseTransactionFile,
  aggregateRegistrarTransactions,
  flagsForDocumentName,
} = require('../../server/services/registrarAnalyticsService');

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 1 },
});
const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

function allowMigrationKeyOrStaff(req, res, next) {
  const configuredKey = String(process.env.MIGRATION_SECRET_KEY || '').trim();
  const providedKey = String(req.get('x-migration-key') || '').trim();

  if (configuredKey && providedKey && providedKey === configuredKey) {
    return next();
  }

  return authenticateJWT(req, res, (jwtErr) => {
    if (jwtErr) return next(jwtErr);
    return requirePortal('staff')(req, res, (portalErr) => {
      if (portalErr) return next(portalErr);
      return requireRoles('Registrar', 'SUPER_ADMIN', 'IT_ADMIN')(req, res, next);
    });
  });
}

let supabaseClient = null;
function getSupabase() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    const err = new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in environment.');
    err.status = 500;
    err.code = 'SUPABASE_CONFIG_MISSING';
    throw err;
  }
  if (!supabaseClient) {
    supabaseClient = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return supabaseClient;
}

function isOfflineDbError(err) {
  const code = err?.code || err?.cause?.code || '';
  return ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'EHOSTUNREACH', 'PROTOCOL_CONNECTION_LOST'].includes(code);
}

async function liveRows() {
  try {
    const [rows] = await db.execute(
      `SELECT DATE_FORMAT(r.created_at, '%Y-%m-%d') AS request_date, d.name AS primary_document,
              r.quantity AS document_count_in_bundle, r.computed_total_fee AS total_fee_php,
              0 AS actual_turnaround_days, 0 AS is_delayed_binary, u.program_level AS student_level,
              u.strand_or_course AS program_or_strand, d.requires_clearance AS requires_9_office_clearance
         FROM document_requests r JOIN document_catalog d ON d.id = r.document_id
         JOIN users u ON u.id = r.student_user_id
        WHERE r.workflow_stage <> 'CANCELLED' AND r.workflow_stage <> 'CANCELED'`
    );
    return rows.map((row) => ({
      ...row,
      doc_flags: flagsForDocumentName(row.primary_document),
      source: 'live',
    }));
  } catch (err) {
    // Keep migrated analytics working when local MySQL is offline during migration/deployment prep.
    if (isOfflineDbError(err)) return [];
    throw err;
  }
}

router.get(
  '/analytics',
  authenticateJWT,
  requirePortal('staff'),
  requireRoles('Registrar'),
  asyncRoute(async (req, res) => {
    const granularity = String(req.query.granularity || 'monthly').toLowerCase();
    const source = String(req.query.source || 'all').toLowerCase();
    const documentType = String(req.query.documentType || 'ALL');

    if (!['daily', 'weekly', 'monthly', 'yearly'].includes(granularity)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_GRANULARITY', message: 'Choose daily, weekly, monthly, or yearly granularity.' },
      });
    }
    if (!['all', 'live', 'migrated'].includes(source)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_ANALYTICS_SOURCE', message: 'Choose all, live, or migrated data.' },
      });
    }

    let migrated = [];
    if (source !== 'live') {
      const supabase = getSupabase();
      const { data, error } = await supabase
        .from('registrar_analytics_transactions')
        .select(`
          transaction_id, request_date, primary_document, document_count_in_bundle, doc_flags,
          student_level, program_or_strand, total_fee_php, actual_turnaround_days,
          is_delayed_binary, requires_9_office_clearance, source_batch
        `)
        .eq('is_migrated', true);

      if (error) {
        const dbErr = new Error(error.message || 'Failed to fetch migrated analytics from Supabase.');
        dbErr.status = 502;
        dbErr.code = error.code || 'SUPABASE_ANALYTICS_QUERY_FAILED';
        throw dbErr;
      }

      migrated = (data || []).map((row) => ({
        ...row,
        doc_flags: typeof row.doc_flags === 'string' ? JSON.parse(row.doc_flags || '{}') : (row.doc_flags || {}),
        source: 'migrated',
        is_delayed_binary: Boolean(row.is_delayed_binary),
      }));
    }

    const live = source === 'migrated' ? [] : await liveRows();
    const rows = source === 'live' ? live : source === 'migrated' ? migrated : [...live, ...migrated];
    const analytics = aggregateRegistrarTransactions(rows, { granularity, documentType });

    return res.json({
      success: true,
      data: { ...analytics, granularity, source, documentType },
    });
  })
);

router.post(
  '/migration/import',
  allowMigrationKeyOrStaff,
  upload.single('file'),
  asyncRoute(async (req, res) => {
    let filename = String(req.body?.source_file || req.body?.filename || req.file?.originalname || 'registrar-import.csv').slice(0, 255);
    let sourceRows = req.body?.records || req.body?.rows;

    if (typeof sourceRows === 'string') {
      try {
        sourceRows = JSON.parse(sourceRows);
      } catch {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_IMPORT_ROWS', message: 'Import rows must be valid JSON.' },
        });
      }
    }

    if (req.file) {
      filename = req.file.originalname || filename;
      if (!/\.(xlsx|csv)$/i.test(filename)) {
        return res.status(400).json({
          success: false,
          error: { code: 'UNSUPPORTED_IMPORT_FILE', message: 'Choose an .xlsx or .csv file.' },
        });
      }
      sourceRows = parseTransactionFile({ buffer: req.file.buffer, filename });
    }

    const rows = normalizeImportRows(sourceRows);
    if (!rows.length) {
      return res.status(400).json({
        success: false,
        error: { code: 'NO_VALID_TRANSACTIONS', message: 'No valid Transaction_ID and Request_Date rows were found.' },
      });
    }

    if (req.body?.upsert_key && req.body.upsert_key !== 'transaction_id') {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_UPSERT_KEY', message: 'Historical transaction imports must upsert by transaction_id.' },
      });
    }

    const sourceBatch = String(req.body?.source_batch || `${filename}:${new Date().toISOString()}`).slice(0, 255);
    const supabase = getSupabase();
    const chunkSize = 250;
    let upserted = 0;

    for (let offset = 0; offset < rows.length; offset += chunkSize) {
      const chunk = rows.slice(offset, offset + chunkSize).map((row) => ({
        transaction_id: row.transaction_id,
        request_date: row.request_date,
        primary_document: row.primary_document,
        document_count_in_bundle: row.document_count_in_bundle,
        doc_flags: row.doc_flags,
        student_level: row.student_level,
        program_or_strand: row.program_or_strand,
        total_fee_php: row.total_fee_php,
        actual_turnaround_days: row.actual_turnaround_days,
        is_delayed_binary: Boolean(row.is_delayed_binary),
        requires_9_office_clearance: Boolean(row.requires_9_office_clearance),
        is_migrated: true,
        source_batch: sourceBatch,
        source_payload: row.source_payload,
      }));

      const { error } = await supabase
        .from('registrar_analytics_transactions')
        .upsert(chunk, { onConflict: 'transaction_id', ignoreDuplicates: false });

      if (error) {
        const upsertErr = new Error(error.message || 'Failed to upsert batch into Supabase.');
        upsertErr.status = 502;
        upsertErr.code = error.code || 'SUPABASE_MIGRATION_UPSERT_FAILED';
        throw upsertErr;
      }

      upserted += chunk.length;
    }

    const skipped = Math.max(0, (Array.isArray(sourceRows) ? sourceRows.length : rows.length) - rows.length);
    return res.status(200).json({
      success: true,
      data: {
        sourceBatch,
        totalRows: Array.isArray(sourceRows) ? sourceRows.length : rows.length,
        skipped,
        upserted,
      },
    });
  })
);

module.exports = router;