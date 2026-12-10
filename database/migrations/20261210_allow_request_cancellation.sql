-- Apply once to existing CMDI databases before deploying request cancellation.
ALTER TABLE document_requests
  MODIFY COLUMN workflow_stage ENUM(
    'SUBMITTED',
    'CLEARANCE_CHECK',
    'PAYMENT_VERIFICATION',
    'PROCESSING',
    'READY_FOR_PICKUP',
    'CANCELLED'
  ) NOT NULL DEFAULT 'SUBMITTED';

ALTER TABLE document_requests
  ADD COLUMN cancelled_at TIMESTAMP NULL AFTER workflow_stage;
