// Reference places (활동 포인트·구장) and the sample travel table (샘플 이동시간).
//
// This is synthetic sample data by the owner's decision: the fifteen places keep fixed ids,
// categories, districts and 낚시 traits, while coordinates are approximate, 집결지 texts are made up
// and travel minutes are derived from approximate district centers. Each place's `source` says
// plainly what was and was not checked; nothing here is an official record. No map, routing or
// transit API is called.
import { DISTRICTS, type DistrictId, type FishingTrait, type SelectableCategoryId } from '../shared/domain.ts';
import { transaction, type Db } from './db.ts';

/** Approximate center (lat, lng) of every district — sample data for the travel table. */
const DISTRICT_CENTERS: Record<DistrictId, readonly [number, number]> = {
  'busan-jung': [35.106, 129.032],
  'busan-seo': [35.098, 129.024],
  'busan-dong': [35.129, 129.045],
  'busan-yeongdo': [35.091, 129.068],
  'busan-busanjin': [35.163, 129.053],
  'busan-dongnae': [35.205, 129.084],
  'busan-nam': [35.137, 129.084],
  'busan-buk': [35.197, 128.99],
  'busan-haeundae': [35.163, 129.164],
  'busan-saha': [35.104, 128.975],
  'busan-geumjeong': [35.243, 129.092],
  'busan-gangseo': [35.212, 128.981],
  'busan-yeonje': [35.176, 129.08],
  'busan-suyeong': [35.146, 129.113],
  'busan-sasang': [35.153, 128.991],
  'busan-gijang': [35.245, 129.222],
  'ulsan-jung': [35.569, 129.333],
  'ulsan-nam': [35.544, 129.33],
  'ulsan-dong': [35.505, 129.417],
  'ulsan-buk': [35.583, 129.361],
  'ulsan-ulju': [35.522, 129.243],
  'gyeongnam-changwon': [35.228, 128.682],
  'gyeongnam-jinju': [35.18, 128.108],
  'gyeongnam-tongyeong': [34.854, 128.433],
  'gyeongnam-sacheon': [35.004, 128.064],
  'gyeongnam-gimhae': [35.229, 128.889],
  'gyeongnam-miryang': [35.504, 128.746],
  'gyeongnam-geoje': [34.88, 128.621],
  'gyeongnam-yangsan': [35.335, 129.037],
  'gyeongnam-uiryeong': [35.322, 128.262],
  'gyeongnam-haman': [35.272, 128.407],
  'gyeongnam-changnyeong': [35.545, 128.492],
  'gyeongnam-goseong': [34.973, 128.322],
  'gyeongnam-namhae': [34.838, 127.892],
  'gyeongnam-hadong': [35.067, 127.751],
  'gyeongnam-sancheong': [35.416, 127.873],
  'gyeongnam-hamyang': [35.52, 127.725],
  'gyeongnam-geochang': [35.687, 127.91],
  'gyeongnam-hapcheon': [35.567, 128.166],
};

function distanceKm([lat1, lng1]: readonly [number, number], [lat2, lng2]: readonly [number, number]): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** Sample transit minutes: 15 inside a district, otherwise 15 + 1.6 min/km, rounded to 5 minutes. Symmetric. */
export function sampleTravelMinutes(from: DistrictId, to: DistrictId): number {
  if (from === to) return 15;
  const km = distanceKm(DISTRICT_CENTERS[from], DISTRICT_CENTERS[to]);
  return Math.max(15, Math.round((15 + km * 1.6) / 5) * 5);
}

export interface SeedPlace {
  id: string;
  name: string;
  kind: 'point' | 'stadium';
  category: SelectableCategoryId;
  district: DistrictId;
  lat: number;
  lng: number;
  /** 낚시 장소 특성; null for other categories. */
  trait: FishingTrait | null;
  /** 집결지 as shown to members (made-up sample text). */
  meetingPoint: string;
  /** What the name and coordinates rest on. */
  source: string;
}

