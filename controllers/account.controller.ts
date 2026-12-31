import type { UserRole } from '../constants/roles';
import { deleteAccountAndRelatedData } from '../services/account-deletion.service';
import { sendSuccess } from '../utils/api-response';
import {
  asyncHandler,
  getTraceContext,
  requireActor,
} from '../utils/async-handler';

export const deleteMyAccountController = asyncHandler(async (req, res) => {
  const actor = requireActor(req);
  const result = await deleteAccountAndRelatedData({
    actor,
    targetUserId: actor.userId,
    trace: getTraceContext(req),
  });
  sendSuccess(res, result);
});

export function deleteAccountByIdController(
  expectedRole?: UserRole,
  paramKey = 'userId',
) {
  return asyncHandler(async (req, res) => {
    const result = await deleteAccountAndRelatedData({
      actor: requireActor(req),
      targetUserId: req.params[paramKey]!,
      expectedRole,
      trace: getTraceContext(req),
    });
    sendSuccess(res, result);
  });
}
