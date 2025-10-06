// ======================== DRAW STATE ========================
let drawHandler = null;   // handler activo de L.Draw.Polygon
let drawing = false;      // flag de estado

// ======================== CONFIG ============================
const DEFAULT_CENTER = [-13.517, -71.978]; // Cusco
const DEFAULT_ZOOM = 12;
const DATA_URL = './data/grid_points.geojson';

// ======================== UI REFS ===========================
const layerSelect      = document.getElementById('layerSelect');
const renderModeEl     = document.getElementById('renderMode');
const btnRefresh       = document.getElementById('btnRefresh');

const btnDrawAOI       = document.getElementById('btnDrawAOI');
const btnAnalyze       = document.getElementById('btnAnalyze');
const btnClear         = document.getElementById('btnClear');

const btnPlantZones    = document.getElementById('btnPlantZones');
const btnSeeEffect     = document.getElementById('btnSeeEffect');
const btnSolarSuggest  = document.getElementById('btnSolarSuggest');

const resultsBox       = document.getElementById('results');

const legendTitleEl    = document.getElementById('legendTitle');
const legendMinEl      = document.getElementById('legendMin');
const legendMaxEl      = document.getElementById('legendMax');

// Tooltip flotante (sobre el mapa)
const aoiTooltip       = document.getElementById('aoiTooltip');
const aoiTooltipBody   = document.getElementById('aoiTooltipBody');

// ======================== STATE =============================
let map, aoiLayerGroup, pointsFC, pointsLayer, heatLayer, drawControl;
let aoiFeature = null;         // GeoJSON del AOI dibujado
let solarSuggestLayer = null;  // capa de sugerencias solares

// Flags de recomendación/acción
let canPlant = false;          // true si la recomendación indicó plantar
let plannedPlanting = false;   // true si usuario pulsó "Plantar en zonas seleccionadas"

// Simulación
const simIntensity = 0.2;      // ΔNDVI (MVP): +0.2
const ndvi_to_temp = 0.5;      // -0.5 °C por +0.1 NDVI

// ===================== HELPERS (estadística) =================
function quantile(arr, q) {
  if (!arr.length) return NaN;
  const a = [...arr].sort((x,y) => x - y);
  const pos = (a.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (a[base+1] !== undefined) return a[base] + rest * (a[base+1] - a[base]);
  return a[base];
}
function clippedRange(values, pLow = 0.05, pHigh = 0.95) {
  const v = values.filter((x) => Number.isFinite(x));
  if (!v.length) return {min: NaN, max: NaN};
  let lo = quantile(v, pLow);
  let hi = quantile(v, pHigh);
  if (lo === hi) { lo = Math.min(...v); hi = Math.max(...v); }
  return { min: lo, max: hi };
}
// Rango “sensato” por propiedad (evita rojos exagerados)
function sensibleRange(prop, values) {
  if (prop === 'temp_c')          return { min: 20,  max: 40  };
  if (prop === 'ndvi')            return { min: 0,   max: 1   };
  if (prop === 'cloud_cover_pct') return { min: 0,   max: 100 };
  return clippedRange(values, 0.05, 0.95);
}

// ===================== INIT ===============================
init();
async function init() {
  initMap();

  await loadPoints();
  setupDraw();
  setupUI();
  updateRenderMode();

  // Re-render al cambiar zoom: recalcula radio (puntos/heat)
  map.on('zoomend', updateRenderMode);

  // Teclas: Enter cierra, Esc cancela
  document.addEventListener('keydown', (e) => {
    if (!drawHandler) return;
    if (e.key === 'Enter' && drawing) {
      try { drawHandler.completeShape(); } catch {}
    }
    if (e.key === 'Escape' && drawing) {
      drawHandler.disable();
      drawing = false;
      map.doubleClickZoom.enable();
      showMsg('Dibujo cancelado.');
    }
  });
}

// ===================== MAP ================================
function initMap() {
  map = L.map('map').setView(DEFAULT_CENTER, DEFAULT_ZOOM);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OSM</a>'
  }).addTo(map);

  aoiLayerGroup = new L.FeatureGroup().addTo(map);
}

// ===================== DATA ===============================
async function loadPoints() {
  const res = await fetch(DATA_URL);
  pointsFC = await res.json();
}

