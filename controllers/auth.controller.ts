import {
  bootstrapFirstAdmin,
  changeOwnPassword,
  getMyProfile,
  loginWithPassword,
  logoutUser,
  refreshAuthTokens,
  updateMyProfile,
} from '../services/auth.service';
import {
  ensureRecoveryCode,
  getRecoveryCodeStatus,
  regenerateRecoveryCode,
  resetPasswordWithRecoveryCode,
  verifyRecoveryCode,
} from '../services/recovery.service';
import { sendSuccess } from '../utils/api-response';
import {
  asyncHandler,
  getTraceContext,
  requireActor,
} from '../utils/async-handler';

export const loginController = asyncHandler(async (req, res) => {
  const result = await loginWithPassword({
    ...req.body,
    trace: getTraceContext(req),
  });
  sendSuccess(res, result, { message: 'Login successful.' });
});

export const bootstrapAdminController = asyncHandler(async (req, res) => {
  const result = await bootstrapFirstAdmin({
    ...req.body,
    trace: getTraceContext(req),
  });
  sendSuccess(res, result, {
    statusCode: 201,
    message: 'Initial institute and admin account provisioned.',
  });
});

export const refreshController = asyncHandler(async (req, res) => {
  const result = await refreshAuthTokens(req.body);
  sendSuccess(res, result, { message: 'Session refreshed.' });
});

export const logoutController = asyncHandler(async (req, res) => {
  await logoutUser(requireActor(req), getTraceContext(req));
  sendSuccess(res, { loggedOut: true }, { message: 'Logged out cleanly.' });
});

export const getMeController = asyncHandler(async (req, res) => {
  const profile = await getMyProfile(requireActor(req));
  sendSuccess(res, profile);
});

export const updateMeController = asyncHandler(async (req, res) => {
  const updated = await updateMyProfile(
    requireActor(req),
    req.body,
    getTraceContext(req),
  );
  sendSuccess(res, updated, { message: 'Profile updated.' });
});

export const changePasswordController = asyncHandler(async (req, res) => {
  const result = await changeOwnPassword(
    requireActor(req),
    req.body,
    getTraceContext(req),
  );
  sendSuccess(res, result, { message: 'Password updated successfully.' });
});

export const getRecoveryStatusController = asyncHandler(async (req, res) => {
  const status = await getRecoveryCodeStatus(requireActor(req));
  sendSuccess(res, status);
});

export const ensureRecoveryCodeController = asyncHandler(async (req, res) => {
  const result = await ensureRecoveryCode(requireActor(req), getTraceContext(req));
  sendSuccess(res, result, {
    statusCode: result.created ? 201 : 200,
  });
});

export const regenerateRecoveryCodeController = asyncHandler(
  async (req, res) => {
    const result = await regenerateRecoveryCode(
      requireActor(req),
      getTraceContext(req),
    );
    sendSuccess(res, result, {
      statusCode: 201,
      message: 'New 16-digit recovery code issued. Previous codes revoked.',
    });
  },
);

export const verifyRecoveryCodeController = asyncHandler(async (req, res) => {
  const result = await verifyRecoveryCode({
    ...req.body,
    trace: getTraceContext(req),
  });
  sendSuccess(res, result);
});

export const resetPasswordWithRecoveryController = asyncHandler(
  async (req, res) => {
    const result = await resetPasswordWithRecoveryCode({
      ...req.body,
      trace: getTraceContext(req),
    });
    sendSuccess(res, result, {
      message: 'Password updated and prior sessions invalidated.',
    });
  },
);
