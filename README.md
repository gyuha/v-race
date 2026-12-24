# v-race

Three.js + TypeScript + Vite로 만든 아케이드 드리프트 레이싱. 코스는 해안도로, 사막 협곡, 설산 고개 세 가지다. 지형, 차량, 텍스처, 소리는 모두 코드로 생성한다.

바로 실행: https://gyuha.com/v-race/ (`main`에 push하면 테스트와 빌드를 거쳐 자동 배포된다)

[Task](https://taskfile.dev)로 실행한다. 의존성은 필요할 때 자동으로 설치된다.

```bash
task dev         # 개발 서버 http://localhost:5188 (포트 변경: PORT=3000 task dev)
task test        # 트랙·물리·랩 판정 테스트
task build       # 타입 검사 + 배포 빌드
task preview     # 배포 빌드를 만들어 실행
```

Task가 없으면 `npm install` 후 `npm run dev`, `npm test`, `npm run build`를 쓴다.

| 키 | 동작 |
|---|---|
| WASD / 방향키 | 가속, 브레이크·후진, 조향 |
| Space (조향과 함께) | 드리프트. 유지하면 부스트 게이지 충전 |
| Shift | 부스트 |
| R | 마지막 체크포인트로 복귀 |
| Esc | 일시정지 (계속, 다시, 메뉴로) |
| M | 소리 끄기·켜기 (다음에 열 때도 유지된다) |

화면 왼쪽 아래 미니맵에서 흰 화살표가 내 차, 색 점이 상대다 (점 색 = 차 색).

메뉴에서 코스, 차량 3종, 상대 수(0~7대), 난이도, 랩 수를 고른다. 방향키와 Enter 또는 마우스로 조작한다.

주행 값(최고속도, 가속, 접지력, 조향, 드리프트, 부스트, 카메라)과 차량별 성능, 상대 난이도는 모두 `src/config.ts`에 있다. 코스 모양은 `src/courses.ts`, 코스별 풍경은 `src/render/`의 `coast.ts`, `desert.ts`, `snow.ts`, 바람에 날리는 먼지와 눈은 `src/render/dust.ts`에 있다. 소리는 `src/audio/`의 `synth.ts`가 파형을 만들고 `sound.ts`가 주행 상태에 맞춰 섞는다. 전체 음량은 `sound.ts`의 `VOLUME`이다.

## 브라우저 검증

`task dev`를 켠 상태에서 실제 Chrome을 키보드 입력만으로 조작한다. 결과 화면은 `artifacts/`에 저장된다.

```bash
task drive -- menu      # 키보드로 메뉴, 일시정지, 재시작
task drive -- race      # 상대 7대와 1랩, 순위, 결과 화면 (LEVEL=0..2 난이도)
task drive              # 혼자 한 바퀴 완주, FPS, 콘솔 에러
task drive -- reverse   # 역주행 한 바퀴 → 랩 불인정
task drive -- edge      # 벽 충돌, R 복귀
COURSE=2 task drive -- race  # 코스 선택: 0 해안(기본), 1 사막, 2 설산. 모든 검증에 쓸 수 있다
```
