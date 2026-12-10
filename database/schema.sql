CREATE DATABASE IF NOT EXISTS cmdi_tracking
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
USE cmdi_tracking;

CREATE TABLE IF NOT EXISTS users (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  full_name VARCHAR(160) NOT NULL,
  school_or_emp_id VARCHAR(64) NOT NULL,
  email VARCHAR(254) NOT NULL,
  password_hash VARCHAR(60) NOT NULL,
  portal_type ENUM('student','staff') NOT NULL,
  role ENUM('STUDENT_ALUMNI','Guidance Counselor','Librarian','OSAS','Research','Cashier / Finance','Program Head','Registrar','I.T.','SUPER_ADMIN','IT_ADMIN') NOT NULL,
  program_level ENUM('SHS','COLLEGE') NULL,
  strand_or_course VARCHAR(120) NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_email (email),
  UNIQUE KEY uq_users_portal_school_emp_id (portal_type, school_or_emp_id),
  KEY idx_users_portal_role (portal_type, role),
  CONSTRAINT chk_users_cmdi_email CHECK (
    email LIKE '%@cmdi.edu.ph' AND REGEXP_LIKE(email, '^[A-Za-z0-9._%+-]+@cmdi\\.edu\\.ph$', 'i')
  ),
  CONSTRAINT chk_users_portal_role CHECK (
    (portal_type = 'student' AND role = 'STUDENT_ALUMNI' AND program_level IS NOT NULL)
    OR (portal_type = 'staff' AND role <> 'STUDENT_ALUMNI' AND program_level IS NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS student_master_records (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id BIGINT UNSIGNED NULL,
  full_name VARCHAR(160) NOT NULL,
  student_id VARCHAR(64) NOT NULL,
  institutional_email VARCHAR(254) NOT NULL,
  program_level ENUM('SHS','COLLEGE') NOT NULL,
  program VARCHAR(120) NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by_user_id BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_student_master_student_id (student_id),
  UNIQUE KEY uq_student_master_email (institutional_email),
  UNIQUE KEY uq_student_master_user (user_id),
  KEY idx_student_master_active (is_active),
  CONSTRAINT fk_student_master_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_student_master_creator FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_student_master_email CHECK (institutional_email LIKE '%@cmdi.edu.ph')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS student_master_tombstones (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  student_id VARCHAR(64) NULL,
  institutional_email VARCHAR(254) NULL,
  deleted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted_by_user_id BIGINT UNSIGNED NULL,
  PRIMARY KEY (id),
  KEY idx_student_tombstone_student_id (student_id),
  KEY idx_student_tombstone_email (institutional_email),
  CONSTRAINT fk_student_tombstone_actor FOREIGN KEY (deleted_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_student_tombstone_identity CHECK (student_id IS NOT NULL OR institutional_email IS NOT NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS document_catalog (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  code VARCHAR(32) NOT NULL,
  name VARCHAR(180) NOT NULL,
  processing_days_label VARCHAR(160) NOT NULL,
  fee_amount DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  fee_unit ENUM('PER_PAGE','PER_SEMESTER','PER_COPY','FLAT','NONE') NOT NULL,
  doc_stamp_fee DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  eligible_program ENUM('SHS','COLLEGE','BOTH') NOT NULL,
  processor_role ENUM('REGISTRAR','GUIDANCE') NOT NULL,
  requires_clearance BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (id),
  UNIQUE KEY uq_document_catalog_code (code),
  KEY idx_document_catalog_eligibility (eligible_program),
  CONSTRAINT chk_catalog_nonnegative_fees CHECK (fee_amount >= 0 AND doc_stamp_fee >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS clearance_records (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  student_user_id BIGINT UNSIGNED NOT NULL,
  signatory_role ENUM('Guidance Counselor','Librarian','OSAS','Research','Cashier / Finance','Program Head','Registrar') NOT NULL,
  status ENUM('CLEARED','PENDING','HOLD') NOT NULL DEFAULT 'PENDING',
  remarks VARCHAR(1000) NULL,
  acted_by_user_id BIGINT UNSIGNED NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_clearance_student_signatory (student_user_id, signatory_role),
  KEY idx_clearance_signatory_role (signatory_role),
  KEY idx_clearance_status (status),
  CONSTRAINT fk_clearance_student FOREIGN KEY (student_user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_clearance_actor FOREIGN KEY (acted_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_clearance_hold_remarks CHECK (status <> 'HOLD' OR (remarks IS NOT NULL AND CHAR_LENGTH(TRIM(remarks)) > 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS document_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  tracking_code VARCHAR(32) NOT NULL,
  student_user_id BIGINT UNSIGNED NOT NULL,
  document_id BIGINT UNSIGNED NOT NULL,
  quantity SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  computed_total_fee DECIMAL(10,2) NOT NULL DEFAULT 0.00,
  claiming_mode ENUM('SELF','REPRESENTATIVE') NOT NULL DEFAULT 'SELF',
  auth_letter_ref VARCHAR(512) NULL,
  rep_id_ref VARCHAR(512) NULL,
  student_id_ref VARCHAR(512) NULL,
  payment_proof_ref VARCHAR(512) NULL,
  payment_verified BOOLEAN NOT NULL DEFAULT FALSE,
  workflow_stage ENUM('SUBMITTED','CLEARANCE_CHECK','PAYMENT_VERIFICATION','PROCESSING','READY_FOR_PICKUP','CANCELLED') NOT NULL DEFAULT 'SUBMITTED',
  cancelled_at TIMESTAMP NULL,
  queued_for_next_day BOOLEAN NOT NULL DEFAULT FALSE,
  urgent_flag BOOLEAN NOT NULL DEFAULT FALSE,
  release_window ENUM('09:00-11:00','14:00-16:00') NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_document_requests_tracking_code (tracking_code),
  KEY idx_document_requests_student_user_id (student_user_id),
  KEY idx_document_requests_workflow_stage (workflow_stage),
  KEY idx_document_requests_created_at (created_at),
  CONSTRAINT fk_requests_student FOREIGN KEY (student_user_id) REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT fk_requests_document FOREIGN KEY (document_id) REFERENCES document_catalog(id) ON DELETE RESTRICT,
  CONSTRAINT chk_requests_quantity CHECK (quantity >= 1),
  CONSTRAINT chk_requests_nonnegative_fee CHECK (computed_total_fee >= 0),
  CONSTRAINT chk_requests_representative_docs CHECK (
    claiming_mode <> 'REPRESENTATIVE' OR
    (auth_letter_ref IS NOT NULL AND rep_id_ref IS NOT NULL AND student_id_ref IS NOT NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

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

CREATE TABLE IF NOT EXISTS system_settings (
  id TINYINT UNSIGNED NOT NULL,
  cutoff_start TIME NOT NULL DEFAULT '08:30:00',
  cutoff_end TIME NOT NULL DEFAULT '12:00:00',
  peak_season_tor BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by_user_id BIGINT UNSIGNED NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  CONSTRAINT fk_settings_updated_by FOREIGN KEY (updated_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT chk_settings_singleton CHECK (id = 1),
  CONSTRAINT chk_settings_cutoff_order CHECK (cutoff_start < cutoff_end)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  actor_user_id BIGINT UNSIGNED NULL,
  actor_portal ENUM('student','staff') NULL,
  actor_role VARCHAR(40) NULL,
  action VARCHAR(100) NOT NULL,
  target_type VARCHAR(80) NOT NULL,
  target_id VARCHAR(80) NULL,
  details JSON NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_audit_actor_created (actor_user_id, created_at),
  KEY idx_audit_target (target_type, target_id),
  CONSTRAINT fk_audit_actor FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
