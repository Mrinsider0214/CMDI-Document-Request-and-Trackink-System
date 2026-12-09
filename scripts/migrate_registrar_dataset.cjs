const fs = require("node:fs");
const path = require("node:path");
const XLSX = require("xlsx");

const FILE_PATH = process.argv[2] || "CMDI_Bay_Full_AY_DataMining_Dataset_Fixed.xlsx";
const SHEET_NAME = process.argv[3] || "Full_AY_Transactions";
const API_URL = process.env.MIGRATION_API_URL || "http://localhost:3000/api/registrar/migration/import";
const MIGRATION_SECRET_KEY = String(process.env.MIGRATION_SECRET_KEY || "").trim();
const BATCH_SIZE = Number(process.env.MIGRATION_BATCH_SIZE || 250);

const DOC_COLUMNS = [
  "Doc_Certification",
  "Doc_Request_Letter",
  "Doc_Units_Earned",
  "Doc_CAV_Internal",
  "Doc_CAV_CHED",
  "Doc_Certified_True_Copy",
  "Doc_COR",
  "Doc_Photocopy",
  "Doc_Copy_of_Grades",
  "Doc_Honorable_Dismissal",
  "Doc_TOR_Regular",
  "Doc_TOR_Courier",
  "Doc_Form_137",
  "Doc_Diploma",
  "Doc_Good_Moral",
];

function formatDate(value) {
  if (!value) return null;
  if (typeof value === "number") {
    const parsed = XLSX.SSF.parse_date_code(value);
    if (parsed) {
      const mm = String(parsed.m).padStart(2, "0");
      const dd = String(parsed.d).padStart(2, "0");
      return `${parsed.y}-${mm}-${dd}`;
    }
  }
  const str = String(value).trim();
  const match = str.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match) return match[1];
  const d = new Date(str);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

function toInt(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function toFloat(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function transformRow(row, sourceBatch) {
  const docFlags = {};
  for (const col of DOC_COLUMNS) {
    const key = col.replace(/^Doc_/, "").toLowerCase();
    docFlags[key] = toInt(row[col], 0);
  }

  return {
    transaction_id: String(row.Transaction_ID ?? "").trim(),
    request_date: formatDate(row.Request_Date),
    month: String(row.Month ?? "").trim(),
    day_of_week: String(row.Day_of_Week ?? "").trim(),
    academic_period: String(row.Academic_Period ?? "").trim(),
    season_type: String(row.Season_Type ?? "").trim(),
    request_time: String(row.Request_Time ?? "").trim(),
    after_12nn_cutoff: toInt(row.After_12NN_Cutoff, 0),
    student_level: String(row.Student_Level ?? "").trim(),
    program_or_strand: String(row.Program_or_Strand ?? "").trim(),
    year_level_status: String(row.Year_Level_Status ?? "").trim(),
    event_trigger_purpose: String(row.Event_Trigger_Purpose ?? "").trim(),
    requested_by: String(row.Requested_By ?? "").trim(),
    documents_requested_bundle: String(row.Documents_Requested_Bundle ?? "").trim(),
    primary_document: String(row.Primary_Document ?? "").trim(),
    document_count_in_bundle: toInt(row.Document_Count_in_Bundle, 1),
    total_pages: toInt(row.Total_Pages, 0),
    requires_9_office_clearance: toInt(row.Requires_9_Office_Clearance, 0),
    clearance_completion_days: toInt(row.Clearance_Completion_Days, 0),
    offices_involved_count: toInt(row.Offices_Involved_Count, 0),
    total_fee_php: toFloat(row.Total_Fee_PHP, 0),
    standard_processing_days: toInt(row.Standard_Processing_Days, 0),
    actual_turnaround_days: toInt(row.Actual_Turnaround_Days, 0),
    release_date: formatDate(row.Release_Date),
    delay_status: String(row.Delay_Status ?? "").trim(),
    is_delayed_binary: toInt(row.Is_Delayed_Binary, 0),
    doc_flags: docFlags,
    is_migrated: true,
    source_batch: sourceBatch,
  };
}

function buildHeaders() {
  const headers = { "Content-Type": "application/json" };
  if (MIGRATION_SECRET_KEY) {
    headers["x-migration-key"] = MIGRATION_SECRET_KEY;
  }
  return headers;
}

async function runMigration() {
  const resolvedPath = path.resolve(FILE_PATH);
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`File not found: ${resolvedPath}`);
  }

  const workbook = XLSX.readFile(resolvedPath);
  const sheet = workbook.Sheets[SHEET_NAME];
  if (!sheet) {
    throw new Error(`Sheet "${SHEET_NAME}" not found. Available: ${workbook.SheetNames.join(", ")}`);
  }

  const rawRows = XLSX.utils.sheet_to_json(sheet, { defval: "" });
  const sourceBatch = `${path.basename(resolvedPath)}#${SHEET_NAME}`;
  const records = rawRows
    .map((r) => transformRow(r, sourceBatch))
    .filter((rec) => rec.transaction_id && rec.request_date);

  console.log(`Loaded ${records.length} valid rows from ${sourceBatch}. Sending in batches of ${BATCH_SIZE}...`);

  let totalUpserted = 0;
  for (let i = 0; i < records.length; i += BATCH_SIZE) {
    const batch = records.slice(i, i + BATCH_SIZE);
    const batchNumber = Math.floor(i / BATCH_SIZE) + 1;
    const totalBatches = Math.ceil(records.length / BATCH_SIZE);

    const response = await fetch(API_URL, {
      method: "POST",
      headers: buildHeaders(),
      body: JSON.stringify({
        source_file: path.basename(resolvedPath),
        sheet_name: SHEET_NAME,
        source_batch: sourceBatch,
        upsert_key: "transaction_id",
        is_migrated: true,
        records: batch,
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Batch ${batchNumber}/${totalBatches} failed (${response.status}): ${errorText}`);
    }

    const result = await response.json().catch(() => ({}));
    const batchCount = Number(result?.data?.upserted ?? result?.upserted ?? batch.length);
    totalUpserted += batchCount;
    console.log(`Batch ${batchNumber}/${totalBatches} synced (${batchCount} records).`);
  }

  console.log(`Migration complete. Total records synced: ${totalUpserted}.`);
}

runMigration().catch((err) => {
  console.error("Migration error:", err.message);
  process.exitCode = 1;
});