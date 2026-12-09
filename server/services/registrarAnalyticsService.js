'use strict';

const XLSX = require('xlsx');

const DOC_FLAG_KEYS = [
  'certification',
  'request_letter',
  'units_earned',
  'cav_internal',
  'cav_ched',
  'certified_true_copy',
  'cor',
  'photocopy',
  'copy_of_grades',
  'honorable_dismissal',
  'tor_regular',
  'tor_courier',
  'form_137',
  'diploma',
  'good_moral',
];

function toInt(val, fallback = 0) {
  if (typeof val === 'boolean') return val ? 1 : 0;
  const n = Number(val);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function toFloat(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeDateString(value) {
  if (!value) return null;
  if (typeof value === 'number') {
    const parsed = XLSX.SSF.parse_date_code(value);
    if (parsed) {
      const mm = String(parsed.m).padStart(2, '0');
      const dd = String(parsed.d).padStart(2, '0');
      return `${parsed.y}-${mm}-${dd}`;
    }
  }
  const str = String(value).trim();
  const match = str.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match) return match[1];
  const d = new Date(str);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

function flagsForDocumentName(docName = '') {
  const lower = String(docName || '').toLowerCase();
  const flags = {};
  for (const key of DOC_FLAG_KEYS) {
    flags[key] = 0;
  }
  if (lower.includes('certification')) flags.certification = 1;
  if (lower.includes('request letter')) flags.request_letter = 1;
  if (lower.includes('units earned')) flags.units_earned = 1;
  if (lower.includes('cav') && lower.includes('internal')) flags.cav_internal = 1;
  if (lower.includes('cav') && lower.includes('ched')) flags.cav_ched = 1;
  if (lower.includes('certified true copy')) flags.certified_true_copy = 1;
  if (lower === 'cor' || lower.includes('certificate of registration')) flags.cor = 1;
  if (lower.includes('photocopy')) flags.photocopy = 1;
  if (lower.includes('copy of grades') || lower.includes('grades')) flags.copy_of_grades = 1;
  if (lower.includes('honorable dismissal')) flags.honorable_dismissal = 1;
  if (lower.includes('tor') && lower.includes('courier')) flags.tor_courier = 1;
  else if (lower.includes('tor')) flags.tor_regular = 1;
  if (lower.includes('form 137') || lower.includes('form_137')) flags.form_137 = 1;
  if (lower.includes('diploma')) flags.diploma = 1;
  if (lower.includes('good moral')) flags.good_moral = 1;
  return flags;
}

function parseTransactionFile({ buffer, filename = 'upload.csv' }) {
  const workbook = XLSX.read(buffer, { type: 'buffer' });
  const sheetName = workbook.SheetNames.includes('Full_AY_Transactions')
    ? 'Full_AY_Transactions'
    : workbook.SheetNames[0];
  if (!sheetName) return [];
  const sheet = workbook.Sheets[sheetName];
  return XLSX.utils.sheet_to_json(sheet, { defval: '' });
}

function normalizeImportRows(sourceRows) {
  if (!Array.isArray(sourceRows)) return [];

  return sourceRows
    .map((raw) => {
      if (!raw || typeof raw !== 'object') return null;
      const transactionId = String(raw.transaction_id ?? raw.Transaction_ID ?? '').trim();
      const requestDate = normalizeDateString(raw.request_date ?? raw.Request_Date);
      if (!transactionId || !requestDate) return null;

      const primaryDocument = String(
        raw.primary_document ?? raw.Primary_Document ?? 'Unspecified'
      ).trim() || 'Unspecified';

      const providedFlags =
        raw.doc_flags && typeof raw.doc_flags === 'object' ? raw.doc_flags : null;
      const docFlags = providedFlags
        ? { ...flagsForDocumentName(primaryDocument), ...providedFlags }
        : flagsForDocumentName(primaryDocument);

      return {
        transaction_id: transactionId,
        request_date: requestDate,
        primary_document: primaryDocument,
        document_count_in_bundle: Math.max(1, toInt(raw.document_count_in_bundle ?? raw.Document_Count_in_Bundle, 1)),
        doc_flags: docFlags,
        student_level: String(raw.student_level ?? raw.Student_Level ?? '').trim(),
        program_or_strand: String(raw.program_or_strand ?? raw.Program_or_Strand ?? '').trim(),
        total_fee_php: toFloat(raw.total_fee_php ?? raw.Total_Fee_PHP, 0),
        actual_turnaround_days: toFloat(raw.actual_turnaround_days ?? raw.Actual_Turnaround_Days, 0),
        is_delayed_binary: toInt(raw.is_delayed_binary ?? raw.Is_Delayed_Binary, 0) ? 1 : 0,
        requires_9_office_clearance: toInt(
          raw.requires_9_office_clearance ?? raw.Requires_9_Office_Clearance,
          0
        ) ? 1 : 0,
        source_payload: raw.source_payload && typeof raw.source_payload === 'object'
          ? raw.source_payload
          : raw,
      };
    })
    .filter(Boolean);
}

function getPeriodKey(dateStr, granularity) {
  const normalized = normalizeDateString(dateStr);
  if (!normalized) return 'Unknown';
  const [yStr, mStr, dStr] = normalized.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);

  if (granularity === 'yearly') return `${year}`;
  if (granularity === 'monthly') return `${yStr}-${mStr}`;
  if (granularity === 'daily') return `${yStr}-${mStr}-${dStr}`;

  // ISO-like calendar week bucket (YYYY-Www)
  const utcDate = new Date(Date.UTC(year, month - 1, day));
  const dayNum = utcDate.getUTCDay() || 7;
  utcDate.setUTCDate(utcDate.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utcDate.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((utcDate - yearStart) / 86400000 + 1) / 7);
  return `${utcDate.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function aggregateRegistrarTransactions(rows, { granularity = 'monthly', documentType = 'ALL' } = {}) {
  const filterDoc = String(documentType || 'ALL');
  const filtered = filterDoc === 'ALL'
    ? rows
    : rows.filter((r) => String(r.primary_document || '') === filterDoc);

  const bucketMap = new Map();
  const docMap = new Map();

  let totalRequests = 0;
  let totalDocuments = 0;
  let totalRevenuePhp = 0;
  let delayedCount = 0;
  let turnaroundSum = 0;
  let turnaroundCount = 0;

  for (const row of filtered) {
    const bundleCount = Math.max(1, toInt(row.document_count_in_bundle, 1));
    const fee = toFloat(row.total_fee_php, 0);
    const turnaround = toFloat(row.actual_turnaround_days, 0);
    const delayed = Boolean(row.is_delayed_binary);
    const docName = String(row.primary_document || 'Unspecified');
    const period = getPeriodKey(row.request_date, granularity);

    totalRequests += 1;
    totalDocuments += bundleCount;
    totalRevenuePhp += fee;
    if (delayed) delayedCount += 1;
    if (turnaround > 0) {
      turnaroundSum += turnaround;
      turnaroundCount += 1;
    }

    if (!bucketMap.has(period)) {
      bucketMap.set(period, {
        period,
        requests: 0,
        documents: 0,
        revenuePhp: 0,
        delayedCount: 0,
      });
    }
    const b = bucketMap.get(period);
    b.requests += 1;
    b.documents += bundleCount;
    b.revenuePhp = Number((b.revenuePhp + fee).toFixed(2));
    if (delayed) b.delayedCount += 1;

    docMap.set(docName, (docMap.get(docName) || 0) + 1);
  }

  const timeSeries = Array.from(bucketMap.values()).sort((a, b) => a.period.localeCompare(b.period));
  const documentBreakdown = Array.from(docMap.entries())
    .map(([document, count]) => ({ document, count }))
    .sort((a, b) => b.count - a.count);

  const avgTurnaroundDays = turnaroundCount > 0
    ? Number((turnaroundSum / turnaroundCount).toFixed(2))
    : 0;
  const delayRatePercent = totalRequests > 0
    ? Number(((delayedCount / totalRequests) * 100).toFixed(2))
    : 0;

  return {
    kpis: {
      totalRequests,
      totalDocuments,
      totalRevenuePhp: Number(totalRevenuePhp.toFixed(2)),
      avgTurnaroundDays,
      delayRatePercent,
    },
    timeSeries,
    documentBreakdown,
  };
}

module.exports = {
  normalizeImportRows,
  parseTransactionFile,
  aggregateRegistrarTransactions,
  flagsForDocumentName,
};