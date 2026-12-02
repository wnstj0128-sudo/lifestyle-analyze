const STORAGE_KEY = "life-pattern-graph-dashboard-v1";
const SAMPLE_INTERVAL_MS = 1200;
const MANUAL_OVERRIDE_MS = 20 * 60 * 1000;
const MAX_EVENTS = 400;

const ACTIVITY_META = {
  deep_work: { label: "공부/업무", color: "#2f80ed", token: "DW" },
  reading: { label: "책읽기", color: "#6d5bd0", token: "RD" },
  phone: { label: "휴대폰", color: "#d95d39", token: "PH" },
  meal: { label: "식사", color: "#c68a11", token: "ML" },
  moving: { label: "이동", color: "#2f9e44", token: "MV" },
  exercise: { label: "운동", color: "#168a7a", token: "EX" },
  rest: { label: "휴식", color: "#707b84", token: "RS" },
  conversation: { label: "대화", color: "#b24cc7", token: "CV" },
  away: { label: "자리비움", color: "#40484e", token: "AW" },
  unknown: { label: "미분류", color: "#8a9298", token: "UN" },
};

const DEFAULT_PROFILE = {
  name: "사용자",
  occupation: "학생/지식근로자",
  primaryGoal: "집중 시간 확보와 휴대폰 사용 감소",
  focusTargetHours: 5,
  phoneLimitHours: 2,
  sleepTargetHours: 7.5,
  mealWindows: "08:00, 12:30, 19:00",
  homeBase: "집/학교/사무실",
  chronotype: "day",
};

const dom = {};
let state = loadState();
let stream = null;
let sampleTimer = null;
let clockTimer = null;
let previousFrame = null;
let lastLive = null;
let manualOverride = null;

document.addEventListener("DOMContentLoaded", () => {
  bindDom();
  bindEvents();
  hydrateProfile();
  renderManualLabels();
  renderAll();
  tickClock();
  clockTimer = window.setInterval(tickClock, 1000);
});

function bindDom() {
  [
    "camera",
    "analysisCanvas",
    "cameraStatus",
    "liveLabel",
    "startCamera",
    "stopCamera",
    "sampleData",
    "exportData",
    "manualLabels",
    "manualTimer",
    "quickNote",
    "applyNote",
    "profileForm",
    "saveProfile",
    "resetToday",
    "clock",
    "confidenceValue",
    "motionValue",
    "lightValue",
    "locationValue",
    "dayTitle",
    "kpiGrid",
    "eventCount",
    "timeline",
    "graphSvg",
    "graphStats",
    "recommendations",
    "ragStatus",
    "evidenceTable",
    "storageStatus",
  ].forEach((id) => {
    dom[id] = document.getElementById(id);
  });
}

function bindEvents() {
  dom.startCamera.addEventListener("click", startCamera);
  dom.stopCamera.addEventListener("click", stopCamera);
  dom.sampleData.addEventListener("click", seedSampleDay);
  dom.exportData.addEventListener("click", exportData);
  dom.saveProfile.addEventListener("click", saveProfileFromForm);
  dom.resetToday.addEventListener("click", resetToday);
  dom.applyNote.addEventListener("click", applyCurrentNote);
  window.addEventListener("beforeunload", () => {
    persist();
    if (clockTimer) window.clearInterval(clockTimer);
  });
}

function loadState() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) throw new Error("no saved state");
    const parsed = JSON.parse(raw);
    return normalizeState(parsed);
  } catch {
    return normalizeState({});
  }
}

function normalizeState(input) {
  const today = dayKey(Date.now());
  return {
    version: 1,
    profile: { ...DEFAULT_PROFILE, ...(input.profile || {}) },
    days: input.days || {},
    lastSavedAt: input.lastSavedAt || Date.now(),
    activeDay: input.activeDay || today,
  };
}

function getDay() {
  const today = dayKey(Date.now());
  state.activeDay = today;
  if (!state.days[today]) {
    state.days[today] = {
      date: today,
      observations: [],
      samples: [],
      graph: { nodes: [], edges: [] },
      createdAt: Date.now(),
    };
  }
  return state.days[today];
}

function persist() {
  state.lastSavedAt = Date.now();
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  if (dom.storageStatus) {
    dom.storageStatus.textContent = `로컬 저장 ${formatTime(state.lastSavedAt)}`;
  }
}

async function startCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    dom.cameraStatus.textContent = "카메라 API 없음";
    return;
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: 1280 },
        height: { ideal: 720 },
        facingMode: "user",
      },
      audio: false,
    });
    dom.camera.srcObject = stream;
    await dom.camera.play();
    dom.cameraStatus.textContent = "관찰 중";
    dom.startCamera.disabled = true;
    dom.stopCamera.disabled = false;
    previousFrame = null;
    sampleTimer = window.setInterval(sampleFrame, SAMPLE_INTERVAL_MS);
    sampleFrame();
  } catch (error) {
    dom.cameraStatus.textContent = "권한 필요";
    dom.liveLabel.textContent = "카메라 접근 실패";
    console.warn(error);
  }
}

function stopCamera() {
  if (sampleTimer) {
    window.clearInterval(sampleTimer);
    sampleTimer = null;
  }
  if (stream) {
    stream.getTracks().forEach((track) => track.stop());
    stream = null;
  }
  dom.camera.srcObject = null;
  dom.cameraStatus.textContent = "정지";
  dom.startCamera.disabled = false;
  dom.stopCamera.disabled = true;
  renderAll();
}

