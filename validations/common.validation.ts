import { z } from 'zod';
import { isValidCalendarDate, isValidTimeOfDay } from '../utils/date-time';

export const nonEmptyIdSchema = z
  .string()
  .trim()
  .min(1, 'Identifier is required.')
  .max(120, 'Identifier is too long.');

export const calendarDateSchema = z
  .string()
  .trim()
  .refine(isValidCalendarDate, 'Date must be a valid YYYY-MM-DD calendar date.');

export const timeOfDaySchema = z
  .string()
  .trim()
  .refine(isValidTimeOfDay, 'Time must be in 24-hour HH:mm format.');

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const idParamSchema = (paramName: string) =>
  z.object({
    [paramName]: nonEmptyIdSchema,
  });