// ===================== DRAW ===============================
function setupDraw() {
  drawControl = new L.Control.Draw({
    draw: {
      marker: false, polyline: false, rectangle: false, circle: false, circlemarker: false,
      polygon: { allowIntersection: false, showArea: true }
    },
    edit: { featureGroup: aoiLayerGroup, edit: true, remove: true }
  });
  map.addControl(drawControl);

  // Finalizar dibujo
  map.on(L.Draw.Event.CREATED, (e) => {
    // limpiar estado de dibujo
    if (drawHandler) { drawHandler.disable(); drawHandler = null; }
    drawing = false;
    map.doubleClickZoom.enable();

    aoiLayerGroup.clearLayers();
    const layer = e.layer;
    aoiLayerGroup.addLayer(layer);
    aoiFeature = layer.toGeoJSON();

    // al dibujar, reinicia flags y UI
    canPlant = false;
    plannedPlanting = false;
    btnPlantZones.disabled = true;
    hideAoiTooltip();

    showMsg('Zona dibujada. Ahora pulsa “Analizar zona”.');
  });
}

// ===================== UI ================================
function setupUI() {
  layerSelect.addEventListener('change', updateRenderMode);
  renderModeEl.addEventListener('change', updateRenderMode);
  btnRefresh.addEventListener('click', updateRenderMode);

  // Dibujar AOI (toggle iniciar/cancelar)
  btnDrawAOI.addEventListener('click', () => {
    if (drawHandler && drawing) {
      drawHandler.disable();
      drawing = false;
      map.doubleClickZoom.enable();
      showMsg('Dibujo cancelado.');
      return;
    }
    drawHandler = new L.Draw.Polygon(map, drawControl.options.draw.polygon);
    drawing = true;
    map.doubleClickZoom.disable();
    drawHandler.enable();

    // doble clic -> terminar
    const finishOnDblClick = () => {
      if (drawHandler && drawing) {
        try { drawHandler.completeShape(); } catch {}
      }
    };
    map.once('dblclick', finishOnDblClick);

    showMsg('Dibujando… (doble-clic o Enter para cerrar, Esc para cancelar)');
  });

  btnAnalyze.addEventListener('click', () => {
    if (!aoiFeature) { showMsg('Primero dibuja una zona.'); return; }
    analyzeAOI(aoiFeature);
  });

  btnClear.addEventListener('click', () => {
    aoiLayerGroup.clearLayers();
    aoiFeature = null;
    canPlant = false;
    plannedPlanting = false;
    btnPlantZones.disabled = true;
    if (solarSuggestLayer) { map.removeLayer(solarSuggestLayer); solarSuggestLayer = null; }
    hideAoiTooltip();
    showMsg('Limpio. Dibuja otra zona para analizar.');
  });

  // Activar plantación (permite siempre tras analizar; confirma si no es recomendada)
  btnPlantZones.addEventListener('click', () => {
    if (!aoiFeature) { showMsg('La zona aún no fue analizada.'); return; }
    if (!canPlant) {
      const go = window.confirm('La zona no fue marcada como prioritaria para plantar. ¿Deseas continuar?');
      if (!go) return;
    }
    plannedPlanting = true;
    // sombrear AOI en verde tenue para indicar planificación
    aoiLayerGroup.clearLayers();
    L.geoJSON(aoiFeature, { style: { color:'#2a7', weight:2, fillColor:'#2a7', fillOpacity:0.12 } })
      .addTo(aoiLayerGroup);
    showMsg('Plantación planificada. Usa “Ver efecto” para ver el cambio en el tooltip.');
  });

  // Simular y ver efecto (solo actualiza tooltip y AOI)
  btnSeeEffect.addEventListener('click', () => {
    if (!aoiFeature) { showMsg('Primero dibuja y analiza una zona.'); return; }
    if (!plannedPlanting) { showMsg('Primero pulsa “Plantar en zonas seleccionadas”.'); return; }
    seeEffect(aoiFeature);
  });

  // Sugerencias solares dentro del AOI
  btnSolarSuggest.addEventListener('click', () => {
    if (!aoiFeature) { showMsg('Dibuja y analiza una zona antes.'); return; }
    suggestSolarInAOI(aoiFeature);
  });
}