function sampleFrame() {
  if (!dom.camera.videoWidth || !dom.camera.videoHeight) return;
  const canvas = dom.analysisCanvas;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(dom.camera, 0, 0, canvas.width, canvas.height);
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  const features = extractFeatures(image, canvas.width, canvas.height);
  const classification = classifyActivity(features);
  lastLive = { features, classification, timestamp: Date.now() };
  renderLive(classification, features);
  recordObservation(classification, features, "auto");
  renderAll();
}

function extractFeatures(imageData, width, height) {
  const data = imageData.data;
  const regions = makeRegionStats();
  let totalBrightness = 0;
  let totalSaturation = 0;
  let skinPixels = 0;
  let brightPixels = 0;
  let edgePixels = 0;
  let movingPixels = 0;
  const frame = new Uint8ClampedArray(width * height);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixelIndex = y * width + x;
      const i = pixelIndex * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const brightness = (r + g + b) / 3;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const saturation = max === 0 ? 0 : (max - min) / max;
      const skin = isSkinLike(r, g, b);
      const bright = brightness > 190;

      frame[pixelIndex] = brightness;
      totalBrightness += brightness;
      totalSaturation += saturation;
      if (skin) skinPixels += 1;
      if (bright) brightPixels += 1;

      const region = getRegionName(x, y, width, height);
      regions[region].count += 1;
      regions[region].brightness += brightness;
      regions[region].saturation += saturation;
      if (skin) regions[region].skin += 1;
      if (bright) regions[region].bright += 1;

      if (x > 0 && y > 0) {
        const left = frame[pixelIndex - 1];
        const up = frame[pixelIndex - width];
        if (Math.abs(brightness - left) + Math.abs(brightness - up) > 70) {
          edgePixels += 1;
          regions[region].edges += 1;
        }
      }

      if (previousFrame && Math.abs(brightness - previousFrame[pixelIndex]) > 28) {
        movingPixels += 1;
        regions[region].motion += 1;
      }
    }
  }

  previousFrame = frame;
  const totalPixels = width * height;
  const normalizedRegions = {};
  Object.keys(regions).forEach((key) => {
    const item = regions[key];
    const count = Math.max(1, item.count);
    normalizedRegions[key] = {
      brightness: item.brightness / count / 255,
      saturation: item.saturation / count,
      skinRatio: item.skin / count,
      brightRatio: item.bright / count,
      edgeRatio: item.edges / count,
      motionRatio: item.motion / count,
    };
  });

  const lowerPaperScore =
    normalizedRegions.lowerLeft.brightRatio * 0.35 +
    normalizedRegions.lowerCenter.brightRatio * 0.45 +
    normalizedRegions.lowerRight.brightRatio * 0.2 +
    normalizedRegions.lowerCenter.edgeRatio * 1.2;
  const phoneRectScore =
    normalizedRegions.lowerCenter.brightRatio * 0.9 +
    normalizedRegions.lowerCenter.edgeRatio * 0.7 -
    normalizedRegions.lowerLeft.brightRatio * 0.25 -
    normalizedRegions.lowerRight.brightRatio * 0.25;
  const handToFaceScore =
    normalizedRegions.middleCenter.skinRatio * 0.7 +
    normalizedRegions.lowerCenter.skinRatio * 0.55 +
    normalizedRegions.middleCenter.motionRatio * 1.4;

  return {
    brightness: totalBrightness / totalPixels / 255,
    saturation: totalSaturation / totalPixels,
    skinRatio: skinPixels / totalPixels,
    brightRatio: brightPixels / totalPixels,
    edgeRatio: edgePixels / totalPixels,
    motionRatio: movingPixels / totalPixels,
    lowerPaperScore: clamp(lowerPaperScore, 0, 1),
    phoneRectScore: clamp(phoneRectScore, 0, 1),
    handToFaceScore: clamp(handToFaceScore, 0, 1),
    regions: normalizedRegions,
  };
}

function makeRegionStats() {
  return {
    upperLeft: blankRegion(),
    upperCenter: blankRegion(),
    upperRight: blankRegion(),
    middleLeft: blankRegion(),
    middleCenter: blankRegion(),
    middleRight: blankRegion(),
    lowerLeft: blankRegion(),
    lowerCenter: blankRegion(),
    lowerRight: blankRegion(),
  };
}

function blankRegion() {
  return {
    count: 0,
    brightness: 0,
    saturation: 0,
    skin: 0,
    bright: 0,
    edges: 0,
    motion: 0,
  };
}

function getRegionName(x, y, width, height) {
  const row = y < height / 3 ? "upper" : y < (height * 2) / 3 ? "middle" : "lower";
  const col = x < width / 3 ? "Left" : x < (width * 2) / 3 ? "Center" : "Right";
  return `${row}${col}`;
}

function isSkinLike(r, g, b) {
  return (
    r > 75 &&
    g > 45 &&
    b > 30 &&
    r > g * 1.05 &&
    r > b * 1.18 &&
    Math.max(r, g, b) - Math.min(r, g, b) > 18
  );
}

