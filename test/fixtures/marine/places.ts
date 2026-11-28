// Test fixture: the fifteen place rows the data layer collects for. The ids are the fixed ones; the
// names, districts and coordinates here are approximate test values, not the verified seed.
import type { AppContext } from '../../../src/server/context.ts';

interface TestPlace {
  id: string;
  name: string;
  category: string;
  district: string;
  lat: number;
  lng: number;
  kind: 'point' | 'stadium';
  trait: 'rock' | 'boat' | null;
}

export const MARINE_TEST_PLACES: readonly TestPlace[] = [
  { id: 'pt-surfing-songjeong', name: '송정해수욕장', category: 'surfing', district: 'busan-haeundae', lat: 35.1786, lng: 129.1997, kind: 'point', trait: null },
  { id: 'pt-surfing-dadaepo', name: '다대포해수욕장', category: 'surfing', district: 'busan-saha', lat: 35.0467, lng: 128.9663, kind: 'point', trait: null },
  { id: 'pt-surfing-jinha', name: '진하해수욕장', category: 'surfing', district: 'ulsan-ulju', lat: 35.3858, lng: 129.3456, kind: 'point', trait: null },
  { id: 'pt-sup-gwangalli', name: '광안리해수욕장', category: 'sup', district: 'busan-suyeong', lat: 35.1532, lng: 129.1187, kind: 'point', trait: null },
  { id: 'pt-sup-songjeong', name: '송정해수욕장', category: 'sup', district: 'busan-haeundae', lat: 35.1786, lng: 129.1997, kind: 'point', trait: null },
  { id: 'pt-sup-jinha', name: '진하해수욕장', category: 'sup', district: 'ulsan-ulju', lat: 35.3858, lng: 129.3456, kind: 'point', trait: null },
  { id: 'pt-fishing-gijang-rock', name: '기장 갯바위', category: 'fishing', district: 'busan-gijang', lat: 35.2445, lng: 129.2222, kind: 'point', trait: 'rock' },
  { id: 'pt-fishing-gijang-boat', name: '기장 선상', category: 'fishing', district: 'busan-gijang', lat: 35.1885, lng: 129.2233, kind: 'point', trait: 'boat' },
  { id: 'pt-fishing-geoje-rock', name: '거제 갯바위', category: 'fishing', district: 'gyeongnam-geoje', lat: 34.7405, lng: 128.6612, kind: 'point', trait: 'rock' },
  { id: 'pt-fishing-geoje-boat', name: '거제 선상', category: 'fishing', district: 'gyeongnam-geoje', lat: 34.8885, lng: 128.7245, kind: 'point', trait: 'boat' },
  { id: 'pt-scuba-busan', name: '부산권 스쿠버 포인트', category: 'scuba', district: 'busan-yeongdo', lat: 35.0518, lng: 129.0847, kind: 'point', trait: null },
  { id: 'pt-scuba-geoje', name: '거제권 스쿠버 포인트', category: 'scuba', district: 'gyeongnam-geoje', lat: 34.7262, lng: 128.6093, kind: 'point', trait: null },
  { id: 'st-baseball-sajik', name: '사직야구장', category: 'baseball', district: 'busan-dongnae', lat: 35.194, lng: 129.0615, kind: 'stadium', trait: null },
  { id: 'st-baseball-munsu', name: '울산 문수야구장', category: 'baseball', district: 'ulsan-nam', lat: 35.5321, lng: 129.2656, kind: 'stadium', trait: null },
  { id: 'st-baseball-changwon', name: '창원NC파크', category: 'baseball', district: 'gyeongnam-changwon', lat: 35.2225, lng: 128.5823, kind: 'stadium', trait: null },
];

/** Inserts the place rows that are not there yet (the seed of another task may already hold them). */
export function insertMarinePlaces(app: AppContext): void {
  const insert = app.db.prepare(
    `INSERT OR IGNORE INTO venues (id, name, category, district, lat, lng, cost_krw, kind, trait, meeting_point, source)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, '테스트용 좌표')`,
  );
  for (const place of MARINE_TEST_PLACES) {
    insert.run(place.id, place.name, place.category, place.district, place.lat, place.lng, place.kind, place.trait, `${place.name} 집결지`);
  }
}
