const EARTH_RADIUS_METERS = 6_371_000;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

export function haversineDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const rLat1 = toRadians(lat1);
  const rLat2 = toRadians(lat2);

  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rLat1) * Math.cos(rLat2) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(EARTH_RADIUS_METERS * c);
}

export type GeofenceEvaluationOutcome =
  | 'VERIFIED'
  | 'UNCERTAIN'
  | 'OUT_OF_RANGE';

export function evaluateGeofenceLocation(params: {
  readonly targetLat: number;
  readonly targetLon: number;
  readonly submittedLat: number;
  readonly submittedLon: number;
  readonly accuracyMeters?: number;
  readonly allowedRadiusMeters: number;
  readonly uncertainBufferMeters: number;
}): {
  readonly distanceMeters: number;
  readonly outcome: GeofenceEvaluationOutcome;
  readonly reason: string;
} {
  const distanceMeters = haversineDistanceMeters(
    params.targetLat,
    params.targetLon,
    params.submittedLat,
    params.submittedLon,
  );

  const accuracy = params.accuracyMeters ?? 0;
  const poorGpsAccuracy =
    accuracy > Math.max(80, params.allowedRadiusMeters * 0.8);

  if (distanceMeters <= params.allowedRadiusMeters) {
    if (poorGpsAccuracy) {
      return {
        distanceMeters,
        outcome: 'UNCERTAIN',
        reason: `Submitted location is within ${distanceMeters}m, but GPS accuracy (${Math.round(accuracy)}m) is too low for automatic verification.`,
      };
    }
    return {
      distanceMeters,
      outcome: 'VERIFIED',
      reason: `Verified within institute radius (${distanceMeters}m <= ${params.allowedRadiusMeters}m).`,
    };
  }

  if (
    distanceMeters <=
    params.allowedRadiusMeters + params.uncertainBufferMeters
  ) {
    return {
      distanceMeters,
      outcome: 'UNCERTAIN',
      reason: `Distance ${distanceMeters}m falls in the uncertain review buffer beyond ${params.allowedRadiusMeters}m.`,
    };
  }

  return {
    distanceMeters,
    outcome: 'OUT_OF_RANGE',
    reason: `Submitted coordinates are ${distanceMeters}m from institute center, exceeding maximum allowed radius (${params.allowedRadiusMeters + params.uncertainBufferMeters}m).`,
  };
}