function classifyActivity(features) {
  if (manualOverride && manualOverride.until > Date.now()) {
    return {
      activity: manualOverride.activity,
      confidence: 0.96,
      source: "manual",
      reasons: ["수동 라벨"],
      locationHint: inferLocation(features),
    };
  }
  if (manualOverride && manualOverride.until <= Date.now()) {
    manualOverride = null;
  }

  const scores = {
    moving: features.motionRatio * 3.8 + features.regions.middleCenter.motionRatio * 1.6,
    phone:
      features.phoneRectScore * 2.4 +
      features.edgeRatio * 0.6 +
      features.regions.lowerCenter.motionRatio * 1.1,
    reading:
      features.lowerPaperScore * 2.2 +
      (1 - features.motionRatio) * 0.55 +
      features.edgeRatio * 0.8,
    meal: features.handToFaceScore * 2 + features.motionRatio * 0.7,
    deep_work:
      (1 - features.motionRatio) * 0.8 +
      features.regions.middleCenter.skinRatio * 0.9 +
      features.edgeRatio * 0.45,
    rest: (1 - features.motionRatio) * 0.85 + (1 - features.edgeRatio) * 0.45,
    away:
      (features.skinRatio < 0.015 ? 1 : 0) +
      (features.motionRatio < 0.012 ? 0.65 : 0) +
      (features.brightness < 0.14 ? 0.35 : 0),
  };

  if (features.brightness < 0.08 && features.motionRatio < 0.02) {
    scores.away += 0.8;
  }
  if (features.motionRatio > 0.16) {
    scores.moving += 0.65;
  }
  if (features.phoneRectScore < 0.09) {
    scores.phone -= 0.25;
  }
  if (features.lowerPaperScore < 0.12) {
    scores.reading -= 0.25;
  }
  if (features.handToFaceScore < 0.08) {
    scores.meal -= 0.2;
  }

  const ranked = Object.entries(scores)
    .sort((a, b) => b[1] - a[1])
    .map(([activity, score]) => ({ activity, score }));
  const best = ranked[0];
  const second = ranked[1];
  let confidence = clamp((best.score - second.score + 0.35) / 1.25, 0.25, 0.92);
  let activity = best.activity;

  if (best.score < 0.42 || confidence < 0.32) {
    activity = "unknown";
    confidence = 0.28;
  }

  return {
    activity,
    confidence,
    source: "auto",
    reasons: describeReasons(activity, features),
    scores,
    locationHint: inferLocation(features),
  };
}

function describeReasons(activity, features) {
  const reasons = [];
  if (features.motionRatio > 0.12) reasons.push("움직임 큼");
  if (features.motionRatio < 0.025) reasons.push("정적 자세");
  if (features.lowerPaperScore > 0.22) reasons.push("하단 문서형 밝은 영역");
  if (features.phoneRectScore > 0.16) reasons.push("하단 작은 밝은 사각형");
  if (features.handToFaceScore > 0.15) reasons.push("손-얼굴 근접 패턴");
  if (features.edgeRatio > 0.17) reasons.push("텍스트/모서리 밀도");
  if (features.brightness < 0.16) reasons.push("어두운 환경");
  if (activity === "unknown") reasons.push("분류 근거 부족");
  return reasons.slice(0, 3);
}

function inferLocation(features) {
  if (features.motionRatio > 0.14) return "이동 중";
  if (features.regions.lowerCenter.edgeRatio > 0.18 || features.lowerPaperScore > 0.18) return "책상 근처";
  if (features.brightness < 0.13) return "저조도 공간";
  if (features.skinRatio < 0.01) return "카메라 밖";
  return "정지 위치";
}

function recordObservation(classification, features, defaultSource) {
  const day = getDay();
  const now = Date.now();
  const activity = classification.activity;
  const source = classification.source || defaultSource;
  const label = ACTIVITY_META[activity]?.label || ACTIVITY_META.unknown.label;
  const sample = {
    at: now,
    activity,
    confidence: round(classification.confidence, 3),
    source,
    features: summarizeFeatures(features),
    reasons: classification.reasons,
    locationHint: classification.locationHint,
  };
  day.samples.push(sample);
  if (day.samples.length > MAX_EVENTS * 4) day.samples.shift();

  const last = day.observations[day.observations.length - 1];
  const shouldMerge =
    last &&
    last.activity === activity &&
    last.source === source &&
    now - last.endAt < SAMPLE_INTERVAL_MS * 4;

  if (shouldMerge) {
    const previousDuration = Math.max(1, last.endAt - last.startAt);
    const newDuration = now - last.startAt;
    last.endAt = now;
    last.durationMs = Math.max(SAMPLE_INTERVAL_MS, newDuration);
    last.confidence = round(
      (last.confidence * previousDuration + classification.confidence * SAMPLE_INTERVAL_MS) /
        (previousDuration + SAMPLE_INTERVAL_MS),
      3,
    );
    last.samples += 1;
    last.reasons = mergeUnique(last.reasons, classification.reasons).slice(0, 4);
    last.locationHint = classification.locationHint;
    last.features = summarizeFeatures(features);
  } else {
    day.observations.push({
      id: `obs-${now}`,
      date: day.date,
      startAt: now,
      endAt: now + SAMPLE_INTERVAL_MS,
      durationMs: SAMPLE_INTERVAL_MS,
      activity,
      label,
      source,
      confidence: round(classification.confidence, 3),
      samples: 1,
      reasons: classification.reasons,
      locationHint: classification.locationHint,
      features: summarizeFeatures(features),
      note: "",
    });
  }

  if (day.observations.length > MAX_EVENTS) {
    day.observations = day.observations.slice(-MAX_EVENTS);
  }

  day.graph = buildGraph(day, state.profile);
  persist();
}

