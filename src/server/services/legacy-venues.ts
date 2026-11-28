// Venue ranking of the pre-pivot matching engine, kept only for meetings from before the pivot
// (`meetings.kind = 'legacy'`): the operator's "장소 이용 불가" re-assignment (settlement.ts) and the
// venue message of the legacy room-opening bot (chat-bot.ts). Pure: no I/O. A new meeting gets its
// place from the conditional engine, never from here.
import type { CategoryId, DistrictId } from '../../shared/domain.ts';

/** A 샘플 시설 (`venues.kind = 'legacy'`). */
export interface Venue {
  id: string;
  name: string;
  category: CategoryId;
  district: DistrictId;
  costKrw: number;
}

/** The fields of a stored legacy request that decide which venues its owner can reach. */
export interface VenueLimits {
  requestId: number;
  category: CategoryId;
  /** Null for an online request, which has no venue to rank. */
  departure: DistrictId | null;
  maxTravelMinutes: number | null;
  maxExtraCostKrw: number | null;
}

export interface RankedVenue {
  venue: Venue;
  /** 샘플 이동시간 of each member, aligned with the members. */
  travel: number[];
  /** The longest of them. */
  worst: number;
}

/** Other feasible venues the legacy room-opening bot lists next to the assigned one. */
export const LEGACY_VENUE_ALTERNATIVES = 2;

function offlineLimits(m: VenueLimits): { departure: DistrictId; maxTravel: number; maxCost: number } {
  if (m.departure === null || m.maxTravelMinutes === null || m.maxExtraCostKrw === null) {
    throw new Error(`offline request ${m.requestId} has no departure, travel range or cost cap`);
  }
  return { departure: m.departure, maxTravel: m.maxTravelMinutes, maxCost: m.maxExtraCostKrw };
}

/**
 * Every feasible sample venue (inside every member's travel range and cost cap), best first:
 * smallest worst-case member travel time, then lower cost, then name.
 */
export function rankVenues(
  members: readonly VenueLimits[],
  ctx: { venues: readonly Venue[]; travel(from: DistrictId, to: DistrictId): number },
): RankedVenue[] {
  const limits = members.map(offlineLimits);
  const ranked: RankedVenue[] = [];
  for (const venue of ctx.venues) {
    if (venue.category !== members[0]?.category) continue;
    const travel = limits.map((l) => ctx.travel(l.departure, venue.district));
    if (limits.some((l, i) => (travel[i] as number) > l.maxTravel)) continue;
    if (limits.some((l) => venue.costKrw > l.maxCost)) continue;
    ranked.push({ venue, travel, worst: Math.max(...travel) });
  }
  return ranked.sort(
    (a, b) =>
      a.worst - b.worst ||
      a.venue.costKrw - b.venue.costKrw ||
      (a.venue.name < b.venue.name ? -1 : a.venue.name > b.venue.name ? 1 : 0),
  );
}
