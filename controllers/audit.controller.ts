import { listAuditLogs } from '../services/audit.service';
import { sendPaginated } from '../utils/api-response';
import { asyncHandler, requireActor } from '../utils/async-handler';

export const listAuditLogsController = asyncHandler(async (req, res) => {
  const result = await listAuditLogs(
    requireActor(req),
    req.query as Record<string, unknown>,
  );
  sendPaginated(res, result);
});
