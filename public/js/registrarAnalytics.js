const DOC_FLAGS = [
  'Doc_Certification', 'Doc_Good_Moral', 'Doc_Copy_of_Grades', 'Doc_COR', 'Doc_Certified_True_Copy',
  'Doc_TOR_Regular', 'Doc_Form_137', 'Doc_Diploma', 'Doc_Honorable_Dismissal', 'Doc_Request_Letter',
  'Doc_CAV_CHED', 'Doc_TOR_Courier', 'Doc_CAV_Internal', 'Doc_Photocopy', 'Doc_Units_Earned',
];
const FLAG_MATCHERS = Object.freeze({
  Doc_Certification: ['CERTIFICATION'], Doc_Good_Moral: ['GOOD MORAL'], Doc_Copy_of_Grades: ['GRADES', 'GWA'],
  Doc_COR: ['COR', 'CERTIFICATE OF REGISTRATION'], Doc_Certified_True_Copy: ['CERTIFIED TRUE COPY'],
  Doc_TOR_Regular: ['TOR'], Doc_Form_137: ['FORM 137'], Doc_Diploma: ['DIPLOMA'],
  Doc_Honorable_Dismissal: ['HONORABLE DISMISSAL', 'TRANSFER CREDENTIAL'], Doc_Request_Letter: ['REQUEST LETTER'],
  Doc_CAV_CHED: ['CAV CHED', 'CAV: PROCESSING OF DOCUMENTS TO CHED'], Doc_TOR_Courier: ['TOR COURIER', 'TOR - FAST COURIER'],
  Doc_CAV_Internal: ['CAV INTERNAL', 'CAV: REQUESTING OF CERTIFICATION'], Doc_Photocopy: ['PHOTOCOPY'], Doc_Units_Earned: ['UNITS EARNED'],
});
const norm = (value) => String(value || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
const numeric = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;

export function flagsForRegistrarDocument(value) {
  const label = String(value || '').toUpperCase();
  return Object.fromEntries(Object.entries(FLAG_MATCHERS).map(([flag, tokens]) => [flag,
    tokens.some((token) => label.includes(token)) && !(flag === 'Doc_TOR_Regular' && label.includes('COURIER'))]));
}

export function normalizeRegistrarImportRows(rows = []) {
  const seen = new Set();
  return rows.flatMap((source) => {
    const keys = new Map(Object.keys(source || {}).map((key) => [norm(key), key]));
    const get = (key) => source[keys.get(key)];
    const transaction_id = String(get('transaction_id') || '').trim();
    const rawDate = get('request_date');
    const request_date = /^\d{4}-\d{2}-\d{2}/.test(String(rawDate || '')) ? String(rawDate).slice(0, 10)
      : Number.isFinite(Number(rawDate)) && Number(rawDate) > 1
        ? new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(rawDate)) * 86400000).toISOString().slice(0, 10) : '';
    if (!transaction_id || !/^\d{4}-\d{2}-\d{2}$/.test(request_date) || seen.has(transaction_id)) return [];
    seen.add(transaction_id);
    const suppliedFlags = source.doc_flags && typeof source.doc_flags === 'object' ? source.doc_flags : {};
    const doc_flags = Object.fromEntries(DOC_FLAGS.map((flag) => {
      const key = keys.get(norm(flag));
      const shortKey = norm(flag.replace(/^Doc_/, ''));
      const suppliedKey = Object.keys(suppliedFlags).find((item) => norm(item) === shortKey || norm(item) === norm(flag));
      return [flag, ['1', 'true', 'yes', 'y'].includes(String(key ? source[key] : suppliedKey ? suppliedFlags[suppliedKey] : '').trim().toLowerCase())];
    }));
    const bool = (key) => ['1', 'true', 'yes', 'y'].includes(String(get(key) || '').trim().toLowerCase());
    const value = (key, fallback = '') => get(key) ?? fallback;
    return [{
      transaction_id, request_date, primary_document: String(value('primary_document', 'Unspecified')).trim() || 'Unspecified',
      document_count_in_bundle: Math.max(1, numeric(value('document_count_in_bundle'), 1)), doc_flags,
      student_level: String(value('student_level')).trim(), program_or_strand: String(value('program_or_strand')).trim(),
      total_fee_php: Math.max(0, numeric(value('total_fee_php'))), actual_turnaround_days: Math.max(0, numeric(value('actual_turnaround_days'))),
      is_delayed_binary: bool('is_delayed_binary'), requires_9_office_clearance: bool('requires_9_office_clearance'), is_migrated: true,
    }];
  });
}

