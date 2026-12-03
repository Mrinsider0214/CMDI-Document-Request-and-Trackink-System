'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const multer = require('multer');
const { Transform, pipeline } = require('node:stream');

const projectRoot = path.resolve(__dirname, '..', '..');
const configuredUploadPath = process.env.UPLOAD_DIR || './uploads';
const uploadDirectory = path.isAbsolute(configuredUploadPath)
  ? configuredUploadPath
  : path.resolve(projectRoot, configuredUploadPath);
fs.mkdirSync(uploadDirectory, { recursive: true });

const ACCEPTED = Object.freeze({
  'application/pdf': '.pdf',
  'image/jpeg': '.jpg',
  'image/png': '.png',
});
const MAX_FILE_SIZE = 5 * 1024 * 1024;

function signatureFor(mimeType) {
  if (mimeType === 'application/pdf') return (data) => data.subarray(0, 5).equals(Buffer.from('%PDF-'));
  if (mimeType === 'image/jpeg') return (data) => data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  if (mimeType === 'image/png') return (data) => data.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]));
  return () => false;
}

const storage = {
  _handleFile(req, file, callback) {
    const filename = `${crypto.randomUUID()}${ACCEPTED[file.mimetype] || ''}`;
    const destination = uploadDirectory;
    const targetPath = path.join(destination, filename);
    const minimumBytes = file.mimetype === 'application/pdf' ? 5 : file.mimetype === 'image/png' ? 8 : 3;
    const matchesSignature = signatureFor(file.mimetype);
    let prefix = Buffer.alloc(0);
    let verified = false;
    const inspect = new Transform({
      transform(chunk, encoding, done) {
        if (verified) return done(null, chunk);
        prefix = Buffer.concat([prefix, chunk]);
        if (prefix.length < minimumBytes) return done();
        if (!matchesSignature(prefix)) {
          const error = new Error('The uploaded file content does not match its declared PDF/JPG/PNG type.');
          error.status = 400;
          error.code = 'UPLOAD_CONTENT_INVALID';
          return done(error);
        }
        verified = true;
        return done(null, prefix);
      },
      flush(done) {
        if (!verified) {
          const error = new Error('The uploaded file is empty or has an invalid file signature.');
          error.status = 400;
          error.code = 'UPLOAD_CONTENT_INVALID';
          return done(error);
        }
        return done();
      },
    });
    const output = fs.createWriteStream(targetPath, { flags: 'wx', mode: 0o600 });
    pipeline(file.stream, inspect, output, (error) => {
      if (error) {
        fs.rm(targetPath, { force: true }, () => callback(error));
        return;
      }
      callback(null, { destination, filename, path: targetPath, size: output.bytesWritten });
    });
  },
  _removeFile(req, file, callback) {
    fs.rm(file.path, { force: true }, callback);
  },
};

const fileFilter = (req, file, callback) => {
  const expectedExtension = ACCEPTED[file.mimetype];
  const suppliedExtension = path.extname(file.originalname || '').toLowerCase();
  const extensionMatches = expectedExtension === '.jpg'
    ? ['.jpg', '.jpeg'].includes(suppliedExtension)
    : suppliedExtension === expectedExtension;
  if (!expectedExtension || !extensionMatches) {
    const error = new Error('Only PDF, JPG, and PNG uploads are accepted.');
    error.status = 400;
    error.code = 'UPLOAD_TYPE_NOT_ALLOWED';
    return callback(error);
  }
  return callback(null, true);
};

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: MAX_FILE_SIZE, files: 10, fields: 40, parts: 50 },
});

module.exports = upload;
module.exports.uploadDirectory = uploadDirectory;
module.exports.MAX_FILE_SIZE = MAX_FILE_SIZE;
module.exports.ACCEPTED_MIME_TYPES = Object.freeze(Object.keys(ACCEPTED));
