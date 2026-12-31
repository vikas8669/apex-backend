import { v2 as cloudinary } from 'cloudinary';
import { env } from './env';

export type MediaAssetSubject =
  | 'student_photo'
  | 'teacher_photo'
  | 'institute_logo';

export const ALLOWED_MEDIA_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

export const MAX_MEDIA_FILE_BYTES = 5 * 1024 * 1024; // 5 MB

export function configureCloudinary(): boolean {
  if (!env.isCloudinaryConfigured) {
    return false;
  }
  cloudinary.config({
    cloud_name: env.cloudinaryCloudName,
    api_key: env.cloudinaryApiKey,
    api_secret: env.cloudinaryApiSecret,
    secure: true,
  });
  return true;
}

export function getCloudinaryClient() {
  configureCloudinary();
  return cloudinary;
}

export function folderForMediaSubject(subject: MediaAssetSubject): string {
  const base = env.cloudinaryUploadFolder.replace(/\/+$/, '');
  switch (subject) {
    case 'student_photo':
      return `${base}/students/profiles`;
    case 'teacher_photo':
      return `${base}/teachers/profiles`;
    case 'institute_logo':
      return `${base}/institute/logos`;
  }
}

export function buildSignedUploadParams(params: {
  readonly subject: MediaAssetSubject;
  readonly entityId: string;
  readonly timestampSec?: number;
}) {
  const timestamp = params.timestampSec ?? Math.floor(Date.now() / 1000);
  const folder = folderForMediaSubject(params.subject);
  const publicId = `${params.subject}-${params.entityId}`;

  if (!env.isCloudinaryConfigured) {
    return null;
  }

  configureCloudinary();
  const signature = cloudinary.utils.api_sign_request(
    {
      folder,
      public_id: publicId,
      overwrite: true,
      timestamp,
    },
    env.cloudinaryApiSecret,
  );

  return {
    cloudName: env.cloudinaryCloudName,
    apiKey: env.cloudinaryApiKey,
    timestamp,
    folder,
    publicId,
    signature,
    uploadUrl: `https://api.cloudinary.com/v1_1/${encodeURIComponent(env.cloudinaryCloudName)}/image/upload`,
  };
}
