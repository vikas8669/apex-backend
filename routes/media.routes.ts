import { Router } from 'express';
import { z } from 'zod';
import {
  deleteMediaController,
  getEntityMediaController,
  getSignedMediaParamsController,
  uploadMediaController,
} from '../controllers/media.controller';
import { authenticateJwt } from '../middleware/auth.middleware';
import { sensitiveActionRateLimiter } from '../middleware/rate-limit.middleware';
import { mediaUploadMiddleware } from '../middleware/upload.middleware';
import { validateRequest } from '../middleware/validate.middleware';
import { idParamSchema, nonEmptyIdSchema } from '../validations/common.validation';
import {
  mediaSignedParamsBodySchema,
  mediaUploadBodySchema,
} from '../validations/part3.validation';

export const mediaRouter = Router();

mediaRouter.use(authenticateJwt, sensitiveActionRateLimiter);

mediaRouter.get(
  '/entity/:subject/:ownerEntityId',
  validateRequest({
    params: z.object({
      subject: z.enum(['student_photo', 'teacher_photo', 'institute_logo']),
      ownerEntityId: nonEmptyIdSchema,
    }),
  }),
  getEntityMediaController,
);

mediaRouter.post(
  '/signed-params',
  validateRequest({ body: mediaSignedParamsBodySchema }),
  getSignedMediaParamsController,
);

mediaRouter.post(
  '/upload',
  mediaUploadMiddleware.single('file'),
  validateRequest({ body: mediaUploadBodySchema }),
  uploadMediaController,
);

mediaRouter.delete(
  '/:mediaId',
  validateRequest({ params: idParamSchema('mediaId') }),
  deleteMediaController,
);