// ===================== RENDER SWITCH ======================
function updateRenderMode() {
  const prop = layerSelect.value;
  const mode = renderModeEl.value;

  if (pointsLayer) { map.removeLayer(pointsLayer); pointsLayer = null; }
  if (heatLayer)   { map.removeLayer(heatLayer);   heatLayer = null; }

  if (mode === 'heat') renderHeat(prop);
  else renderPoints(prop);

  const { min, max } = getPropMinMax(prop);
  updateLegend(prop, min, max);
}

// ---------- Puntos ----------
function renderPoints(prop) {
  if (!pointsFC) return;

  const vals = pointsFC.features
    .map(f => f.properties?.[prop])
    .filter(v => typeof v === 'number');
  const { min, max } = sensibleRange(prop, vals);

  function colorScale(v) {
    const t = Math.max(0, Math.min(1, (v - min) / Math.max(1e-9, (max - min))));
    const r = Math.round(255 * t);
    const b = Math.round(255 * (1 - t));
    return `rgb(${r},80,${b})`;
  }
  pointsLayer = L.geoJSON(pointsFC, {
    pointToLayer: (feature, latlng) => {
      const v = feature.properties?.[prop];
      const radius = markerRadius();
      const color = (typeof v === 'number') ? colorScale(v) : '#999';
      return L.circleMarker(latlng, {
        radius, color, weight: 1, fillColor: color, fillOpacity: 0.7
      }).bindTooltip(`${propLabel(prop)}: ${fmt(v)}`, { direction: 'top' });
    }
  }).addTo(map);
}
function markerRadius() {
  const z = map.getZoom();
  return Math.max(7, Math.min(18, 4 + (z - 10) * 1.1));
}

// ---------- Heatmap (1 km celda → ~500 m de influencia) ----------
// metros por pixel según lat/zoom (aprox WebMercator)
function metersPerPixel(lat, zoom) {
  return 156543.03392 * Math.cos(lat * Math.PI / 180) / Math.pow(2, zoom);
}
function pixelsForMeters(meters) {
  const lat = map.getCenter().lat;
  const mpp = metersPerPixel(lat, map.getZoom());
  return Math.max(1, Math.round(meters / mpp));
}
function renderHeat(prop) {
  if (!pointsFC) return;

  const vals = pointsFC.features
    .map(f => f.properties?.[prop])
    .filter(v => typeof v === 'number');
  const { min, max } = sensibleRange(prop, vals);
  const range = Math.max(1e-9, max - min);

  const gamma = 0.6;  // más contraste
  const floor = 0.08; // piso de intensidad

  const heatData = pointsFC.features
    .filter(f => typeof f.properties?.[prop] === 'number')
    .map(f => {
      const v = f.properties[prop];
      let norm = (v - min) / range;
      norm = Math.max(0, Math.min(1, norm));
      let w = Math.pow(norm, gamma);
      w = floor + (1 - floor) * w;
      const [lon, lat] = f.geometry.coordinates;
      return [lat, lon, w];
    });

  const influenceMeters = 500; // medio kilómetro
  const radiusPx = Math.max(12, Math.min(80, pixelsForMeters(influenceMeters)));

  const gradient = {
    0.0: '#2c7bb6',
    0.25: '#abd9e9',
    0.5: '#ffffbf',
    0.75: '#fdae61',
    1.0: '#d7191c'
  };

  heatLayer = L.heatLayer(heatData, {
    radius: radiusPx,
    blur: Math.round(radiusPx * 0.7),
    maxZoom: 19,
    max: 1.0,
    gradient
  }).addTo(map);
}

