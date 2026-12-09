USE cmdi_tracking;

ALTER TABLE users MODIFY role ENUM(
  'STUDENT_ALUMNI','Guidance Counselor','Librarian','OSAS','Research',
  'Cashier / Finance','Program Head','Registrar','I.T.','SUPER_ADMIN','IT_ADMIN'
) NOT NULL;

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

INSERT IGNORE INTO student_master_records (user_id, full_name, student_id, institutional_email, program_level, program)
SELECT id, full_name, school_or_emp_id, email, program_level, strand_or_course
  FROM users WHERE portal_type = 'student' AND is_active = TRUE;

INSERT INTO users (full_name, school_or_emp_id, email, password_hash, portal_type, role)
VALUES ('CMDI Super Admin','ADMIN-001','superadmin@cmdi.edu.ph',
  '$2a$12$jIlZbv3BSY3n58rU.XwCfe1RnPsP8XkSm0n3BTkSFbnEmnPSKYRqi','staff','SUPER_ADMIN')
ON DUPLICATE KEY UPDATE role = 'SUPER_ADMIN', is_active = TRUE;
