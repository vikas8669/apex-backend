import {
  getStudentIdCard,
  issueStudentIdCard,
  listStudentIdCards,
  revokeStudentIdCard,
  verifyStudentIdQr,
} from '../services/id-card.service';
import { sendSuccess } from '../utils/api-response';
import {
  asyncHandler,
  getTraceContext,
  requireActor,
} from '../utils/async-handler';

export const listStudentIdCardsController = asyncHandler(async (req, res) => {
  const items = await listStudentIdCards(requireActor(req));
  sendSuccess(res, items);
});

export const issueStudentIdCardController = asyncHandler(async (req, res) => {
  const card = await issueStudentIdCard(
    requireActor(req),
    req.params.studentId!,
    req.body?.reason,
    getTraceContext(req),
  );
  sendSuccess(res, card, { statusCode: 201 });
});

export const getStudentIdCardController = asyncHandler(async (req, res) => {
  const card = await getStudentIdCard(
    requireActor(req),
    req.params.studentId!,
  );
  sendSuccess(res, card);
});

export const revokeStudentIdCardController = asyncHandler(async (req, res) => {
  const card = await revokeStudentIdCard(
    requireActor(req),
    req.params.studentId!,
    req.body.reason,
    getTraceContext(req),
  );
  sendSuccess(res, card);
});

export const verifyStudentIdQrController = asyncHandler(async (req, res) => {
  const token = req.params.verificationToken ?? req.body.qrToken;
  const verification = await verifyStudentIdQr(
    requireActor(req),
    token,
    getTraceContext(req),
  );
  sendSuccess(res, verification);
});
