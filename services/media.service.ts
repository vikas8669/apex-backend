import {
  ALLOWED_MEDIA_MIME_TYPES,
  MAX_MEDIA_FILE_BYTES,
  buildSignedUploadParams,
  folderForMediaSubject,
  getCloudinaryClient,
  type MediaAssetSubject,
} from '../config/cloudinary';
import { env } from '../config/env';
import type { AuthenticatedActor } from '../middleware/auth.middleware';
import { verifyImageMagicBytes } from '../middleware/upload.middleware';
import { InstituteModel } from '../models/institute.model';
import { MediaAssetModel } from '../models/media.model';
import { UserModel } from '../models/user.model';
import { AppError } from '../utils/app-error';
import { runInTransaction } from '../utils/transaction';
import { recordAuditLog } from './audit.service';
import type { RequestTraceContext } from './auth.service';

async function assertMediaPermissionAndTarget(
  actor: AuthenticatedActor,
  subject: MediaAssetSubject,
  ownerEntityId: string,
): Promise<void> {
  if (subject === 'institute_logo') {
    if (actor.role !== 'admin') {
      throw AppError.forbidden('Only administrators can manage institute logos.');
    }
    if (ownerEntityId !== actor.instituteId) {
      const institute = await InstituteModel.findById(ownerEntityId).select('_id').lean();
      if (!institute || String(institute._id) !== actor.instituteId) {
        throw AppError.forbidden('Cannot manage logo for a different institute.');
      }
    }
    return;
  }

  if (subject === 'teacher_photo') {
    const teacher = await UserModel.findOne({
      _id: ownerEntityId,
      instituteId: actor.instituteId,
      role: 'teacher',
    })
      .select('_id')
      .lean();
    if (!teacher) {
      throw AppError.notFound('Target teacher record not found.');
    }
    if (actor.role !== 'admin' && !(actor.role === 'teacher' && actor.userId === ownerEntityId)) {
      throw AppError.forbidden('Not authorized to replace or delete this teacher photo.');
    }
    return;
  }

  // student_photo
  const student = await UserModel.findOne({
    _id: ownerEntityId,
    instituteId: actor.instituteId,
    role: 'student',
  })
    .select('_id classId')
    .lean();
  if (!student) {
    throw AppError.notFound('Target student record not found.');
  }

  if (actor.role === 'admin') return;
  if (actor.role === 'student' && actor.userId === ownerEntityId) return;
  if (actor.role === 'teacher') {
    const teacher = await UserModel.findById(actor.userId)
      .select('assignedClassIds')
      .lean();
    if (student.classId && teacher?.assignedClassIds.includes(student.classId)) {
      return;
    }
  }

  throw AppError.forbidden('Not authorized to manage this student photo.');
}

async function applyMediaReferenceToOwner(
  subject: MediaAssetSubject,
  ownerEntityId: string,
  instituteId: string,
  publicId: string | null,
  secureUrl: string | null,
  session: import('mongoose').ClientSession | null,
): Promise<void> {
  if (subject === 'institute_logo') {
    await InstituteModel.updateOne(
      { _id: ownerEntityId },
      { $set: { logoPublicId: publicId, logoUrl: secureUrl } },
      session ? { session } : undefined,
    );
    return;
  }

  await UserModel.updateOne(
    { _id: ownerEntityId, instituteId },
    { $set: { avatarPublicId: publicId, avatarUrl: secureUrl } },
    session ? { session } : undefined,
  );
}

export async function generateSignedMediaUploadParams(
  actor: AuthenticatedActor,
  input: {
    readonly subject: MediaAssetSubject;
    readonly ownerEntityId: string;
  },
) {
  await assertMediaPermissionAndTarget(
    actor,
    input.subject,
    input.ownerEntityId,
  );

  const signed = buildSignedUploadParams({
    subject: input.subject,
    entityId: input.ownerEntityId,
  });

  if (!signed) {
    throw new AppError({
      statusCode: 503,
      code: 'SERVER_ERROR',
      message: 'Cloudinary credentials are not configured on the server.',
    });
  }

  return signed;
}

