// 집결지 with a map link built from the place's public coordinates. No map API is called and no
// key exists: the browser only opens an ordinary link.
import { placeMapUrl, type PlaceView } from '../../shared/marine.ts';
import '../styles/marine.css';

export function PlaceMapLink({ place }: { place: Pick<PlaceView, 'name' | 'lat' | 'lng' | 'meetingPoint'> }) {
  return (
    <div className="place-map">
      <span className="place-map-name">집결지: {place.meetingPoint ?? place.name}</span>
      <span className="muted">
        {place.name} · 위도 {place.lat.toFixed(4)}, 경도 {place.lng.toFixed(4)}
      </span>
      <a className="place-map-link" href={placeMapUrl(place)} target="_blank" rel="noopener noreferrer">
        지도에서 집결지 보기 (새 창)
      </a>
    </div>
  );
}
