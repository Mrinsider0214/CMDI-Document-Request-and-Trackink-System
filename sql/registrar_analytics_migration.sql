USE cmdi_tracking;

CREATE TABLE IF NOT EXISTS registrar_analytics_transactions (
  transaction_id VARCHAR(80) NOT NULL,
  request_date DATE NOT NULL,
  primary_document VARCHAR(255) NOT NULL,
  document_count_in_bundle DECIMAL(10,2) NOT NULL DEFAULT 1,
  doc_flags JSON NOT NULL,
  student_level VARCHAR(80) NULL,
  program_or_strand VARCHAR(160) NULL,
  total_fee_php DECIMAL(12,2) NOT NULL DEFAULT 0,
  actual_turnaround_days DECIMAL(10,2) NOT NULL DEFAULT 0,
  is_delayed_binary BOOLEAN NOT NULL DEFAULT FALSE,
  requires_9_office_clearance BOOLEAN NOT NULL DEFAULT FALSE,
  is_migrated BOOLEAN NOT NULL DEFAULT TRUE,
  source_batch VARCHAR(255) NOT NULL,
  source_payload JSON NULL,
  imported_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (transaction_id),
  KEY idx_registrar_analytics_date (request_date),
  KEY idx_registrar_analytics_document (primary_document),
  KEY idx_registrar_analytics_source (is_migrated)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