export async function uploadMediaAsset(
  actor: AuthenticatedActor,
  input: {
    readonly subject: MediaAssetSubject;
    readonly ownerEntityId: string;
    readonly file?: Express.Multer.File;
  },
  trace?: RequestTraceContext,
) {
  await assertMediaPermissionAndTarget(
    actor,
    input.subject,
    input.ownerEntityId,
  );

  const file = input.file;
  if (!file) {
    throw AppError.validation('An image file must be uploaded under field name "file".');
  }
  if (!ALLOWED_MEDIA_MIME_TYPES.has(file.mimetype)) {
    throw AppError.validation('Only JPEG, PNG, and WEBP image files are permitted.');
  }
  if (file.size <= 0 || file.size > MAX_MEDIA_FILE_BYTES) {
    throw AppError.validation('Image size must be between 1 byte and 5 MB.');
  }
  if (!verifyImageMagicBytes(file.buffer, file.mimetype)) {
    throw AppError.validation(
      'Uploaded file signature does not match declared image MIME type.',
    );
  }
  if (!env.isCloudinaryConfigured) {
    throw new AppError({
      statusCode: 503,
      code: 'SERVER_ERROR',
      message: 'Cloudinary storage is not configured in this environment.',
    });
  }

  const folder = folderForMediaSubject(input.subject);
  const publicIdLeaf = `${input.subject}-${input.ownerEntityId}`;
  const cloudinary = getCloudinaryClient();

  const uploadResult = await new Promise<{
    readonly public_id: string;
    readonly secure_url: string;
    readonly bytes: number;
    readonly width?: number;
    readonly height?: number;
  }>((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder,
        public_id: publicIdLeaf,
        overwrite: true,
        resource_type: 'image',
      },
      (error, result) => {
        if (error || !result) {
          reject(
            new AppError({
              statusCode: 502,
              code: 'SERVER_ERROR',
              message: error?.message ?? 'Cloudinary upload failed.',
            }),
          );
          return;
        }
        resolve({
          public_id: result.public_id,
          secure_url: result.secure_url,
          bytes: result.bytes,
          width: result.width,
          height: result.height,
        });
      },
    );
    stream.end(file.buffer);
  });

  const savedAsset = await runInTransaction(async (session) => {
    await MediaAssetModel.updateMany(
      {
        instituteId: actor.instituteId,
        subject: input.subject,
        ownerEntityId: input.ownerEntityId,
        status: 'ACTIVE',
      },
      { $set: { status: 'DELETED' } },
      session ? { session } : undefined,
    );

    const payload = {
      instituteId: actor.instituteId,
      subject: input.subject,
      ownerEntityId: input.ownerEntityId,
      uploadedById: actor.userId,
      publicId: uploadResult.public_id,
      secureUrl: uploadResult.secure_url,
      mimeType: file.mimetype,
      bytes: uploadResult.bytes,
      width: uploadResult.width ?? null,
      height: uploadResult.height ?? null,
      status: 'ACTIVE' as const,
    };

    const doc = session
      ? (await MediaAssetModel.create([payload], { session }))[0]!
      : await MediaAssetModel.create(payload);

    await applyMediaReferenceToOwner(
      input.subject,
      input.ownerEntityId,
      actor.instituteId,
      uploadResult.public_id,
      uploadResult.secure_url,
      session,
    );

    await recordAuditLog(
      {
        instituteId: actor.instituteId,
        category: 'MEDIA',
        action: 'MEDIA_UPLOADED',
        actorId: actor.userId,
        actorName: actor.fullName,
        actorRole: actor.role,
        targetEntityType: 'MediaAsset',
        targetEntityId: String(doc._id),
        nextState: {
          subject: input.subject,
          ownerEntityId: input.ownerEntityId,
          publicId: uploadResult.public_id,
        },
        reason: 'Profile or institute media uploaded to Cloudinary.',
        requestId: trace?.requestId,
        ipAddress: trace?.ipAddress,
      },
      session,
    );

    return doc;
  });

  return {
    id: String(savedAsset._id),
    subject: savedAsset.subject,
    ownerEntityId: savedAsset.ownerEntityId,
    publicId: savedAsset.publicId,
    secureUrl: savedAsset.secureUrl,
    mimeType: savedAsset.mimeType,
    bytes: savedAsset.bytes,
  };
}

