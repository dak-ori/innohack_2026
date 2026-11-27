// Reads the seeded sample places: 샘플 시설 (venues) and 샘플 이동시간 (travel table).
import type { VenueView } from '../../shared/api.ts';
import type { CategoryId, DistrictId } from '../../shared/domain.ts';
import type { AppContext } from '../context.ts';
import type { Venue } from './match-engine.ts';

export function listVenues(app: AppContext): Venue[] {
  const rows = app.db.prepare('SELECT id, name, category, district, cost_krw FROM venues ORDER BY id').all() as {
    id: string;
    name: string;
    category: CategoryId;
    district: DistrictId;
    cost_krw: number;
  }[];
  return rows.map((r) => ({ id: r.id, name: r.name, category: r.category, district: r.district, costKrw: r.cost_krw }));
}

export function findVenue(app: AppContext, venueId: string): VenueView | null {
  const venue = listVenues(app).find((v) => v.id === venueId);
  return venue ? { id: venue.id, name: venue.name, district: venue.district, costKrw: venue.costKrw } : null;
}

/** The travel table as a lookup. A missing pair is a broken seed, not a value to guess. */
export function travelLookup(app: AppContext): (from: DistrictId, to: DistrictId) => number {
  const rows = app.db.prepare('SELECT from_district, to_district, minutes FROM travel_times').all() as {
    from_district: string;
    to_district: string;
    minutes: number;
  }[];
  const table = new Map(rows.map((r) => [`${r.from_district}|${r.to_district}`, r.minutes]));
  return (from, to) => {
    const minutes = table.get(`${from}|${to}`);
    if (minutes === undefined) throw new Error(`샘플 이동시간 표에 ${from} → ${to} 값이 없습니다`);
    return minutes;
  };
}
