// Reads the places table (`venues`) and, for records from before the pivot, the 샘플 시설 and the
// 샘플 이동시간 table the pre-pivot engine chose venues from.
import type { VenueView } from '../../shared/api.ts';
import type { CategoryId, DistrictId } from '../../shared/domain.ts';
import type { AppContext } from '../context.ts';
import type { Venue } from './legacy-venues.ts';

/** 샘플 시설 (`kind = 'legacy'`): the only venues a legacy meeting is held at or moved to. */
export function listLegacyVenues(app: AppContext): Venue[] {
  const rows = app.db
    .prepare("SELECT id, name, category, district, cost_krw FROM venues WHERE kind = 'legacy' ORDER BY id")
    .all() as { id: string; name: string; category: CategoryId; district: DistrictId; cost_krw: number }[];
  return rows.map((r) => ({ id: r.id, name: r.name, category: r.category, district: r.district, costKrw: r.cost_krw }));
}

/** The place of a meeting as its members see it, whatever its kind. */
export function findVenue(app: AppContext, venueId: string): VenueView | null {
  const row = app.db.prepare('SELECT id, name, district, cost_krw FROM venues WHERE id = ?').get(venueId) as
    | { id: string; name: string; district: DistrictId; cost_krw: number }
    | undefined;
  return row ? { id: row.id, name: row.name, district: row.district, costKrw: row.cost_krw } : null;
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
