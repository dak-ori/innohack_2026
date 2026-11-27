// Sample places (샘플 시설) and sample travel times (샘플 이동시간). No map, routing or transit API is
// called: travel minutes are derived once from approximate district centers and stored by the seed.
import { DISTRICTS, type DistrictId } from '../shared/domain.ts';
import type { Db } from './db.ts';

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

export interface SeedVenue {
  id: string;
  name: string;
  category: 'futsal' | 'running' | 'surfing' | 'boardgame';
  district: DistrictId;
  lat: number;
  lng: number;
  costKrw: number;
}

/** 28 sample venues (7 per offline category). Names are descriptive, not real businesses. */
export const SEED_VENUES: readonly SeedVenue[] = [
  { id: 'v-futsal-haeundae', name: '해운대 실내 풋살장', category: 'futsal', district: 'busan-haeundae', lat: 35.1689, lng: 129.1571, costKrw: 8000 },
  { id: 'v-futsal-suyeong', name: '광안 강변 풋살 구장', category: 'futsal', district: 'busan-suyeong', lat: 35.1532, lng: 129.1186, costKrw: 7000 },
  { id: 'v-futsal-busanjin', name: '서면 옥상 풋살장', category: 'futsal', district: 'busan-busanjin', lat: 35.1578, lng: 129.0597, costKrw: 9000 },
  { id: 'v-futsal-saha', name: '하단 체육공원 풋살장', category: 'futsal', district: 'busan-saha', lat: 35.1062, lng: 128.9667, costKrw: 5000 },
  { id: 'v-futsal-ulsan-nam', name: '삼산 야간 풋살장', category: 'futsal', district: 'ulsan-nam', lat: 35.5401, lng: 129.3383, costKrw: 6000 },
  { id: 'v-futsal-changwon', name: '창원 성산 풋살 구장', category: 'futsal', district: 'gyeongnam-changwon', lat: 35.2201, lng: 128.6905, costKrw: 6000 },
  { id: 'v-futsal-gimhae', name: '김해 장유 풋살장', category: 'futsal', district: 'gyeongnam-gimhae', lat: 35.1925, lng: 128.8071, costKrw: 5000 },

  { id: 'v-running-suyeong', name: '광안리 해변 러닝 코스', category: 'running', district: 'busan-suyeong', lat: 35.1532, lng: 129.1187, costKrw: 0 },
  { id: 'v-running-haeundae', name: '해운대 해변 러닝 코스', category: 'running', district: 'busan-haeundae', lat: 35.1587, lng: 129.1604, costKrw: 0 },
  { id: 'v-running-dongnae', name: '온천천 러닝 코스', category: 'running', district: 'busan-dongnae', lat: 35.2051, lng: 129.0869, costKrw: 0 },
  { id: 'v-running-sasang', name: '삼락 강변 러닝 코스', category: 'running', district: 'busan-sasang', lat: 35.1668, lng: 128.9768, costKrw: 0 },
  { id: 'v-running-ulsan-jung', name: '태화강 러닝 코스', category: 'running', district: 'ulsan-jung', lat: 35.5497, lng: 129.3043, costKrw: 0 },
  { id: 'v-running-changwon', name: '용지호수 러닝 코스', category: 'running', district: 'gyeongnam-changwon', lat: 35.2335, lng: 128.6811, costKrw: 2000 },
  { id: 'v-running-jinju', name: '남강 산책로 러닝 코스', category: 'running', district: 'gyeongnam-jinju', lat: 35.1885, lng: 128.0811, costKrw: 0 },

  { id: 'v-surfing-songjeong', name: '송정 해변 서핑 스쿨', category: 'surfing', district: 'busan-haeundae', lat: 35.1786, lng: 129.1997, costKrw: 35000 },
  { id: 'v-surfing-haeundae', name: '해운대 서핑 보드 대여소', category: 'surfing', district: 'busan-haeundae', lat: 35.1592, lng: 129.1636, costKrw: 40000 },
  { id: 'v-surfing-dadaepo', name: '다대포 서핑 클럽', category: 'surfing', district: 'busan-saha', lat: 35.0467, lng: 128.9663, costKrw: 30000 },
  { id: 'v-surfing-gijang', name: '기장 임랑 서핑 하우스', category: 'surfing', district: 'busan-gijang', lat: 35.3189, lng: 129.2647, costKrw: 30000 },
  { id: 'v-surfing-jinha', name: '울산 진하 서핑 비치', category: 'surfing', district: 'ulsan-ulju', lat: 35.3858, lng: 129.3456, costKrw: 30000 },
  { id: 'v-surfing-geoje', name: '거제 해변 서핑 센터', category: 'surfing', district: 'gyeongnam-geoje', lat: 34.7633, lng: 128.6922, costKrw: 35000 },
  { id: 'v-surfing-namhae', name: '남해 해변 서핑 캠프', category: 'surfing', district: 'gyeongnam-namhae', lat: 34.7426, lng: 127.9772, costKrw: 30000 },

  { id: 'v-boardgame-seomyeon', name: '서면 보드게임 카페', category: 'boardgame', district: 'busan-busanjin', lat: 35.1556, lng: 129.0592, costKrw: 7000 },
  { id: 'v-boardgame-pnu', name: '부산대 앞 보드게임 라운지', category: 'boardgame', district: 'busan-geumjeong', lat: 35.2316, lng: 129.0849, costKrw: 6000 },
  { id: 'v-boardgame-kyungsung', name: '경성대 보드게임 카페', category: 'boardgame', district: 'busan-nam', lat: 35.1374, lng: 129.1005, costKrw: 6000 },
  { id: 'v-boardgame-haeundae', name: '해운대 보드게임 하우스', category: 'boardgame', district: 'busan-haeundae', lat: 35.1631, lng: 129.1635, costKrw: 8000 },
  { id: 'v-boardgame-ulsan', name: '삼산 보드게임 카페', category: 'boardgame', district: 'ulsan-nam', lat: 35.5398, lng: 129.3376, costKrw: 6000 },
  { id: 'v-boardgame-changwon', name: '상남 보드게임 카페', category: 'boardgame', district: 'gyeongnam-changwon', lat: 35.2215, lng: 128.6847, costKrw: 6000 },
  { id: 'v-boardgame-jinju', name: '진주 보드게임 카페', category: 'boardgame', district: 'gyeongnam-jinju', lat: 35.1897, lng: 128.0817, costKrw: 5000 },
];

/** Inserts the venues and the travel table for every district pair. The caller provides the transaction. */
export function insertSeedPlaces(db: Db): void {
  const insertVenue = db.prepare('INSERT INTO venues (id, name, category, district, lat, lng, cost_krw) VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (const v of SEED_VENUES) insertVenue.run(v.id, v.name, v.category, v.district, v.lat, v.lng, v.costKrw);
  const insertTravel = db.prepare('INSERT INTO travel_times (from_district, to_district, minutes) VALUES (?, ?, ?)');
  for (const from of DISTRICTS) {
    for (const to of DISTRICTS) insertTravel.run(from.id, to.id, sampleTravelMinutes(from.id, to.id));
  }
}