function dateFor(value) {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  const text = String(value || '');
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString().slice(0, 10) : '';
}
function periodFor(value, granularity) {
  const date = dateFor(value);
  if (!date) return null;
  if (granularity === 'daily') return date;
  if (granularity === 'monthly') return date.slice(0, 7);
  if (granularity === 'yearly') return date.slice(0, 4);
  const start = new Date(`${date}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
  return start.toISOString().slice(0, 10);
}
function matchesDocument(row, selected) {
  if (!selected || selected === 'ALL') return true;
  if (selected.startsWith('Doc_')) return Boolean(row.doc_flags?.[selected]);
  const wanted = String(selected).toLowerCase().replace(/[^a-z0-9]/g, '');
  if (String(row.primary_document || '').toLowerCase().replace(/[^a-z0-9]/g, '') === wanted) return true;
  return Object.entries(row.doc_flags || {}).some(([key, value]) => value && key.toLowerCase().replace(/[^a-z0-9]/g, '') === wanted);
}

export function aggregateRegistrarTransactions(records, { granularity = 'monthly', documentType = 'ALL' } = {}) {
  const selected = records.filter((row) => matchesDocument(row, documentType) && periodFor(row.request_date, granularity));
  const map = new Map(); let documents = 0; let fees = 0; let delayed = 0;
  for (const row of selected) {
    const period = periodFor(row.request_date, granularity);
    const count = documentType && documentType !== 'ALL' ? 1 : numeric(row.document_count_in_bundle, 1);
    const amount = numeric(row.total_fee_php);
    const isDelayed = Boolean(row.is_delayed_binary);
    const bucket = map.get(period) || { period, transactionsCount: 0, documentsCount: 0, feesPhp: 0, delayedCount: 0 };
    bucket.transactionsCount += 1; bucket.documentsCount += count; bucket.feesPhp += amount; bucket.delayedCount += isDelayed ? 1 : 0;
    map.set(period, bucket); documents += count; fees += amount; delayed += isDelayed ? 1 : 0;
  }
  const series = [...map.values()].sort((a, b) => a.period.localeCompare(b.period)).map((row) => ({ ...row, feesPhp: Number(row.feesPhp.toFixed(2)) }));
  const peak = [...series].sort((a, b) => b.transactionsCount - a.transactionsCount || a.period.localeCompare(b.period))[0];
  return {
    summary: { totalTransactions: selected.length, totalDocuments: documents,
      avgBundleSize: selected.length ? Number((documents / selected.length).toFixed(2)) : 0,
      totalFeesPhp: Number(fees.toFixed(2)), delayRatePct: selected.length ? Number((delayed * 100 / selected.length).toFixed(2)) : 0,
      peakPeriod: peak?.period || null },
    kpis: { totalTransactions: selected.length, totalDocuments: documents,
      avgBundleSize: selected.length ? Number((documents / selected.length).toFixed(2)) : 0,
      totalFeesPhp: Number(fees.toFixed(2)), delayRatePct: selected.length ? Number((delayed * 100 / selected.length).toFixed(2)) : 0,
      peakPeriod: peak?.period || null },
    series: series.map((row) => ({ ...row, delayRatePct: row.transactionsCount ? Number((row.delayedCount * 100 / row.transactionsCount).toFixed(2)) : 0 })),
    breakdown: series.map((row) => ({ ...row, delayRatePct: row.transactionsCount ? Number((row.delayedCount * 100 / row.transactionsCount).toFixed(2)) : 0 })),
    documentTypes: [...new Set(records.map((row) => row.primary_document).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
  };
}