// ===================== ANALYSIS ===========================
function analyzeAOI(aoi) {
  const pts = filterInside(pointsFC, aoi);
  if (pts.length === 0) { showMsg('No hay datos dentro de la zona.'); hideAoiTooltip(); return; }

  const temp = weightedAvg(pts, 'temp_c');
  const ghi  = weightedAvg(pts, 'ghi_kwh_m2_yr');
  const ndvi = weightedAvg(pts, 'ndvi');
  const cld  = weightedAvg(pts, 'cloud_cover_pct');
  const pop  = weightedAvg(pts, 'pop_dens_km2');

  // Reglas simples de recomendación
  const tempHigh = (temp ?? 0) >= 33.0;
  const ndviLow  = (ndvi ?? 1) < 0.30;
  canPlant = tempHigh && ndviLow;

  // Habilitar el botón de “Plantar…” siempre tras analizar
  btnPlantZones.disabled = false;

  // Pintar AOI
  aoiLayerGroup.clearLayers();
  const color = canPlant ? '#2a7' : '#888';
  L.geoJSON(aoi, { style: { color, weight: 2, fillColor: color, fillOpacity: 0.12 } })
    .addTo(aoiLayerGroup);

  // Tooltip flotante con resumen
  showAoiTooltip({
    temp, ghi, ndvi, cld, pop,
    rec: canPlant
      ? '🌳 Recomendado plantar (alta temp, baja vegetación).'
      : '✅ Zona aceptable por ahora; monitorear.'
  });

  // Panel de resultados (texto en la izquierda)
  resultsBox.innerHTML = `
    <div class="metric"><b>Datos de la zona</b></div>
    <div class="metric">Temperatura media: ${fmt(temp)} °C</div>
    <div class="metric">Radiación (GHI): ${fmt(ghi)} kWh/m²·año</div>
    <div class="metric">NDVI medio: ${fmt(ndvi)}</div>
    <div class="metric">Nubosidad media: ${fmt(cld)} %</div>
    <div class="metric">Densidad pob.: ${fmt(pop)} /km²</div>
    <div class="metric" style="margin-top:8px;"><b>${
      canPlant ? 'Sugerencia: 🌳 plantar en la zona.' : 'Sugerencia: ✅ mantener y monitorear.'
    }</b></div>
  `;
}

// ===================== VER EFECTO (simulación) ============
function seeEffect(aoi) {
  const pts = filterInside(pointsFC, aoi);
  if (pts.length === 0) { showMsg('No hay datos dentro de la zona.'); return; }

  const tempBase = weightedAvg(pts, 'temp_c');
  const ndviBase = weightedAvg(pts, 'ndvi');

  // Modelo MVP: -0.5 °C por +0.1 NDVI
  const newNdvi = clamp((ndviBase ?? 0) + simIntensity, 0, 1);
  const dNdvi   = newNdvi - (ndviBase ?? 0);
  const tempNew = (tempBase ?? 0) - (ndvi_to_temp * (dNdvi / 0.1));
  const delta   = tempNew - (tempBase ?? 0);

  // Pintar AOI con color por delta
  aoiLayerGroup.clearLayers();
  const color = delta < 0 ? '#2a7' : '#888';
  L.geoJSON(aoi, { style: { color, weight: 2, fillColor: color, fillOpacity: 0.16 } })
    .addTo(aoiLayerGroup);

  // Actualizar tooltip (añade Δ)
  showAoiTooltip({
    extra: [
      { label: 'NDVI (antes→después)', value: `${fmt(ndviBase)} → ${fmt(newNdvi)}` },
      { label: 'Temp. (antes→después)', value: `${fmt(tempBase)} °C → ${fmt(tempNew)} °C` },
      { label: 'Δ Temp', value: `${fmt(delta)} °C` }
    ]
  });

  showMsg('Simulación aplicada: revisa el tooltip (antes/después).');
}

// ===================== SOLAR SUGGESTIONS ==================
function suggestSolarInAOI(aoi, maxCount = 30) {
  if (solarSuggestLayer) { map.removeLayer(solarSuggestLayer); solarSuggestLayer = null; }

  const inside = filterInside(pointsFC, aoi);
  // Reglas simples: alta radiación y nubosidad moderada
  const candidates = inside.filter(f => {
    const ghi = f.properties?.['ghi_kwh_m2_yr'];
    const cld = f.properties?.['cloud_cover_pct'];
    return (typeof ghi === 'number' && typeof cld === 'number'
      && ghi >= 2000 && cld <= 45);
  });

  if (candidates.length === 0) {
    showMsg('No hay candidatos solares con las condiciones actuales en esta zona.');
    return;
  }

  candidates.sort((a,b) => (b.properties.ghi_kwh_m2_yr||0) - (a.properties.ghi_kwh_m2_yr||0));
  const top = candidates.slice(0, maxCount);

  solarSuggestLayer = L.layerGroup();
  top.forEach(f => {
    const [lon, lat] = f.geometry.coordinates;
    const m = L.circleMarker([lat, lon], {
      radius: 7, color: '#f39c12', fillColor: '#f39c12', fillOpacity: 0.9, weight: 1
    }).bindTooltip(
      `Candidato solar<br>GHI: ${fmt(f.properties.ghi_kwh_m2_yr)} kWh/m²·año<br>Nubosidad: ${fmt(f.properties.cloud_cover_pct)} %`
    );
    m.addTo(solarSuggestLayer);
  });
  solarSuggestLayer.addTo(map);

  showMsg(`Sugerimos ${top.length} puntos para paneles (priorizados por GHI, nubosidad ≤ 45%).`);
}

