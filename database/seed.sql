USE cmdi_tracking;

-- Demo-only bcrypt hash (cost 12); plaintext is documented in README.md.
INSERT INTO users (id, full_name, school_or_emp_id, email, password_hash, portal_type, role, program_level, strand_or_course) VALUES
(1,'Alicia Santos','EMP-001','guidance@cmdi.edu.ph','$2b$12$CCCCCCCCCCCCCCCCCCCCC.aNFuLnJDpfCit2UcMXRRsawH6O4VbfG','staff','Guidance Counselor',NULL,NULL),
(2,'Benjamin Cruz','EMP-002','librarian@cmdi.edu.ph','$2b$12$CCCCCCCCCCCCCCCCCCCCC.aNFuLnJDpfCit2UcMXRRsawH6O4VbfG','staff','Librarian',NULL,NULL),
(3,'Carla Reyes','EMP-003','osas@cmdi.edu.ph','$2b$12$CCCCCCCCCCCCCCCCCCCCC.aNFuLnJDpfCit2UcMXRRsawH6O4VbfG','staff','OSAS',NULL,NULL),
(4,'Daniel Flores','EMP-004','research@cmdi.edu.ph','$2b$12$CCCCCCCCCCCCCCCCCCCCC.aNFuLnJDpfCit2UcMXRRsawH6O4VbfG','staff','Research',NULL,NULL),
(5,'Elena Garcia','EMP-005','cashier@cmdi.edu.ph','$2b$12$CCCCCCCCCCCCCCCCCCCCC.aNFuLnJDpfCit2UcMXRRsawH6O4VbfG','staff','Cashier / Finance',NULL,NULL),
(6,'Francis Mendoza','EMP-006','programhead@cmdi.edu.ph','$2b$12$CCCCCCCCCCCCCCCCCCCCC.aNFuLnJDpfCit2UcMXRRsawH6O4VbfG','staff','Program Head',NULL,NULL),
(7,'Gloria Navarro','EMP-007','registrar@cmdi.edu.ph','$2b$12$CCCCCCCCCCCCCCCCCCCCC.aNFuLnJDpfCit2UcMXRRsawH6O4VbfG','staff','Registrar',NULL,NULL),
(8,'Hector Lim','EMP-008','it@cmdi.edu.ph','$2b$12$CCCCCCCCCCCCCCCCCCCCC.aNFuLnJDpfCit2UcMXRRsawH6O4VbfG','staff','I.T.',NULL,NULL),
(9,'Iris Dela Cruz','SHS-2026-001','iris.delacruz@cmdi.edu.ph','$2b$12$CCCCCCCCCCCCCCCCCCCCC.aNFuLnJDpfCit2UcMXRRsawH6O4VbfG','student','STUDENT_ALUMNI','SHS','STEM'),
(10,'Joshua Villanueva','SHS-2026-002','joshua.villanueva@cmdi.edu.ph','$2b$12$CCCCCCCCCCCCCCCCCCCCC.aNFuLnJDpfCit2UcMXRRsawH6O4VbfG','student','STUDENT_ALUMNI','SHS','ABM'),
(11,'Katrina Bautista','COL-2026-001','katrina.bautista@cmdi.edu.ph','$2b$12$CCCCCCCCCCCCCCCCCCCCC.aNFuLnJDpfCit2UcMXRRsawH6O4VbfG','student','STUDENT_ALUMNI','COLLEGE','BSIS'),
(12,'Luis Aquino','COL-2026-002','luis.aquino@cmdi.edu.ph','$2b$12$CCCCCCCCCCCCCCCCCCCCC.aNFuLnJDpfCit2UcMXRRsawH6O4VbfG','student','STUDENT_ALUMNI','COLLEGE','BSIS'),
(13,'Maria Torres','COL-2026-003','maria.torres@cmdi.edu.ph','$2b$12$CCCCCCCCCCCCCCCCCCCCC.aNFuLnJDpfCit2UcMXRRsawH6O4VbfG','student','STUDENT_ALUMNI','COLLEGE','BSIS');

INSERT INTO document_catalog (id, code, name, processing_days_label, fee_amount, fee_unit, doc_stamp_fee, eligible_program, processor_role, requires_clearance) VALUES
(1,'CERT-COMPLETION','Certification (Completion / Enrollment)','7 working days',100.00,'PER_PAGE',0.00,'BOTH','REGISTRAR',FALSE),
(2,'REQUEST-LETTER','Request Letter (Form 137 / TOR from previous school)','1 working day',0.00,'NONE',0.00,'BOTH','REGISTRAR',FALSE),
(3,'UNITS-EARNED','Units Earned (Succeeding Request)','7 working days',135.00,'PER_PAGE',0.00,'COLLEGE','REGISTRAR',FALSE),
(4,'CAV-CERT','CAV: Requesting of Certification','1 working day',50.00,'PER_PAGE',0.00,'COLLEGE','REGISTRAR',FALSE),
(5,'CAV-CHED','CAV: Processing of Documents to CHED','2 months (CHED processing)',200.00,'FLAT',0.00,'COLLEGE','REGISTRAR',FALSE),
(6,'CAV-CTC','CAV: Certified True Copy Authentication','1 working day',20.00,'PER_PAGE',0.00,'BOTH','REGISTRAR',FALSE),
(7,'COR-SUCCEEDING','Certificate of Registration (COR, succeeding copy)','2 working days',135.00,'PER_SEMESTER',0.00,'BOTH','REGISTRAR',FALSE),
(8,'PHOTOCOPY-SUBMITTED','Photocopy of Submitted Documents','1 working day',20.00,'PER_COPY',0.00,'BOTH','REGISTRAR',FALSE),
(9,'GRADES-GWA','Copy of Grades / GWA (succeeding request / current semester)','7 working days; 2nd request fee',65.00,'PER_SEMESTER',0.00,'COLLEGE','REGISTRAR',FALSE),
(10,'HONORABLE-DISMISSAL','Honorable Dismissal / Transfer Credential','Same day with TOR',65.00,'PER_PAGE',0.00,'COLLEGE','REGISTRAR',FALSE),
(11,'TOR','Transcript of Records (TOR)','15 working days (Regular) / 16–60 working days (Peak)',135.00,'PER_PAGE',30.00,'COLLEGE','REGISTRAR',TRUE),
(12,'FORM-137','Form 137','3 working days',0.00,'NONE',0.00,'SHS','REGISTRAR',FALSE),
(13,'DIPLOMA-SUCCEEDING','Diploma (Succeeding Request)','Depends on availability',500.00,'FLAT',0.00,'BOTH','REGISTRAR',TRUE),
(14,'GOOD-MORAL','Good Moral Certificate','2 to 3 working days',65.00,'PER_PAGE',30.00,'BOTH','GUIDANCE',FALSE);