const SYNTHETIC = '합성 데이터 — 대략 좌표, 공식 출처 미확인';
/** Name and coordinates were read on the named tourism page; the 집결지 text is still made up. */
const checked = (page: string, url: string) => `명칭·좌표: ${page} (${url}) 확인 · 집결지는 합성 데이터`;

const SONGJEONG = {
  district: 'busan-haeundae',
  lat: 35.1786,
  lng: 129.1997,
  source: checked(
    '부산관광공사 VisitBusan 「송정해수욕장」',
    'https://visitbusan.net/kr/index.do?menuCd=DOM_000000201001001000&uc_seq=280&lang_cd=ko',
  ),
} as const;
const JINHA = {
  district: 'ulsan-ulju',
  lat: 35.3817,
  lng: 129.3451,
  source: checked(
    '울산광역시 울산관광 「진하해수욕장」',
    'https://www.ulsan.go.kr/tour/kor/unit/attrctn/view.do?mId=001002001000000000&unqId=16',
  ),
} as const;

/** The fifteen places of the product: twelve 활동 포인트 (조건 탐색형) and three 구장 (일정 고정형). */
export const SEED_PLACES: readonly SeedPlace[] = [
  { id: 'pt-surfing-songjeong', name: '송정해수욕장', kind: 'point', category: 'surfing', trait: null, ...SONGJEONG, meetingPoint: '송정해수욕장 서핑 구역 입구' },
  {
    id: 'pt-surfing-dadaepo', name: '다대포해수욕장', kind: 'point', category: 'surfing', trait: null,
    district: 'busan-saha', lat: 35.0465, lng: 128.9628, meetingPoint: '다대포해수욕장 중앙 진입로 앞',
    source: checked(
      '부산관광공사 VisitBusan 「다대포해수욕장」',
      'https://www.visitbusan.net/kr/index.do?menuCd=DOM_000000201001001000&uc_seq=366&lang_cd=ko',
    ),
  },
  { id: 'pt-surfing-jinha', name: '진하해수욕장', kind: 'point', category: 'surfing', trait: null, ...JINHA, meetingPoint: '진하해수욕장 중앙 광장' },
  {
    id: 'pt-sup-gwangalli', name: '광안리해수욕장', kind: 'point', category: 'sup', trait: null,
    district: 'busan-suyeong', lat: 35.1532, lng: 129.1187, meetingPoint: '광안리해수욕장 만남의 광장', source: SYNTHETIC,
  },
  { id: 'pt-sup-songjeong', name: '송정해수욕장', kind: 'point', category: 'sup', trait: null, ...SONGJEONG, meetingPoint: '송정해수욕장 죽도공원 입구' },
  { id: 'pt-sup-jinha', name: '진하해수욕장', kind: 'point', category: 'sup', trait: null, ...JINHA, meetingPoint: '진하해수욕장 명선교 아래' },
  {
    id: 'pt-fishing-gijang-rock', name: '기장 죽성 갯바위', kind: 'point', category: 'fishing', trait: 'rock',
    district: 'busan-gijang', lat: 35.2409, lng: 129.2476, meetingPoint: '죽성 두호마을 공영주차장', source: SYNTHETIC,
  },
  {
    id: 'pt-fishing-gijang-boat', name: '기장 대변항 선상', kind: 'point', category: 'fishing', trait: 'boat',
    district: 'busan-gijang', lat: 35.2247, lng: 129.229, meetingPoint: '대변항 낚시어선 승선장 앞', source: SYNTHETIC,
  },
  {
    id: 'pt-fishing-geoje-rock', name: '거제 해금강 갯바위', kind: 'point', category: 'fishing', trait: 'rock',
    district: 'gyeongnam-geoje', lat: 34.737, lng: 128.679, meetingPoint: '해금강 주차장 매표소 옆', source: SYNTHETIC,
  },
  {
    id: 'pt-fishing-geoje-boat', name: '거제 지세포항 선상', kind: 'point', category: 'fishing', trait: 'boat',
    district: 'gyeongnam-geoje', lat: 34.831, lng: 128.703, meetingPoint: '지세포항 낚시어선 승선장 앞', source: SYNTHETIC,
  },
  {
    id: 'pt-scuba-busan', name: '부산 태종대 스쿠버 포인트', kind: 'point', category: 'scuba', trait: null,
    district: 'busan-yeongdo', lat: 35.059, lng: 129.079, meetingPoint: '태종대 감지해변 입구', source: SYNTHETIC,
  },
  {
    id: 'pt-scuba-geoje', name: '거제 구조라 스쿠버 포인트', kind: 'point', category: 'scuba', trait: null,
    district: 'gyeongnam-geoje', lat: 34.809, lng: 128.69, meetingPoint: '구조라해수욕장 주차장', source: SYNTHETIC,
  },
  {
    id: 'st-baseball-sajik', name: '사직야구장', kind: 'stadium', category: 'baseball', trait: null,
    district: 'busan-dongnae', lat: 35.194, lng: 129.0616, meetingPoint: '사직야구장 중앙 매표소 앞', source: SYNTHETIC,
  },
  {
    id: 'st-baseball-munsu', name: '울산 문수야구장', kind: 'stadium', category: 'baseball', trait: null,
    district: 'ulsan-nam', lat: 35.532, lng: 129.2661, meetingPoint: '문수야구장 매표소 앞',
    source:
      '명칭 정정: 소유자 입력 원문은 "문수(울산 HD)"였으나 울산 HD는 축구단이므로 야구 구장 이름인 "울산 문수야구장"으로 바로잡음. ' +
      checked(
        '울산광역시 울산관광 「문수야구장」',
        'https://www.ulsan.go.kr/tour/kor/unit/attrctn/view.do?mId=001002008000000000&unqId=41',
      ),
  },
  {
    id: 'st-baseball-changwon', name: '창원NC파크', kind: 'stadium', category: 'baseball', trait: null,
    district: 'gyeongnam-changwon', lat: 35.2224, lng: 128.5818, meetingPoint: '창원NC파크 정문 앞', source: SYNTHETIC,
  },
];

