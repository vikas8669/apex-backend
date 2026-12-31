import type { MediaAssetSubject } from '../config/cloudinary';
import {
  deleteEntityActiveMediaAsset,
  deleteMediaAsset,
  generateSignedMediaUploadParams,
  getEntityActiveMediaAsset,
  uploadMediaAsset,
} from '../services/media.service';
import { sendSuccess } from '../utils/api-response';
import {
  asyncHandler,
  getTraceContext,
  requireActor,
} from '../utils/async-handler';

export const getSignedMediaParamsController = asyncHandler(async (req, res) => {
  const signed = await generateSignedMediaUploadParams(
    requireActor(req),
    req.body,
  );
  sendSuccess(res, signed);
});

export const uploadMediaController = asyncHandler(async (req, res) => {
  const asset = await uploadMediaAsset(
    requireActor(req),
    {
      subject: req.body.subject,
      ownerEntityId: req.body.ownerEntityId,
      file: req.file,
    },
    getTraceContext(req),
  );
  sendSuccess(res, asset, { statusCode: 201 });
});

export const deleteMediaController = asyncHandler(async (req, res) => {
  const result = await deleteMediaAsset(
    requireActor(req),
    req.params.mediaId!,
    getTraceContext(req),
  );
  sendSuccess(res, result);
});

export const getEntityMediaController = asyncHandler(async (req, res) => {
  const asset = await getEntityActiveMediaAsset(
    requireActor(req),
    req.params.subject as MediaAssetSubject,
    req.params.ownerEntityId!,
  );
  sendSuccess(res, asset);
});

export const uploadEntityAvatarController = (subject: 'student_photo' | 'teacher_photo', idParam: 'studentId' | 'teacherId') =>
  asyncHandler(async (req, res) => {
    const ownerEntityId = req.params[idParam]!;
    const asset = await uploadMediaAsset(
      requireActor(req),
      {
        subject,
        ownerEntityId,
        file: req.file,
      },
      getTraceContext(req),
    );
    sendSuccess(res, asset, { statusCode: 201 });
  });

export const deleteEntityAvatarController = (subject: 'student_photo' | 'teacher_photo', idParam: 'studentId' | 'teacherId') =>
  asyncHandler(async (req, res) => {
    const ownerEntityId = req.params[idParam]!;
    const result = await deleteEntityActiveMediaAsset(
      requireActor(req),
      subject,
      ownerEntityId,
      getTraceContext(req),
    );
    sendSuccess(res, result);
  });
