# 병렬 구현: 기상·해황 클라이언트

## 범위와 현재 상태

- 브랜치: `codex/parallel-weather`
- 워크트리: `C:/github/.devlyn-worktrees/innohack_2026/parallel-weather`
- 기준: 승인된 `t02-tokens`, `e5ec6df`.
- `t10-live`의 기상 조회 기반을 선행 구현했다. **t10 전체 완료나 앱 화면 연결 완료가 아니다.**
- 기존 파일 수정, 큐 상태 변경, 매칭 워크트리 변경 없이 새 파일만 추가했다. `main`에도 병합하지 않았다.
- `t04`가 제공할 샘플 데이터는 복제하지 않는다. 기존 샘플 함수를 주입해 사용한다.

## 구현

- `src/shared/weather.ts`: 요청, 수치, 라벨, 출처, 조회 시각, 캐시 및 실패 사유 타입.
- `src/server/integrations/weather/open-meteo.ts`: 주입된 HTTP 클라이언트로 Open-Meteo 조회. 장소 좌표와 모임의 서울 날짜를 보내고 시작 시각이 속한 시간대의 예보를 선택한다. 육상은 기온·강수확률·풍속, 해양은 파고를 추가로 조회한다.
- `src/server/integrations/weather/briefing.ts`: 30분 성공 캐시, 동일 요청 합치기, 최대 128개 캐시 항목, 기본 8초 제한, 샘플 전환, 최근 결과 조회, 데모 초기화용 `clear()`.
- 누락·null·단위 불일치·시각 불일치·범위 오류를 성공으로 표시하지 않는다. 전환 사유는 `timeout`, `http`, `network`, `invalid_data`와 한국어 설명으로 제공한다. 외부 오류 본문은 노출하지 않는다.
- 시간은 주입받는다. 캐시 시각보다 데모 시간이 뒤로 돌아가면 다시 조회한다. 초기화 전에 시작한 요청은 초기화 후 캐시나 상태를 되살리지 않는다.
- `scripts/check-weather.ts`: 독립적인 수동 실호출 명령. `.env`를 읽지 않는다. 성공 시 0, 실패 시 1로 종료한다.
- `test/weather.test.ts`, `test/fixtures/weather/`: 실제 응답을 저장한 자료와 장애 주입을 사용하는 테스트 24개. 자동 테스트는 외부 API를 호출하지 않는다.

## t10에서 통합하기

해당 작업의 전용 워크트리에서 이 브랜치의 구현 커밋을 cherry-pick한다. 실행 중인 드레인의 브랜치나 승인 상태는 수동으로 바꾸지 않는다.

```bash
git log -1 codex/parallel-weather
git cherry-pick codex/parallel-weather
```

서버의 구성 지점에서 앱당 한 번 생성한다. 아래 `sample`은 t04의 기존 데이터 조회 함수에 맞춰 연결한다.

```ts
const weather = createWeatherBriefingSource({
  client: createOpenMeteoClient(fetch),
  now: () => app.clock.now().getTime(),
  sample: (request) => existingSampleWeather(request),
});
const briefing = await weather.get({
  latitude: venue.latitude,
  longitude: venue.longitude,
  meetingStart: meeting.startsAt,
  marine: meeting.category === 'surfing',
});
```

`existingSampleWeather`와 위 변수명은 연결 예시이며 현재 브랜치에 존재하는 API가 아니다. 샘플 함수는 `temperatureC`, `precipitationChancePercent`, `windSpeedMs`와 해양 모임의 `waveHeightM`을 반환해야 한다. 현재 시간 대신 모임 시작 시각, 사용자 GPS 대신 장소 좌표를 사용한다.

후속 연결 작업:

