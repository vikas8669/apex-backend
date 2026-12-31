export const API_VERSION = 'v1' as const;
export const API_PREFIX = `/api/${API_VERSION}` as const;

export const API_ROUTES = {
  HEALTH: '/health',
  READY: '/ready',
  AUTH: `${API_PREFIX}/auth`,
  ADMIN: `${API_PREFIX}/admin`,
  STUDENTS: `${API_PREFIX}/students`,
  TEACHERS: `${API_PREFIX}/teachers`,
  PARENTS: `${API_PREFIX}/parents`,
  ID_CARDS: `${API_PREFIX}/id-cards`,
  ATTENDANCE: `${API_PREFIX}/attendance`,
  EXAMINATIONS: `${API_PREFIX}/examinations`,
  RESULTS: `${API_PREFIX}/results`,
  CALENDAR: `${API_PREFIX}/calendar`,
  NOTIFICATIONS: `${API_PREFIX}/notifications`,
  REPORTS: `${API_PREFIX}/reports`,
  MEDIA: `${API_PREFIX}/media`,
  AUDIT: `${API_PREFIX}/audit`,
} as const;
