import multer from 'multer';
import {
  ALLOWED_MEDIA_MIME_TYPES,
  MAX_MEDIA_FILE_BYTES,
} from '../config/cloudinary';
import { AppError } from '../utils/app-error';

export function verifyImageMagicBytes(buffer: Buffer, mimeType: string): boolean {
  if (buffer.length < 12) return false;

  if (mimeType === 'image/jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    return (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    );
  }
  if (mimeType === 'image/webp') {
    return (
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

export const mediaUploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_MEDIA_FILE_BYTES,
    files: 1,
  },
  fileFilter(_req, file, cb) {
    if (!ALLOWED_MEDIA_MIME_TYPES.has(file.mimetype)) {
      cb(
        AppError.validation(
          'Only JPEG, PNG, and WEBP image files are permitted.',
        ),
      );
      return;
    }
    cb(null, true);
  },
});