function summarizeFeatures(features) {
  return {
    motion: round(features.motionRatio, 3),
    brightness: round(features.brightness, 3),
    edge: round(features.edgeRatio, 3),
    skin: round(features.skinRatio, 3),
    phoneCue: round(features.phoneRectScore, 3),
    paperCue: round(features.lowerPaperScore, 3),
    handFaceCue: round(features.handToFaceScore, 3),
  };
}

function renderLive(classification, features) {
  const meta = ACTIVITY_META[classification.activity] || ACTIVITY_META.unknown;
  dom.liveLabel.textContent = meta.label;
  dom.confidenceValue.textContent = `${Math.round(classification.confidence * 100)}%`;
  dom.motionValue.textContent = features.motionRatio.toFixed(2);
  dom.lightValue.textContent =
    features.brightness > 0.62 ? "밝음" : features.brightness > 0.24 ? "보통" : "어두움";
  dom.locationValue.textContent = classification.locationHint;
  dom.manualTimer.textContent = manualOverride
    ? `${ACTIVITY_META[manualOverride.activity].label} ${Math.ceil(
        (manualOverride.until - Date.now()) / 60000,
      )}분`
    : "자동";
}

function renderAll() {
  const day = getDay();
  day.graph = buildGraph(day, state.profile);
  renderKpis(day);
  renderTimeline(day);
  renderGraph(day.graph);
  renderRecommendations(day);
  renderEvidence(day);
  hydrateDayTitle();
  renderManualState();
}

function hydrateDayTitle() {
  const date = new Date();
  const label = new Intl.DateTimeFormat("ko-KR", {
    month: "long",
    day: "numeric",
    weekday: "short",
  }).format(date);
  dom.dayTitle.textContent = `${label} 생활 패턴`;
}

function renderKpis(day) {
  const totals = activityTotals(day.observations);
  const focusMs = (totals.deep_work || 0) + (totals.reading || 0);
  const phoneMs = totals.phone || 0;
  const moveMs = (totals.moving || 0) + (totals.exercise || 0);
  const mealMs = totals.meal || 0;
  const focusTarget = hoursToMs(Number(state.profile.focusTargetHours) || 5);
  const phoneLimit = hoursToMs(Number(state.profile.phoneLimitHours) || 2);
  const cards = [
    {
      title: "집중 누적",
      value: durationText(focusMs),
      detail: `${durationText(focusTarget)} 목표`,
      color: ACTIVITY_META.deep_work.color,
      token: "F",
      progress: focusMs / focusTarget,
    },
    {
      title: "휴대폰 추정",
      value: durationText(phoneMs),
      detail: `${durationText(phoneLimit)} 한도`,
      color: ACTIVITY_META.phone.color,
      token: "P",
      progress: phoneMs / phoneLimit,
      reverse: true,
    },
    {
      title: "이동/운동",
      value: durationText(moveMs),
      detail: `${Math.round((moveMs / Math.max(1, totalObservedMs(day))) * 100)}% 활동성`,
      color: ACTIVITY_META.moving.color,
      token: "M",
      progress: moveMs / Math.max(hoursToMs(1), totalObservedMs(day)),
    },
    {
      title: "식사 리듬",
      value: durationText(mealMs),
      detail: `${countEvents(day.observations, "meal")}회 감지`,
      color: ACTIVITY_META.meal.color,
      token: "E",
      progress: Math.min(1, countEvents(day.observations, "meal") / 3),
    },
  ];

  dom.kpiGrid.innerHTML = cards
    .map((card) => {
      const progress = clamp(card.progress || 0, 0, 1);
      const fillColor = card.reverse && progress > 0.85 ? ACTIVITY_META.phone.color : card.color;
      return `
        <article class="kpi-card">
          <div class="kpi-top">
            <h2>${escapeHtml(card.title)}</h2>
            <span class="kpi-icon" style="background:${fillColor}">${card.token}</span>
          </div>
          <strong>${escapeHtml(card.value)}</strong>
          <small>${escapeHtml(card.detail)}</small>
          <div class="progress-track">
            <div class="progress-fill" style="width:${Math.round(progress * 100)}%;background:${fillColor}"></div>
          </div>
        </article>
      `;
    })
    .join("");
}

function renderTimeline(day) {
  const observations = day.observations.slice(-18);
  dom.eventCount.textContent = `${day.observations.length}개 구간`;
  if (!observations.length) {
    dom.timeline.innerHTML = `<div class="timeline-empty">카메라를 시작하거나 샘플 하루를 불러오면 타임라인이 채워집니다.</div>`;
    return;
  }
  const maxDuration = Math.max(...observations.map((item) => item.durationMs), SAMPLE_INTERVAL_MS);
  dom.timeline.innerHTML = observations
    .map((item) => {
      const meta = ACTIVITY_META[item.activity] || ACTIVITY_META.unknown;
      const width = clamp(item.durationMs / maxDuration, 0.12, 1) * 100;
      return `
        <div class="timeline-row">
          <span class="timeline-time">${formatTime(item.startAt)}</span>
          <div class="timeline-bar">
            <div class="timeline-fill" style="width:${width}%;background:${meta.color}">
              ${escapeHtml(meta.label)} · ${Math.round(item.confidence * 100)}%
            </div>
          </div>
          <span class="timeline-duration">${durationText(item.durationMs)}</span>
        </div>
      `;
    })
    .join("");
}

