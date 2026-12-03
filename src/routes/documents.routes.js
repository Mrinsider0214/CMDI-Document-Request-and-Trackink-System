'use strict';

const express = require('express');
const db = require('../config/db');
const authenticateJWT = require('../middleware/authenticateJWT');
const requirePortal = require('../middleware/requirePortal');

const router = express.Router();
const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

router.get('/', authenticateJWT, requirePortal('student'), asyncRoute(async (req, res) => {
  const [settingsRows] = await db.execute('SELECT peak_season_tor FROM system_settings WHERE id = 1');
  const peakSeasonTor = Number(settingsRows[0]?.peak_season_tor || 0) === 1;
  const [documents] = await db.execute(
    `SELECT id, code, name, processing_days_label, fee_amount, fee_unit, doc_stamp_fee,
            eligible_program, processor_role, requires_clearance
       FROM document_catalog
      WHERE eligible_program IN ('BOTH', ?)
      ORDER BY id`,
    [req.user.programLevel],
  );
  const data = documents.map((document) => ({
    ...document,
    fee_amount: Number(document.fee_amount),
    doc_stamp_fee: Number(document.doc_stamp_fee),
    processing_days_label: document.code === 'TOR' && peakSeasonTor
      ? '16–60 working days (Peak Season)' : document.processing_days_label,
  }));
  return res.json({ success: true, data: { documents: data, peakSeasonTor } });
}));

module.exports = router;
