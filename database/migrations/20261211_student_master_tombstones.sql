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
