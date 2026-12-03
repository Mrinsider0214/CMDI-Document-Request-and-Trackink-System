'use strict';

const { DOCUMENTARY_STAMP_FEE, FEE_UNITS, MAX_DOCUMENT_QUANTITY } = require('../config/constants');

function moneyToCents(value, field) {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) throw new TypeError(`${field} must be a nonnegative amount.`);
  return Math.round((numeric + Number.EPSILON) * 100);
}

function asMoney(cents) {
  return Number((cents / 100).toFixed(2));
}

function computeFee(catalogRow, requestedQuantity = 1) {
  if (!catalogRow || typeof catalogRow !== 'object') throw new TypeError('A trusted document catalog row is required.');
  const feeUnit = catalogRow.fee_unit;
  if (!FEE_UNITS.includes(feeUnit)) throw new TypeError('Document fee unit is invalid.');
  if (!Number.isInteger(requestedQuantity) || requestedQuantity < 1 || requestedQuantity > MAX_DOCUMENT_QUANTITY) {
    throw new RangeError(`Quantity must be a whole number from 1 to ${MAX_DOCUMENT_QUANTITY}.`);
  }

  const quantity = feeUnit === 'FLAT' ? 1 : requestedQuantity;
  const unitCents = feeUnit === 'NONE' ? 0 : moneyToCents(catalogRow.fee_amount, 'fee_amount');
  const baseFeeCents = feeUnit === 'FLAT' ? unitCents : unitCents * quantity;

  // Documentary stamp amount comes from the server-owned catalog. The canonical
  // charge is ₱30 once when the row is configured to require a stamp.
  const stampConfigured = moneyToCents(catalogRow.doc_stamp_fee || 0, 'doc_stamp_fee');
  const docStampFeeCents = stampConfigured > 0 ? DOCUMENTARY_STAMP_FEE * 100 : 0;
  const totalCents = baseFeeCents + docStampFeeCents;
  const breakdown = [{
    type: 'BASE_FEE',
    description: feeUnit === 'NONE' ? 'No fee specified' : 'Document fee',
    unitAmount: asMoney(unitCents),
    quantity,
    amount: asMoney(baseFeeCents),
    feeUnit,
  }];
  if (docStampFeeCents > 0) {
    breakdown.push({
      type: 'DOCUMENTARY_STAMP',
      description: 'Documentary stamp (once per request)',
      unitAmount: DOCUMENTARY_STAMP_FEE,
      quantity: 1,
      amount: DOCUMENTARY_STAMP_FEE,
      feeUnit: 'FLAT',
    });
  }

  return Object.freeze({
    baseFee: asMoney(baseFeeCents),
    docStampFee: asMoney(docStampFeeCents),
    total: asMoney(totalCents),
    quantity,
    feeUnit,
    noFeeSpecified: feeUnit === 'NONE',
    breakdown: Object.freeze(breakdown),
  });
}

module.exports = { computeFee, DOCUMENTARY_STAMP_FEE };
