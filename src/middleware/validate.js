'use strict';

const { validationResult } = require('express-validator');
const { EMAIL_PATTERN } = require('../config/constants');

function normalizeInstitutionalEmail(value) {
  if (typeof value !== 'string') return value;
  return value.trim().toLowerCase();
}

function validateInstitutionalEmail(field = 'email') {
  const { body } = require('express-validator');
  return body(field)
    .customSanitizer(normalizeInstitutionalEmail)
    .isString().withMessage('Email must be a string.')
    .bail()
    .matches(EMAIL_PATTERN).withMessage('Use a valid institutional email ending in @cmdi.edu.ph.');
}

function validateRequest(req, res, next) {
  const result = validationResult(req);
  if (result.isEmpty()) return next();
  return res.status(400).json({
    success: false,
    error: {
      code: 'VALIDATION_FAILED',
      message: 'One or more fields are invalid.',
      details: result.array({ onlyFirstError: true }).map(({ path, param, msg, location }) => ({
        field: path || param,
        location,
        message: msg,
      })),
    },
  });
}

const passwordRules = (field = 'password') => {
  const { body } = require('express-validator');
  return body(field)
    .isString().withMessage('Password must be a string.')
    .bail()
    .isLength({ min: 10, max: 72 }).withMessage('Password must be between 10 and 72 characters.')
    .matches(/[a-z]/).withMessage('Password must include a lowercase letter.')
    .matches(/[A-Z]/).withMessage('Password must include an uppercase letter.')
    .matches(/[0-9]/).withMessage('Password must include a digit.')
    .matches(/[^A-Za-z0-9]/).withMessage('Password must include a symbol.');
};

module.exports = validateRequest;
module.exports.validateRequest = validateRequest;
module.exports.validateInstitutionalEmail = validateInstitutionalEmail;
module.exports.normalizeInstitutionalEmail = normalizeInstitutionalEmail;
module.exports.passwordRules = passwordRules;