// ===================== HELPERS: análisis/UI ===============
function filterInside(fc, polygon) {
  const res = [];
  for (const f of fc.features) if (turf.booleanPointInPolygon(f, polygon)) res.push(f);
  return res;
}
function weightedAvg(features, prop, areaProp = 'cell_area_m2') {
  let wsum = 0, vsum = 0;
  for (const f of features) {
    const v = f.properties?.[prop];
    const w = f.properties?.[areaProp] ?? 1;
    if (typeof v === 'number' && typeof w === 'number') {
      wsum += w; vsum += v * w;
    }
  }
  return wsum > 0 ? vsum / wsum : null;
}
function getPropMinMax(prop) {
  if (!pointsFC) return { min: NaN, max: NaN };
  const vals = pointsFC.features.map(f => f.properties?.[prop]).filter(v => typeof v === 'number');
  if (!vals.length) return { min: NaN, max: NaN };
  return sensibleRange(prop, vals);
}
function updateLegend(prop, min, max) {
  legendTitleEl.textContent = `Rango: ${propLabel(prop)}`;
  legendMinEl.textContent = isFinite(min) ? fmt(min) : '—';
  legendMaxEl.textContent = isFinite(max) ? fmt(max) : '—';
}
function propLabel(prop) {
  switch (prop) {
    case 'temp_c':          return 'Temperatura (°C)';
    case 'ghi_kwh_m2_yr':   return 'Radiación (GHI kWh/m²·año)';
    case 'ndvi':            return 'Vegetación (NDVI)';
    case 'pop_dens_km2':    return 'Personas (densidad /km²)';
    case 'cloud_cover_pct': return 'Nubosidad (%)';
    default:                return prop;
  }
}
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function fmt(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  if (Math.abs(n) >= 1000) return n.toLocaleString(undefined, { maximumFractionDigits: 1 });
  return Number(n).toFixed(2);
}
function showMsg(text) {
  resultsBox.innerHTML = `<div class="metric">${text}</div>`;
}

// Tooltip flotante
function showAoiTooltip(data) {
  // data: { temp, ghi, ndvi, cld, pop, rec, extra? }
  const lines = [];
  if (typeof data.temp === 'number') lines.push(`<div class="item">🌡️ Temp: <b>${fmt(data.temp)} °C</b></div>`);
  if (typeof data.ghi  === 'number') lines.push(`<div class="item">☀️ GHI: <b>${fmt(data.ghi)} kWh/m²·año</b></div>`);
  if (typeof data.ndvi === 'number') lines.push(`<div class="item">🌳 NDVI: <b>${fmt(data.ndvi)}</b></div>`);
  if (typeof data.cld  === 'number') lines.push(`<div class="item">☁️ Nub.: <b>${fmt(data.cld)} %</b></div>`);
  if (typeof data.pop  === 'number') lines.push(`<div class="item">👥 Dens.: <b>${fmt(data.pop)} /km²</b></div>`);
  if (data.rec) lines.push(`<div class="item"><b>${data.rec}</b></div>`);
  if (Array.isArray(data.extra)) {
    data.extra.forEach(x => lines.push(`<div class="item">${x.label}: <b>${x.value}</b></div>`));
  }
  aoiTooltipBody.innerHTML = lines.join('');
  aoiTooltip.style.display = 'block';
}
function hideAoiTooltip() {
  aoiTooltip.style.display = 'none';
}
