'use strict';

const { PORTAL_TYPES } = require('../config/constants');

module.exports = function requirePortal(expectedPortal) {
  if (!PORTAL_TYPES.includes(expectedPortal)) throw new TypeError('requirePortal expects "student" or "staff".');
  return function portalGuard(req, res, next) {
    if (!req.user) {
      return res.status(401).json({ success: false, error: { code: 'AUTHENTICATION_REQUIRED', message: 'Sign in to continue.' } });
    }
    if (req.user.portalType !== expectedPortal) {
      return res.status(403).json({ success: false, error: { code: 'PORTAL_FORBIDDEN', message: 'This account cannot access this portal.' } });
    }
    return next();
  };
};