function renderGraph(graph) {
  const svg = dom.graphSvg;
  const nodes = graph.nodes || [];
  const edges = graph.edges || [];
  dom.graphStats.textContent = `${nodes.length} nodes`;
  if (!nodes.length) {
    svg.innerHTML = `<text x="360" y="210" text-anchor="middle" fill="#65727c">그래프 근거 없음</text>`;
    return;
  }

  const positions = layoutGraph(nodes);
  const edgeMarkup = edges
    .filter((edge) => positions[edge.from] && positions[edge.to])
    .map((edge) => {
      const from = positions[edge.from];
      const to = positions[edge.to];
      return `<line class="graph-edge" x1="${from.x}" y1="${from.y}" x2="${to.x}" y2="${to.y}" />`;
    })
    .join("");
  const nodeMarkup = nodes
    .map((node) => {
      const pos = positions[node.id];
      const color = node.color || "#8a9298";
      const radius = node.type === "user" ? 36 : node.type === "recommendation" ? 30 : 26;
      const label = truncate(node.label, node.type === "activity" ? 6 : 8);
      return `
        <g class="graph-node" transform="translate(${pos.x}, ${pos.y})">
          <circle r="${radius}" fill="${color}"></circle>
          <text y="1">${escapeHtml(label)}</text>
        </g>
      `;
    })
    .join("");
  svg.innerHTML = `${edgeMarkup}${nodeMarkup}`;
}

function layoutGraph(nodes) {
  const positions = {};
  const center = { x: 360, y: 210 };
  const rings = {
    user: { radius: 0, start: 0 },
    day: { radius: 90, start: -Math.PI / 2 },
    activity: { radius: 165, start: -Math.PI },
    pattern: { radius: 230, start: -Math.PI / 4 },
    recommendation: { radius: 285, start: Math.PI / 8 },
  };
  const grouped = nodes.reduce((acc, node) => {
    const type = node.type || "pattern";
    if (!acc[type]) acc[type] = [];
    acc[type].push(node);
    return acc;
  }, {});

  Object.keys(grouped).forEach((type) => {
    const list = grouped[type];
    if (type === "user") {
      list.forEach((node) => {
        positions[node.id] = center;
      });
      return;
    }
    const ring = rings[type] || rings.pattern;
    list.forEach((node, index) => {
      const angle = ring.start + (Math.PI * 2 * index) / Math.max(1, list.length);
      positions[node.id] = {
        x: Math.round(center.x + Math.cos(angle) * ring.radius),
        y: Math.round(center.y + Math.sin(angle) * ring.radius * 0.62),
      };
    });
  });
  return positions;
}

function renderRecommendations(day) {
  const recs = retrieveRecommendations(day, state.profile);
  dom.ragStatus.textContent = recs.length ? `${recs.length}개 제안` : "근거 없음";
  if (!recs.length) {
    dom.recommendations.innerHTML = `<div class="empty-state">관찰 데이터가 쌓이면 교정 제안이 생성됩니다.</div>`;
    return;
  }
  dom.recommendations.innerHTML = recs
    .map((rec) => {
      return `
        <article class="recommendation" style="border-left-color:${rec.color}">
          <strong>${escapeHtml(rec.title)}</strong>
          <p>${escapeHtml(rec.body)}</p>
          <small>근거: ${escapeHtml(rec.evidence)}</small>
        </article>
      `;
    })
    .join("");
}

function renderEvidence(day) {
  const recent = day.observations.slice(-12).reverse();
  if (!recent.length) {
    dom.evidenceTable.innerHTML = `<tr><td colspan="4">기록 없음</td></tr>`;
    return;
  }
  dom.evidenceTable.innerHTML = recent
    .map((item) => {
      const meta = ACTIVITY_META[item.activity] || ACTIVITY_META.unknown;
      const cues = [
        ...(item.reasons || []),
        item.locationHint ? `위치 ${item.locationHint}` : "",
        `확신 ${Math.round(item.confidence * 100)}%`,
      ]
        .filter(Boolean)
        .join(", ");
      return `
        <tr>
          <td>${formatTime(item.startAt)}-${formatTime(item.endAt)}</td>
          <td><span class="pill" style="background:${softColor(meta.color)};color:${meta.color}">${escapeHtml(meta.label)}</span></td>
          <td>${escapeHtml(cues)}</td>
          <td>${escapeHtml(item.note || "")}</td>
        </tr>
      `;
    })
    .join("");
}

function renderManualLabels() {
  const order = [
    "deep_work",
    "reading",
    "phone",
    "meal",
    "moving",
    "exercise",
    "conversation",
    "rest",
    "away",
    "unknown",
  ];
  dom.manualLabels.innerHTML = order
    .map((activity) => {
      const meta = ACTIVITY_META[activity];
      return `<button type="button" data-activity="${activity}">${meta.label}</button>`;
    })
    .join("");
  dom.manualLabels.querySelectorAll("button").forEach((button) => {
    button.addEventListener("click", () => {
      const activity = button.dataset.activity;
      manualOverride = {
        activity,
        until: Date.now() + MANUAL_OVERRIDE_MS,
      };
      const features = lastLive?.features || emptyFeatures();
      const classification = {
        activity,
        confidence: 0.98,
        source: "manual",
        reasons: ["사용자 확정"],
        locationHint: inferLocation(features),
      };
      recordObservation(classification, features, "manual");
      renderLive(classification, features);
      renderAll();
    });
  });
}

function renderManualState() {
  dom.manualLabels.querySelectorAll("button").forEach((button) => {
    const active = manualOverride && manualOverride.activity === button.dataset.activity;
    button.classList.toggle("active", Boolean(active));
  });
  if (!manualOverride) dom.manualTimer.textContent = "자동";
}

