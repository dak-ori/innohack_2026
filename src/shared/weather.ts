/** Only venue coordinates and meeting time may cross the weather boundary. */
export interface WeatherRequest {
  latitude: number;
  longitude: number;
  meetingStart: string;
  marine: boolean;
}

export interface WeatherValues {
  temperatureC: number;
  precipitationChancePercent: number;
  windSpeedMs: number;
  waveHeightM?: number;
}

export type WeatherFailure = 'timeout' | 'http' | 'network' | 'invalid_data';

export interface WeatherBriefing {
  source: 'live' | 'sample';
  label: '실시간 기상정보' | '샘플 기상정보';
  provider: 'Open-Meteo' | null;
  attributionUrl: string | null;
  fetchedAt: string | null;
  forecastHour: string;
  values: WeatherValues;
  cache: 'hit' | 'miss';
  fallbackReason: WeatherFailure | null;
  fallbackMessage: string | null;
}
