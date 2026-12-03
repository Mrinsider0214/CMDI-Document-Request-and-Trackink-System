'use strict';

function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);

  let status = Number(error.status || error.statusCode || 500);
  let code = error.code || 'INTERNAL_SERVER_ERROR';
  let message = error.message || 'An unexpected server error occurred.';

  if (error.name === 'MulterError') {
    status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    code = error.code === 'LIMIT_FILE_SIZE' ? 'UPLOAD_TOO_LARGE' : 'UPLOAD_INVALID';
    message = error.code === 'LIMIT_FILE_SIZE'
      ? 'Each uploaded file must be no larger than 5 MB.'
      : 'The uploaded files could not be accepted.';
  } else if (error.code === 'ER_DUP_ENTRY') {
    status = 409;
    code = 'CONFLICT';
    message = 'A record with the same unique value already exists.';
  } else if (error.code === 'ER_NO_REFERENCED_ROW_2' || error.code === 'ER_CHECK_CONSTRAINT_VIOLATED') {
    status = 400;
    code = 'DATABASE_CONSTRAINT_FAILED';
    message = 'The submitted data violates a required relationship or rule.';
  }

  if (!Number.isInteger(status) || status < 400 || status > 599) status = 500;
  if (status >= 500) {
    console.error({
      message: error.message,
      code: error.code,
      path: req.originalUrl,
      method: req.method,
      stack: process.env.NODE_ENV === 'production' ? undefined : error.stack,
    });
    if (status === 500) {
      code = 'INTERNAL_SERVER_ERROR';
      message = 'An unexpected server error occurred.';
    }
  }

  const responseError = { code, message };
  if (error.details !== undefined) responseError.details = error.details;
  return res.status(status).json({
    success: false,
    error: responseError,
  });
}

module.exports = errorHandler;