function applyCurrentNote() {
  const note = dom.quickNote.value.trim();
  if (!note) return;
  const day = getDay();
  const last = day.observations[day.observations.length - 1];
  if (!last) return;
  last.note = note;
  dom.quickNote.value = "";
  persist();
  renderAll();
}

function hydrateProfile() {
  Object.entries(state.profile).forEach(([key, value]) => {
    const input = dom.profileForm.elements[key];
    if (input) input.value = value;
  });
}

function saveProfileFromForm() {
  const data = new FormData(dom.profileForm);
  const next = { ...state.profile };
  data.forEach((value, key) => {
    next[key] = value;
  });
  next.focusTargetHours = Number(next.focusTargetHours) || DEFAULT_PROFILE.focusTargetHours;
  next.phoneLimitHours = Number(next.phoneLimitHours) || DEFAULT_PROFILE.phoneLimitHours;
  next.sleepTargetHours = Number(next.sleepTargetHours) || DEFAULT_PROFILE.sleepTargetHours;
  state.profile = next;
  getDay().graph = buildGraph(getDay(), state.profile);
  persist();
  renderAll();
}

function resetToday() {
  const today = dayKey(Date.now());
  if (!window.confirm("오늘 기록을 초기화할까요?")) return;
  state.days[today] = {
    date: today,
    observations: [],
    samples: [],
    graph: { nodes: [], edges: [] },
    createdAt: Date.now(),
  };
  previousFrame = null;
  persist();
  renderAll();
}

function seedSampleDay() {
  const day = getDay();
  const start = startOfToday();
  const sample = [
    ["deep_work", "09:10", 72, "강의 노트 정리"],
    ["phone", "10:28", 22, "알림 확인"],
    ["reading", "11:05", 48, "책읽기"],
    ["meal", "12:20", 34, "점심"],
    ["moving", "13:05", 28, "이동"],
    ["deep_work", "13:40", 95, "프로젝트 작업"],
    ["phone", "15:35", 44, "짧은 영상"],
    ["exercise", "16:30", 35, "산책"],
    ["reading", "19:40", 42, "독서"],
    ["rest", "20:30", 55, "휴식"],
  ];
  day.observations = sample.map(([activity, time, minutes, note], index) => {
    const [hour, minute] = time.split(":").map(Number);
    const startAt = new Date(start).setHours(hour, minute, 0, 0);
    const durationMs = minutes * 60 * 1000;
    const meta = ACTIVITY_META[activity];
    return {
      id: `sample-${index}-${startAt}`,
      date: day.date,
      startAt,
      endAt: startAt + durationMs,
      durationMs,
      activity,
      label: meta.label,
      source: "sample",
      confidence: 0.86,
      samples: Math.max(1, Math.round(durationMs / SAMPLE_INTERVAL_MS)),
      reasons: sampleReasons(activity),
      locationHint: activity === "moving" ? "이동 중" : "책상 근처",
      features: sampleFeatures(activity),
      note,
    };
  });
  day.samples = [];
  day.graph = buildGraph(day, state.profile);
  persist();
  renderAll();
}

function sampleReasons(activity) {
  const map = {
    deep_work: ["정적 자세", "텍스트/모서리 밀도"],
    reading: ["하단 문서형 밝은 영역", "정적 자세"],
    phone: ["하단 작은 밝은 사각형", "짧은 반복 움직임"],
    meal: ["손-얼굴 근접 패턴"],
    moving: ["움직임 큼"],
    exercise: ["움직임 큼"],
    rest: ["정적 자세"],
  };
  return map[activity] || ["사용자 확정"];
}

function sampleFeatures(activity) {
  const base = {
    motion: 0.02,
    brightness: 0.45,
    edge: 0.12,
    skin: 0.08,
    phoneCue: 0.04,
    paperCue: 0.08,
    handFaceCue: 0.04,
  };
  const patches = {
    moving: { motion: 0.22 },
    exercise: { motion: 0.18 },
    phone: { phoneCue: 0.28, edge: 0.2 },
    reading: { paperCue: 0.32, edge: 0.24 },
    meal: { handFaceCue: 0.3, motion: 0.08 },
    rest: { motion: 0.01, edge: 0.04 },
  };
  return { ...base, ...(patches[activity] || {}) };
}

