USE cmdi_tracking;

-- Seed only the seven default signatory staff accounts. Workflow tables start empty.
INSERT INTO users (id, full_name, school_or_emp_id, email, password_hash, portal_type, role, program_level, strand_or_course) VALUES
(1,'Alicia Santos','EMP-001','guidance@cmdi.edu.ph','$2b$12$CCCCCCCCCCCCCCCCCCCCC.aNFuLnJDpfCit2UcMXRRsawH6O4VbfG','staff','Guidance Counselor',NULL,NULL),
(2,'Benjamin Cruz','EMP-002','librarian@cmdi.edu.ph','$2b$12$CCCCCCCCCCCCCCCCCCCCC.aNFuLnJDpfCit2UcMXRRsawH6O4VbfG','staff','Librarian',NULL,NULL),
(3,'Carla Reyes','EMP-003','osas@cmdi.edu.ph','$2b$12$CCCCCCCCCCCCCCCCCCCCC.aNFuLnJDpfCit2UcMXRRsawH6O4VbfG','staff','OSAS',NULL,NULL),
(4,'Daniel Flores','EMP-004','research@cmdi.edu.ph','$2b$12$CCCCCCCCCCCCCCCCCCCCC.aNFuLnJDpfCit2UcMXRRsawH6O4VbfG','staff','Research',NULL,NULL),
(5,'Elena Garcia','EMP-005','cashier@cmdi.edu.ph','$2b$12$CCCCCCCCCCCCCCCCCCCCC.aNFuLnJDpfCit2UcMXRRsawH6O4VbfG','staff','Cashier / Finance',NULL,NULL),
(6,'Francis Mendoza','EMP-006','programhead@cmdi.edu.ph','$2b$12$CCCCCCCCCCCCCCCCCCCCC.aNFuLnJDpfCit2UcMXRRsawH6O4VbfG','staff','Program Head',NULL,NULL),
(7,'Gloria Navarro','EMP-007','registrar@cmdi.edu.ph','$2b$12$CCCCCCCCCCCCCCCCCCCCC.aNFuLnJDpfCit2UcMXRRsawH6O4VbfG','staff','Registrar',NULL,NULL);

INSERT INTO users (id, full_name, school_or_emp_id, email, password_hash, portal_type, role, program_level, strand_or_course) VALUES
(8,'CMDI Super Admin','ADMIN-001','superadmin@cmdi.edu.ph','$2a$12$jIlZbv3BSY3n58rU.XwCfe1RnPsP8XkSm0n3BTkSFbnEmnPSKYRqi','staff','SUPER_ADMIN',NULL,NULL);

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

INSERT INTO system_settings (id, cutoff_start, cutoff_end, peak_season_tor, updated_by_user_id) VALUES (1,'08:30:00','12:00:00',FALSE,NULL);
