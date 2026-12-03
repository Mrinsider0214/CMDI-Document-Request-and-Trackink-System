'use strict';

const { USER_ROLES } = require('../config/constants');

module.exports = function requireRoles(...allowedRoles) {
  if (!allowedRoles.length || allowedRoles.some((role) => !USER_ROLES.includes(role))) {
    throw new TypeError('requireRoles needs one or more configured roles.');
  }
  const allowed = new Set(allowedRoles);
  return function roleGuard(req, res, next) {
    if (!req.user) {
      return res.status(401).json({ success: false, error: { code: 'AUTHENTICATION_REQUIRED', message: 'Sign in to continue.' } });
    }
    if (!allowed.has(req.user.role)) {
      return res.status(403).json({ success: false, error: { code: 'ROLE_FORBIDDEN', message: 'Your role cannot perform this action.' } });
    }
    return next();
  };
};