INSERT INTO system_settings (id, cutoff_start, cutoff_end, peak_season_tor, updated_by_user_id) VALUES (1,'08:30:00','12:00:00',FALSE,8);

-- Seven signatory records per student; all start PENDING, then representative demo states override selected records.
INSERT INTO clearance_records (student_user_id, signatory_role, status) VALUES
(9,'Guidance Counselor','PENDING'),(9,'Librarian','PENDING'),(9,'OSAS','PENDING'),(9,'Research','PENDING'),(9,'Cashier / Finance','PENDING'),(9,'Program Head','PENDING'),(9,'Registrar','PENDING'),
(10,'Guidance Counselor','PENDING'),(10,'Librarian','PENDING'),(10,'OSAS','PENDING'),(10,'Research','PENDING'),(10,'Cashier / Finance','PENDING'),(10,'Program Head','PENDING'),(10,'Registrar','PENDING'),
(11,'Guidance Counselor','CLEARED'),(11,'Librarian','CLEARED'),(11,'OSAS','CLEARED'),(11,'Research','CLEARED'),(11,'Cashier / Finance','CLEARED'),(11,'Program Head','CLEARED'),(11,'Registrar','CLEARED'),
(12,'Guidance Counselor','CLEARED'),(12,'Librarian','HOLD'),(12,'OSAS','CLEARED'),(12,'Research','HOLD'),(12,'Cashier / Finance','PENDING'),(12,'Program Head','PENDING'),(12,'Registrar','PENDING'),
(13,'Guidance Counselor','PENDING'),(13,'Librarian','PENDING'),(13,'OSAS','PENDING'),(13,'Research','PENDING'),(13,'Cashier / Finance','PENDING'),(13,'Program Head','PENDING'),(13,'Registrar','PENDING');
UPDATE clearance_records SET remarks='Unreturned library book' WHERE student_user_id=12 AND signatory_role='Librarian';
UPDATE clearance_records SET remarks='Pending research requirement' WHERE student_user_id=12 AND signatory_role='Research';
UPDATE clearance_records SET acted_by_user_id=1 WHERE student_user_id=12 AND signatory_role IN ('Librarian','Research');
UPDATE clearance_records SET acted_by_user_id=1, updated_at=CURRENT_TIMESTAMP WHERE student_user_id=11;

INSERT INTO document_requests (id, tracking_code, student_user_id, document_id, quantity, computed_total_fee, claiming_mode, workflow_stage, queued_for_next_day, urgent_flag, payment_verified, release_window, created_at) VALUES
(1,'CMDI-2026-000101',9,1,1,100.00,'SELF','SUBMITTED',TRUE,FALSE,FALSE,NULL,'2026-11-30 12:15:00'),
(2,'CMDI-2026-000102',10,14,1,95.00,'SELF','CLEARANCE_CHECK',FALSE,TRUE,FALSE,NULL,'2026-11-30 09:45:00'),
(3,'CMDI-2026-000103',11,11,2,300.00,'REPRESENTATIVE','PAYMENT_VERIFICATION',FALSE,FALSE,FALSE,NULL,'2026-11-30 10:10:00'),
(4,'CMDI-2026-000104',11,3,1,135.00,'SELF','PROCESSING',FALSE,FALSE,TRUE,'09:00-11:00','2026-11-27 09:00:00'),
(5,'CMDI-2026-000105',11,13,1,500.00,'SELF','READY_FOR_PICKUP',FALSE,FALSE,TRUE,'14:00-16:00','2026-11-26 11:30:00');
UPDATE document_requests SET auth_letter_ref='demo/auth-letter.pdf', rep_id_ref='demo/representative-id.png', student_id_ref='demo/student-id.png', payment_proof_ref='demo/payment-proof.pdf' WHERE id=3;

INSERT INTO audit_logs (actor_user_id, actor_portal, actor_role, action, target_type, target_id, details) VALUES
(8,'staff','I.T.','SEED_SETTINGS','system_settings','1',JSON_OBJECT('cutoff_start','08:30:00','cutoff_end','12:00:00')),
(9,'student','STUDENT_ALUMNI','SEED_REQUEST','document_request','1',JSON_OBJECT('tracking_code','CMDI-2026-000101')),
(11,'student','STUDENT_ALUMNI','SEED_REQUEST','document_request','5',JSON_OBJECT('tracking_code','CMDI-2026-000105','stage','READY_FOR_PICKUP'));