function exportData() {
  const payload = JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      privacy: "No images or video are stored by this app. Only derived event metadata is exported.",
      state,
    },
    null,
    2,
  );
  const blob = new Blob([payload], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `life-pattern-${dayKey(Date.now())}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function buildGraph(day, profile) {
  const totals = activityTotals(day.observations);
  const totalMs = totalObservedMs(day);
  if (!day.observations.length) return { nodes: [], edges: [] };
  const nodes = [
    {
      id: "user",
      label: profile.name || "사용자",
      type: "user",
      color: "#20282d",
      data: { occupation: profile.occupation, goal: profile.primaryGoal },
    },
    {
      id: "day",
      label: "오늘",
      type: "day",
      color: "#2f80ed",
      data: { date: day.date, totalObservedMs: totalMs },
    },
  ];
  const edges = [{ from: "user", to: "day", label: "observed" }];

  Object.entries(ACTIVITY_META).forEach(([activity, meta]) => {
    const durationMs = totals[activity] || 0;
    if (durationMs <= 0) return;
    nodes.push({
      id: `activity:${activity}`,
      label: meta.label,
      type: "activity",
      color: meta.color,
      data: {
        durationMs,
        share: round(durationMs / Math.max(1, totalMs), 3),
      },
    });
    edges.push({ from: "day", to: `activity:${activity}`, label: "contains" });
  });

  const patterns = derivePatterns(day, profile);
  patterns.forEach((pattern) => {
    nodes.push({
      id: `pattern:${pattern.id}`,
      label: pattern.label,
      type: "pattern",
      color: pattern.color,
      data: pattern,
    });
    edges.push({ from: pattern.from || "day", to: `pattern:${pattern.id}`, label: "evidence" });
  });

  retrieveRecommendations(day, profile).forEach((rec) => {
    nodes.push({
      id: `rec:${rec.id}`,
      label: rec.short,
      type: "recommendation",
      color: rec.color,
      data: rec,
    });
    edges.push({ from: rec.from || "day", to: `rec:${rec.id}`, label: "suggests" });
  });

  return { nodes, edges };
}

function derivePatterns(day, profile) {
  const totals = activityTotals(day.observations);
  const totalMs = totalObservedMs(day);
  const patterns = [];
  const phoneMs = totals.phone || 0;
  const focusMs = (totals.deep_work || 0) + (totals.reading || 0);
  const latePhoneMs = day.observations
    .filter((item) => item.activity === "phone" && new Date(item.startAt).getHours() >= 21)
    .reduce((sum, item) => sum + item.durationMs, 0);
  const longestFocus = longestRun(day.observations, ["deep_work", "reading"]);
  const phoneLimit = hoursToMs(Number(profile.phoneLimitHours) || DEFAULT_PROFILE.phoneLimitHours);
  const focusTarget = hoursToMs(Number(profile.focusTargetHours) || DEFAULT_PROFILE.focusTargetHours);

  if (phoneMs > phoneLimit * 0.8) {
    patterns.push({
      id: "phone-near-limit",
      label: "휴대폰 과다",
      color: ACTIVITY_META.phone.color,
      from: "activity:phone",
      severity: phoneMs > phoneLimit ? "high" : "medium",
      evidence: `${durationText(phoneMs)} / 한도 ${durationText(phoneLimit)}`,
    });
  }
  if (latePhoneMs > 15 * 60 * 1000) {
    patterns.push({
      id: "late-phone",
      label: "야간 휴대폰",
      color: "#d95d39",
      from: "activity:phone",
      severity: "medium",
      evidence: `21시 이후 ${durationText(latePhoneMs)}`,
    });
  }
  if (focusMs < focusTarget * 0.55 && totalMs > hoursToMs(1)) {
    patterns.push({
      id: "focus-short",
      label: "집중 부족",
      color: ACTIVITY_META.deep_work.color,
      from: "activity:deep_work",
      severity: "medium",
      evidence: `${durationText(focusMs)} / 목표 ${durationText(focusTarget)}`,
    });
  }
  if (longestFocus >= 45 * 60 * 1000) {
    patterns.push({
      id: "strong-focus-block",
      label: "긴 집중 블록",
      color: ACTIVITY_META.reading.color,
      from: "activity:deep_work",
      severity: "positive",
      evidence: `최장 ${durationText(longestFocus)}`,
    });
  }
  if (countEvents(day.observations, "meal") < 2 && totalMs > hoursToMs(4)) {
    patterns.push({
      id: "meal-sparse",
      label: "식사 누락 가능",
      color: ACTIVITY_META.meal.color,
      from: "activity:meal",
      severity: "medium",
      evidence: `${countEvents(day.observations, "meal")}회 감지`,
    });
  }
  return patterns;
}

function retrieveRecommendations(day, profile) {
  const totals = activityTotals(day.observations);
  const totalMs = totalObservedMs(day);
  if (!day.observations.length) return [];

  const phoneMs = totals.phone || 0;
  const focusMs = (totals.deep_work || 0) + (totals.reading || 0);
  const movingMs = (totals.moving || 0) + (totals.exercise || 0);
  const mealCount = countEvents(day.observations, "meal");
  const phoneLimit = hoursToMs(Number(profile.phoneLimitHours) || DEFAULT_PROFILE.phoneLimitHours);
  const focusTarget = hoursToMs(Number(profile.focusTargetHours) || DEFAULT_PROFILE.focusTargetHours);
  const recs = [];

  if (phoneMs > phoneLimit) {
    recs.push({
      id: "phone-cut",
      short: "휴대폰 줄이기",
      title: "휴대폰 사용량이 설정 한도를 넘었습니다",
      body: `다음 집중 블록 전 ${Math.min(30, Math.ceil(phoneMs / 60000 / 5) * 5)}분은 알림을 끄고 책상 밖에 두는 방식이 좋습니다.`,
      evidence: `휴대폰 ${durationText(phoneMs)}, 한도 ${durationText(phoneLimit)}`,
      color: ACTIVITY_META.phone.color,
      from: "pattern:phone-near-limit",
    });
  } else if (phoneMs > phoneLimit * 0.75) {
    recs.push({
      id: "phone-watch",
      short: "휴대폰 경계",
      title: "휴대폰 사용량이 한도에 가까워졌습니다",
      body: "남은 시간은 메신저 확인처럼 목적이 분명한 사용만 남기는 편이 좋습니다.",
      evidence: `현재 ${durationText(phoneMs)}, 한도 ${durationText(phoneLimit)}`,
      color: ACTIVITY_META.phone.color,
      from: "activity:phone",
    });
  }

  if (focusMs < focusTarget * 0.5 && totalMs > hoursToMs(1.5)) {
    recs.push({
      id: "focus-block",
      short: "집중 블록",
      title: "집중 시간이 목표보다 낮습니다",
      body: "25분 공부/업무와 5분 휴식을 한 묶음으로 잡고, 첫 묶음은 책읽기 또는 문서 정리처럼 진입 장벽이 낮은 행동으로 시작하세요.",
      evidence: `집중 ${durationText(focusMs)}, 목표 ${durationText(focusTarget)}`,
      color: ACTIVITY_META.deep_work.color,
      from: "pattern:focus-short",
    });
  }

  const latePhoneMs = day.observations
    .filter((item) => item.activity === "phone" && new Date(item.startAt).getHours() >= 21)
    .reduce((sum, item) => sum + item.durationMs, 0);
  if (latePhoneMs > 15 * 60 * 1000) {
    recs.push({
      id: "sleep-guard",
      short: "수면 보호",
      title: "밤 시간대 휴대폰 사용이 수면 리듬을 밀 수 있습니다",
      body: `수면 목표 ${profile.sleepTargetHours}시간을 지키려면 21시 이후 휴대폰 구간 뒤에 10분 정리 루틴을 붙이세요.`,
      evidence: `21시 이후 휴대폰 ${durationText(latePhoneMs)}`,
      color: "#d95d39",
      from: "pattern:late-phone",
    });
  }

  if (movingMs < 20 * 60 * 1000 && totalMs > hoursToMs(3)) {
    recs.push({
      id: "movement-break",
      short: "움직임 보강",
      title: "오래 앉아 있는 패턴이 강합니다",
      body: "다음 전환 시점에 7분 걷기 또는 스트레칭을 넣으면 집중 회복과 졸림 방지에 도움이 됩니다.",
      evidence: `이동/운동 ${durationText(movingMs)}`,
      color: ACTIVITY_META.moving.color,
      from: "activity:moving",
    });
  }

  if (mealCount < 2 && totalMs > hoursToMs(4)) {
    recs.push({
      id: "meal-rhythm",
      short: "식사 리듬",
      title: "식사 기록이 적게 감지되었습니다",
      body: `등록된 식사 리듬(${profile.mealWindows})과 실제 감지 구간을 비교해 끼니 누락 여부를 확인하세요.`,
      evidence: `식사 ${mealCount}회 감지`,
      color: ACTIVITY_META.meal.color,
      from: "pattern:meal-sparse",
    });
  }

  if (!recs.length) {
    recs.push({
      id: "maintain",
      short: "유지",
      title: "현재 기록에서는 큰 위험 신호가 적습니다",
      body: "집중 구간이 끝날 때마다 메모를 남기면 다음 분석에서 직업/목표별 교정 정확도가 올라갑니다.",
      evidence: `${day.observations.length}개 행동 구간`,
      color: ACTIVITY_META.reading.color,
      from: "day",
    });
  }

  return recs.slice(0, 5);
}

function activityTotals(observations) {
  return observations.reduce((acc, item) => {
    acc[item.activity] = (acc[item.activity] || 0) + item.durationMs;
    return acc;
  }, {});
}

function totalObservedMs(day) {
  return day.observations.reduce((sum, item) => sum + item.durationMs, 0);
}

function longestRun(observations, activities) {
  let best = 0;
  let current = 0;
  observations.forEach((item) => {
    if (activities.includes(item.activity)) {
      current += item.durationMs;
      best = Math.max(best, current);
    } else {
      current = 0;
    }
  });
  return best;
}

function countEvents(observations, activity) {
  return observations.filter((item) => item.activity === activity).length;
}

function emptyFeatures() {
  return {
    brightness: 0.45,
    saturation: 0.2,
    skinRatio: 0.05,
    brightRatio: 0.05,
    edgeRatio: 0.08,
    motionRatio: 0.02,
    lowerPaperScore: 0.08,
    phoneRectScore: 0.05,
    handToFaceScore: 0.05,
    regions: makeRegionStats(),
  };
}

function mergeUnique(a = [], b = []) {
  return [...new Set([...a, ...b])];
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function round(value, digits = 2) {
  const base = 10 ** digits;
  return Math.round(value * base) / base;
}

function hoursToMs(hours) {
  return hours * 60 * 60 * 1000;
}

function dayKey(timestamp) {
  const date = new Date(timestamp);
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function startOfToday() {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function formatTime(timestamp) {
  return new Intl.DateTimeFormat("ko-KR", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(timestamp));
}

function durationText(ms) {
  const minutes = Math.max(0, Math.round(ms / 60000));
  if (minutes < 60) return `${minutes}분`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours}시간 ${rest}분` : `${hours}시간`;
}

function tickClock() {
  dom.clock.textContent = formatTime(Date.now());
  if (manualOverride && manualOverride.until <= Date.now()) {
    manualOverride = null;
    renderManualState();
  }
  if (manualOverride) {
    dom.manualTimer.textContent = `${ACTIVITY_META[manualOverride.activity].label} ${Math.ceil(
      (manualOverride.until - Date.now()) / 60000,
    )}분`;
  }
}

function truncate(value, max) {
  const text = String(value);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function softColor(hex) {
  const color = hex.replace("#", "");
  const r = parseInt(color.slice(0, 2), 16);
  const g = parseInt(color.slice(2, 4), 16);
  const b = parseInt(color.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, 0.12)`;
}
