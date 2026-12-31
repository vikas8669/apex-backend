import mongoose, { type ClientSession } from 'mongoose';
import { env } from '../config/env';
import { logger } from './logger';

/**
 * Executes multi-document writes inside a MongoDB ACID transaction when
 * connected to a replica set or mongos. Falls back gracefully only for
 * local non-replica-set development or un-connected unit tests.
 */
export async function runInTransaction<T>(
  work: (session: ClientSession | null) => Promise<T>,
): Promise<T> {
  if (mongoose.connection.readyState !== 1) {
    return work(null);
  }

  const session = await mongoose.startSession();
  try {
    let result!: T;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } catch (error) {
    const code = (error as { code?: number; message?: string }).code;
    const message = (error as { message?: string }).message ?? '';
    const isNonReplicaSetError =
      code === 20 ||
      message.includes('Transaction numbers are only allowed on a replica set');

    if (!env.isProduction && isNonReplicaSetError) {
      logger.warn(
        'DB',
        'MongoDB is not running as a replica set; running operation without transaction in non-production mode',
      );
      return work(null);
    }
    throw error;
  } finally {
    await session.endSession();
  }
}