1. 기존 기상 브리핑 경계와 비동기 매니저 작업에 연결한다. 실패해도 기존 샘플 데이터가 쓰이도록 한다.
2. 화면에 `label`, `provider`, `fetchedAt`, 제공자 저작자 표시를 보여 준다. `getStatus()`의 결과와 `fallbackMessage`를 통합 상태 행에 반영한다. 호출 전 상태는 `null`이다.
3. 데모 초기화 시 `clear()`를 호출한다. 설정을 공용 `POLICY`로 옮기려면 옵션으로 전달하고 기본값은 중복 관리하지 않는다.
4. t07의 `check:live`에 동일 클라이언트를 연결한다. 아래 수동 검사 기록을 `docs/live-check.md`에 합친다.
5. `live-data` 시나리오를 등록해 실제 서비스 경계와 장부 일관성을 함께 검사한다. 이 브랜치에는 아직 시나리오 등록이나 장부 검증을 가장한 FACT 출력이 없다.
6. README·환경 예제·데모 가이드를 갱신한다. 카메라·HTTPS 및 조립된 전체 제품 검증은 별도로 남아 있다.

## 실제 호출 기록

명령: `node scripts/check-weather.ts --record-fixtures`

- 시각: **2026-11-27 19:00:33 KST** (`2026-11-27T10:00:33.196Z`).
- 제공자: Open-Meteo Forecast API + Marine API.
- 장소: 송정해수욕장 샘플 시설 좌표 `35.1786, 129.1997`.
- 결과: **성공**, 두 요청을 포함해 **1,583ms**.
- 해당 시간대 예보: 기온 15.5°C, 강수확률 0%, 풍속 3.77m/s, 파고 0.64m.
- 원본 응답: `test/fixtures/weather/forecast.json`, `marine.json`; 요청·결과 기록: `recording.json`.
- 이 성공은 HTTP 클라이언트·응답 해석의 실호출 확인이다. 아직 연결되지 않은 UI나 전체 t10 통합의 검증으로 해석하지 않는다.

이후 수동 확인: `node scripts/check-weather.ts`. 테스트 자료 갱신이 필요한 경우에만 `--record-fixtures`를 붙인다. 명령은 `.env`, 세션, 사용자 위치를 사용하지 않는다.

## 제공자 문서 및 이용 조건

2026-11-27 확인:

- [Forecast API](https://open-meteo.com/en/docs): `hourly`, `start_date`, `end_date`, `timezone`, `wind_speed_unit=ms` 사용.
- [Marine API](https://open-meteo.com/en/docs/marine-weather-api): `wave_height`, `cell_selection=sea`; 예보는 항해 안전 판단을 대신하지 않는다.
- [이용 조건](https://open-meteo.com/en/terms): 무료 API는 비상업적 사용용이며 계정·키 없이 조회한다. 일 10,000회, 시간 5,000회, 분 600회 미만 제한을 준수한다. 이 연결은 로컬 비상업적 시연을 전제로 하며 상업적 제품·홍보 용도로 확대할 때 조건을 다시 확인한다.
- [라이선스와 제공 모델 출처](https://open-meteo.com/en/licence): CC BY 4.0 및 원자료 제공자 표시. 화면에 Open-Meteo와 모델 제공자 출처 링크를 유지한다.

예보 범위 밖 날짜나 해안 지점의 누락값은 다른 날짜로 대체하지 않고 샘플로 전환한다. 실시간 라벨은 실제 API에서 받은 **예보**를 뜻하며 실측 관측값이라는 의미가 아니다.

## 검증 결과

이 브랜치의 t02 기준 트리에서 실행:

- `npm ci --no-audit --no-fund`: 성공.
- `npm run typecheck`: 성공.
- `node --test test/weather.test.ts`: 24/24 성공.
- `npm test`: 91/91 성공.
- `npm run build`: 성공.
- `npm run scenario -- all`: 기존 `smoke`, `token-ledger` 2/2 성공.

진행 중인 t03 이후 작업의 최종 검증 결과를 대신하지 않는다. 큐 승인·전체 제품 조립 검사는 기존 드레인에서 계속 진행한다.