export async function deleteMediaAsset(
  actor: AuthenticatedActor,
  mediaId: string,
  trace?: RequestTraceContext,
) {
  const asset = await MediaAssetModel.findOne({
    _id: mediaId,
    instituteId: actor.instituteId,
    status: 'ACTIVE',
  }).lean();

  if (!asset) {
    throw AppError.notFound('Active media asset not found.');
  }

  await assertMediaPermissionAndTarget(
    actor,
    asset.subject,
    asset.ownerEntityId,
  );

  if (env.isCloudinaryConfigured) {
    const cloudinary = getCloudinaryClient();
    await cloudinary.uploader.destroy(asset.publicId, { resource_type: 'image' });
  }

  await runInTransaction(async (session) => {
    await MediaAssetModel.updateOne(
      { _id: asset._id },
      { $set: { status: 'DELETED' } },
      session ? { session } : undefined,
    );

    await applyMediaReferenceToOwner(
      asset.subject,
      asset.ownerEntityId,
      actor.instituteId,
      null,
      null,
      session,
    );

    await recordAuditLog(
      {
        instituteId: actor.instituteId,
        category: 'MEDIA',
        action: 'MEDIA_DELETED',
        actorId: actor.userId,
        actorName: actor.fullName,
        actorRole: actor.role,
        targetEntityType: 'MediaAsset',
        targetEntityId: mediaId,
        previousState: { publicId: asset.publicId },
        reason: 'Media asset removed and detached from entity record.',
        requestId: trace?.requestId,
        ipAddress: trace?.ipAddress,
      },
      session,
    );
  });

  return { deleted: true, mediaId };
}

export async function getEntityActiveMediaAsset(
  actor: AuthenticatedActor,
  subject: MediaAssetSubject,
  ownerEntityId: string,
) {
  if (subject === 'student_photo') {
    if (actor.role === 'parent') {
      const parent = await UserModel.findById(actor.userId)
        .select('linkedStudentIds')
        .lean();
      if (!parent?.linkedStudentIds.includes(ownerEntityId)) {
        throw AppError.forbidden('Parents can only view linked child photos.');
      }
    } else {
      await assertMediaPermissionAndTarget(actor, subject, ownerEntityId);
    }
  } else {
    await assertMediaPermissionAndTarget(actor, subject, ownerEntityId);
  }

  return MediaAssetModel.findOne({
    instituteId: actor.instituteId,
    subject,
    ownerEntityId,
    status: 'ACTIVE',
  })
    .select('subject ownerEntityId publicId secureUrl mimeType bytes width height createdAt')
    .lean();
}

export async function deleteEntityActiveMediaAsset(
  actor: AuthenticatedActor,
  subject: MediaAssetSubject,
  ownerEntityId: string,
  trace?: RequestTraceContext,
) {
  await assertMediaPermissionAndTarget(actor, subject, ownerEntityId);

  const asset = await MediaAssetModel.findOne({
    instituteId: actor.instituteId,
    subject,
    ownerEntityId,
    status: 'ACTIVE',
  }).lean();

  if (!asset) {
    // Still ensure entity reference is cleared cleanly if none found
    await applyMediaReferenceToOwner(
      subject,
      ownerEntityId,
      actor.instituteId,
      null,
      null,
      null,
    );
    return { deleted: true, mediaId: null };
  }

  return deleteMediaAsset(actor, String(asset._id), trace);
}