const PLACE_COLUMNS = 'id, name, category, district, lat, lng, kind, trait, meeting_point, source';
const placeValues = (p: SeedPlace) =>
  [p.id, p.name, p.category, p.district, p.lat, p.lng, p.kind, p.trait, p.meetingPoint, p.source] as const;

/**
 * Makes the fifteen places present and current: inserts the missing ones and refreshes the
 * reference columns of the others. Nothing else is touched — not the 샘플 시설 of earlier records,
 * not users, not balances — and a database that is already current is not written at all.
 */
export function syncSeedPlaces(db: Db): void {
  const stored = new Map(
    (db.prepare(`SELECT ${PLACE_COLUMNS} FROM venues`).all() as Record<string, unknown>[]).map((row) => [
      row.id,
      JSON.stringify(Object.values(row)),
    ]),
  );
  const stale = SEED_PLACES.filter((place) => stored.get(place.id) !== JSON.stringify(placeValues(place)));
  if (stale.length === 0) return;
  transaction(db, () => {
    const upsert = db.prepare(
      `INSERT INTO venues (${PLACE_COLUMNS}, cost_krw) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, category = excluded.category, district = excluded.district,
         lat = excluded.lat, lng = excluded.lng, kind = excluded.kind, trait = excluded.trait,
         meeting_point = excluded.meeting_point, source = excluded.source`,
    );
    for (const place of stale) upsert.run(...placeValues(place));
  });
}

/** Inserts the places and the travel table for every district pair into an empty database. The caller provides the transaction. */
export function insertSeedPlaces(db: Db): void {
  syncSeedPlaces(db);
  const insertTravel = db.prepare('INSERT INTO travel_times (from_district, to_district, minutes) VALUES (?, ?, ?)');
  for (const from of DISTRICTS) {
    for (const to of DISTRICTS) insertTravel.run(from.id, to.id, sampleTravelMinutes(from.id, to.id));
  }
}
