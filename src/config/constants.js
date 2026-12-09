'use strict';

const STAFF_ROLES = Object.freeze([
  'Guidance Counselor',
  'Librarian',
  'OSAS',
  'Research',
  'Cashier / Finance',
  'Program Head',
  'Registrar',
  'I.T.',
  'SUPER_ADMIN',
  'IT_ADMIN',
]);
const REGISTRABLE_STAFF_ROLES = Object.freeze(STAFF_ROLES.filter((role) => !['SUPER_ADMIN', 'IT_ADMIN'].includes(role)));

const SIGNATORIES = Object.freeze([
  'Guidance Counselor',
  'Librarian',
  'OSAS',
  'Research',
  'Cashier / Finance',
  'Program Head',
  'Registrar',
]);

const PORTAL_TYPES = Object.freeze(['student', 'staff']);
const STUDENT_ROLE = 'STUDENT_ALUMNI';
const USER_ROLES = Object.freeze([STUDENT_ROLE, ...STAFF_ROLES]);
const PROGRAM_LEVELS = Object.freeze(['SHS', 'COLLEGE']);
const FEE_UNITS = Object.freeze(['PER_PAGE', 'PER_SEMESTER', 'PER_COPY', 'FLAT', 'NONE']);
const WORKFLOW_STAGES = Object.freeze([
  'SUBMITTED', 'CLEARANCE_CHECK', 'PAYMENT_VERIFICATION', 'PROCESSING', 'READY_FOR_PICKUP',
]);
const CLEARANCE_STATUSES = Object.freeze(['CLEARED', 'PENDING', 'HOLD']);
const RELEASE_WINDOWS = Object.freeze(['09:00-11:00', '14:00-16:00']);
const EMAIL_PATTERN = /^[A-Za-z0-9._%+-]+@cmdi\.edu\.ph$/i;
const TIME_ZONE = 'Asia/Manila';
const DOCUMENTARY_STAMP_FEE = 30;
const MAX_DOCUMENT_QUANTITY = 20;

// Add institution-approved holiday dates in YYYY-MM-DD format. Saturdays and
// Sundays are handled separately by cutoffService.
const NON_WORKING_DAYS = Object.freeze([]);

module.exports = Object.freeze({
  STAFF_ROLES,
  REGISTRABLE_STAFF_ROLES,
  SIGNATORIES,
  PORTAL_TYPES,
  STUDENT_ROLE,
  USER_ROLES,
  PROGRAM_LEVELS,
  FEE_UNITS,
  WORKFLOW_STAGES,
  CLEARANCE_STATUSES,
  RELEASE_WINDOWS,
  EMAIL_PATTERN,
  TIME_ZONE,
  DOCUMENTARY_STAMP_FEE,
  MAX_DOCUMENT_QUANTITY,
  NON_WORKING_DAYS,
});
