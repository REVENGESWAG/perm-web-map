import { lineLength, polygonArea } from './geometry.mjs';
import { basinBounds, collection, createStyle, feature, homeBounds, layerGroups, thematicLayerIds } from './map-style.mjs';

const element = (id) => document.getElementById(id);
const hint = element('hint');
const result = element('result');
const copy = element('copy');
const copyStatus = element('copy-status');
const finish = element('finish');
const undo = element('undo');
const clear = element('clear');
const mapElement = element('map');
const mapNotice = element('map-notice');
const modeButtons = [...document.querySelectorAll('[data-mode]')];
const instructions = {
  length: 'Укажите минимум две точки линии и нажмите «Завершить».',
  area: 'Укажите минимум три вершины по контуру и нажмите «Завершить».',
  coordinate: 'Укажите точку на карте, чтобы получить её координаты WGS 84.',
};

const loadingTimeout = window.setTimeout(() => {
  if (!mapNotice.hidden && mapNotice.textContent === 'Загрузка карты…') {
    mapNotice.textContent = 'Карта загружается дольше обычного. Попробуйте сменить подложку в панели «Слои».';
  }
}, 12000);

try {
  const library = await import('./vendor/maplibre-6.21.0/maplibre-gl.mjs');
  // Start the background worker from the same origin as the map page.
  library.setWorkerUrl(new URL('./vendor/maplibre-6.21.0/maplibre-gl-worker.mjs', import.meta.url).href);
  initializeMap(library);
} catch (error) {
  window.clearTimeout(loadingTimeout);
  console.error(error);
  mapNotice.textContent = 'Карта не загрузилась. Проверьте подключение и поддержку WebGL.';
}

function initializeMap({ Map, LngLat, Marker, Popup, ScaleControl }) {
  const shared = new URLSearchParams(window.location.hash.slice(1));
  const sharedCenter = readPoint(shared.get('view'));
  // Shared URLs keep the original zoom convention (256-pixel world at zoom 0).
  const sharedZoom = Number(shared.get('z')) - 1;
  const hasView = sharedCenter && sharedZoom >= 1 && sharedZoom <= 19;
  let basemapName = shared.get('base') === 'imagery' ? 'imagery' : 'osm';
  mapElement.dataset.basemap = basemapName;
  const layerInputs = Object.fromEntries(Object.keys(layerGroups).map((id) => [id, element(id)]));
  const map = new Map({
    container: mapElement,
    style: createStyle(basemapName, Object.fromEntries(Object.entries(layerInputs).map(([id, input]) => [id, input.checked]))),
    ...(hasView ? { center: sharedCenter, zoom: sharedZoom } : { bounds: homeBounds, fitBoundsOptions: { padding: 16 } }),
    minZoom: 1, maxZoom: 19, dragRotate: false, pitchWithRotate: false, maxPitch: 0,
  });
  map.touchZoomRotate.disableRotation();
  const goHome = () => map.fitBounds(homeBounds, { padding: 16, duration: 0 });
  element('home').addEventListener('click', goHome);
  element('fit-basin').addEventListener('click', () => {
    setPanel(undefined, true);
    map.fitBounds(basinBounds, { padding: { top: 125, bottom: 36, left: 22, right: 28 }, duration: 450 });
  });
  const zoomIn = element('zoom-in');
  const zoomOut = element('zoom-out');
  function updateZoomButtons() {
    zoomIn.disabled = map.getZoom() >= map.getMaxZoom();
    zoomOut.disabled = map.getZoom() <= map.getMinZoom();
  }
  zoomIn.addEventListener('click', () => map.zoomIn());
  zoomOut.addEventListener('click', () => map.zoomOut());
  map.on('zoomend', updateZoomButtons);
  updateZoomButtons();

  const baseInputs = [...document.querySelectorAll('input[name="basemap"]')];
  for (const input of baseInputs) {
    input.checked = input.value === basemapName;
    input.addEventListener('change', () => {
      basemapName = input.value;
      mapElement.dataset.basemap = basemapName;
      for (const { value } of baseInputs) setVisibility(value, value === basemapName);
    });
  }

  function setVisibility(id, visible) {
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
  }
  function syncLayer(id) {
    for (const layer of layerGroups[id]) setVisibility(layer.id, layerInputs[id].checked);
  }
  for (const [id, input] of Object.entries(layerInputs)) input.addEventListener('change', () => syncLayer(id));
  map.once('load', () => {
    for (const { value } of baseInputs) setVisibility(value, value === basemapName);
    for (const id of Object.keys(layerInputs)) syncLayer(id);
    renderMeasurement();
  });
  map.on('sourcedata', (event) => {
    if (event.sourceId === basemapName && event.sourceDataType === 'content') mapNotice.hidden = true;
  });
  map.once('idle', () => {
    window.clearTimeout(loadingTimeout);
    mapNotice.hidden = true;
  });
  map.on('error', (event) => {
    if (event.sourceId === basemapName) {
      mapNotice.textContent = 'Не удалось загрузить часть подложки.';
      mapNotice.hidden = false;
    } else if (event.sourceId in layerGroups) {
      flash('Не удалось загрузить тематический слой.');
    }
  });

  map.addControl(new ScaleControl({ unit: 'metric' }), 'bottom-left');
  addRiverCredit(map);

  const numberFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
  const quantity = (value, threshold, smallUnit, largeUnit) => value >= threshold
    ? `${numberFormat.format(value / threshold)} ${largeUnit}`
    : `${numberFormat.format(value)} ${smallUnit}`;
  const requiredPoints = { length: 2, area: 3, coordinate: 1 };
  let mode;
  let drawing = false;
  let points = [];
  let pinMode = false;
  let pin;
  let activePanel;
  const drawer = element('drawer');
  const panelButtons = [...document.querySelectorAll('[data-panel]')];
  const panelTitles = { layers: 'Слои карты', measure: 'Измерения', share: 'Поделиться картой' };
  const mark = element('mark');
  const shareUrl = element('share-url');
  const shareStatus = element('share-status');
  const feedback = element('map-feedback');
  let feedbackTimer;

  function flash(message, duration = 4200) {
    window.clearTimeout(feedbackTimer);
    feedback.textContent = message;
    feedback.hidden = !message;
    if (message && duration) feedbackTimer = window.setTimeout(() => flash(''), duration);
  }

  function updateMapCursor() {
    mapElement.classList.toggle('is-measuring', pinMode || (drawing && activePanel === 'measure'));
  }

  function setPinMode(enabled) {
    pinMode = enabled;
    mark.setAttribute('aria-pressed', String(enabled));
    updateMapCursor();
  }

  function setPanel(panel, restoreFocus = false) {
    const previous = activePanel;
    activePanel = panel;
    drawer.hidden = !panel;
    drawer.dataset.active = panel ?? '';
    for (const button of panelButtons) {
      const selected = button.dataset.panel === panel;
      button.setAttribute('aria-expanded', String(selected));
      element(`${button.dataset.panel}-panel`).hidden = !selected;
      if (restoreFocus && previous === button.dataset.panel) button.focus();
    }
    if (panel) {
      element('drawer-heading').textContent = panelTitles[panel];
      setPinMode(false);
      if (panel === 'share') updateShareUrl();
    }
    updateMapCursor();
  }

  for (const button of panelButtons) {
    button.addEventListener('click', () => {
      if (pinMode) flash('');
      setPanel(activePanel === button.dataset.panel ? undefined : button.dataset.panel);
    });
  }
  element('close-panel').addEventListener('click', () => setPanel(undefined, true));
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (activePanel) setPanel(undefined, true);
    else if (pinMode) {
      setPinMode(false);
      flash('');
      mark.focus();
    }
  });

  const pointText = (point) => {
    const { lat, lng } = point.wrap();
    return `${lat.toFixed(6)},${lng.toFixed(6)}`;
  };

  function readPoint(text) {
    const match = /^(-?\d{1,3}(?:\.\d{1,8})?),(-?\d{1,3}(?:\.\d{1,8})?)$/.exec(text ?? '');
    if (!match) return null;
    const lat = Number(match[1]);
    const lng = Number(match[2]);
    return Math.abs(lat) <= 85.051129 && Math.abs(lng) <= 180 ? [lng, lat] : null;
  }

  function updateShareUrl() {
    const url = new URL(window.location.href);
    url.search = '';
    const params = new URLSearchParams({ view: pointText(map.getCenter()), z: (map.getZoom() + 1).toFixed(4), base: basemapName });
    if (pin) params.set('pin', pointText(pin.getLngLat()));
    url.hash = params.toString();
    if (shareUrl.value !== url.href) shareStatus.textContent = '';
    shareUrl.value = url.href;
  }

  map.on('moveend', () => {
    if (activePanel === 'share') updateShareUrl();
  });
  element('copy-link').addEventListener('click', async () => {
    updateShareUrl();
    try {
      await navigator.clipboard.writeText(shareUrl.value);
      shareStatus.textContent = 'Ссылка скопирована.';
    } catch {
      shareUrl.select();
      shareStatus.textContent = 'Ссылка выделена. Скопируйте её вручную.';
    }
  });

  function placePin(point) {
    pin?.remove();
    const popup = document.createElement('div');
    popup.className = 'pin-popup';
    const title = document.createElement('strong');
    title.textContent = 'Метка';
    const coordinates = document.createElement('div');
    coordinates.textContent = pointText(LngLat.convert(point)).replace(',', ', ');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'text-button';
    remove.textContent = 'Удалить метку';
    remove.addEventListener('click', () => {
      pin.remove();
      pin = undefined;
      if (activePanel === 'share') updateShareUrl();
      flash('Метка удалена.');
    });
    popup.append(title, coordinates, remove);
    const icon = document.createElement('div');
    icon.className = 'pin-icon';
    icon.setAttribute('aria-label', 'Метка');
    icon.innerHTML = '<span class="map-pin"></span>';
    pin = new Marker({ element: icon, anchor: 'bottom' })
      .setLngLat(point).setPopup(new Popup({ offset: 24 }).setDOMContent(popup)).addTo(map);
  }

  const sharedPin = readPoint(shared.get('pin'));
  if (sharedPin) placePin(sharedPin);
  mark.addEventListener('click', () => {
    setPanel(undefined);
    setPinMode(!pinMode);
    flash(pinMode ? 'Укажите место на карте для метки.' : '', 0);
  });

  const locate = element('locate');
  locate.addEventListener('click', () => {
    if (!navigator.geolocation) {
      flash('Браузер не поддерживает определение местоположения.');
      return;
    }
    locate.disabled = true;
    flash('Определяю местоположение…', 0);
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      locate.disabled = false;
      const point = new LngLat(coords.longitude, coords.latitude);
      map.getSource('location')?.setData(feature('Point', point.toArray()));
      map.fitBounds(point.toBounds(Math.max(100, coords.accuracy)), { padding: 40, maxZoom: 15 });
      flash('Ваше местоположение отмечено на карте.');
    }, ({ code }) => {
      locate.disabled = false;
      flash(code === 1 ? 'Браузер не разрешил доступ к местоположению.' : 'Не удалось определить местоположение.');
    }, { timeout: 8000, maximumAge: 30000 });
  });

  function renderMeasurement() {
    const coordinates = points.map((point) => point.toArray());
    const shapes = coordinates.map((point) => feature('Point', point, { radius: mode === 'coordinate' ? 7 : 4 }));
    if (mode === 'area' && coordinates.length >= 3) {
      shapes.push(feature('Polygon', [[...coordinates, coordinates[0]]]));
    } else if (coordinates.length >= 2) {
      shapes.push(feature('LineString', coordinates));
    }
    map.getSource('measurements')?.setData(collection(shapes));

    result.hidden = points.length < (requiredPoints[mode] ?? 1);
    if (result.hidden) {
      result.textContent = '';
    } else if (mode === 'length') {
      result.textContent = quantity(lineLength(points, (a, b) => a.distanceTo(b)), 1000, 'м', 'км');
    } else if (mode === 'area') {
      result.textContent = quantity(polygonArea(points, 6371008.8), 1000000, 'м²', 'км²');
    } else {
      const { lat, lng } = points[0].wrap();
      result.textContent = `Широта ${lat.toFixed(6)}°\nДолгота ${lng.toFixed(6)}°`;
    }

    const drawingShape = drawing && mode !== 'coordinate';
    finish.hidden = !drawingShape;
    finish.disabled = points.length < requiredPoints[mode];
    undo.hidden = !drawingShape || points.length === 0;
    clear.hidden = points.length === 0;
    copy.hidden = mode !== 'coordinate' || points.length === 0;
    copyStatus.textContent = '';
    hint.textContent = drawing ? instructions[mode]
      : points.length ? 'Измерение завершено.' : 'Выберите инструмент и укажите точки на карте.';
    updateMapCursor();
    for (const button of modeButtons) {
      button.setAttribute('aria-pressed', String(drawing && button.dataset.mode === mode));
    }
  }

  for (const button of modeButtons) {
    button.addEventListener('click', () => {
      mode = button.dataset.mode;
      drawing = true;
      points = [];
      layerInputs.measurements.checked = true;
      syncLayer('measurements');
      renderMeasurement();
    });
  }

  function placePoint(point) {
    if (pinMode) {
      setPinMode(false);
      placePin(point);
      flash('Метка добавлена. Её можно отправить через «Поделиться».');
      return;
    }
    if (!drawing || activePanel !== 'measure') return;
    if (mode === 'coordinate') points = [point];
    else if (!points.length || points.at(-1).distanceTo(point) > .01) points.push(point);
    renderMeasurement();
  }

  map.on('click', ({ lngLat, point }) => {
    if (pinMode || (drawing && activePanel === 'measure')) {
      placePoint(lngLat);
      return;
    }
    const layers = thematicLayerIds.filter((id) => map.getLayer(id));
    const [hit] = map.queryRenderedFeatures(point, { layers });
    if (!hit) return;
    const { Name, NAME, name, population } = hit.properties;
    const title = name || NAME || Name;
    if (title) new Popup().setLngLat(lngLat).setText(population == null
      ? title : `${title} · население по данным работы: ${numberFormat.format(population)}`).addTo(map);
  });
  mapElement.addEventListener('keydown', (event) => {
    if (event.target === map.getCanvas() && event.key === 'Enter' && (pinMode || (drawing && activePanel === 'measure'))) {
      event.preventDefault();
      placePoint(map.getCenter());
    }
  });
  finish.addEventListener('click', () => {
    if (points.length < requiredPoints[mode]) return;
    drawing = false;
    renderMeasurement();
    clear.focus();
  });
  undo.addEventListener('click', () => {
    points.pop();
    renderMeasurement();
  });
  clear.addEventListener('click', () => {
    points = [];
    renderMeasurement();
  });
  copy.addEventListener('click', async () => {
    const { lat, lng } = points[0].wrap();
    try {
      await navigator.clipboard.writeText(`${lat.toFixed(6)}, ${lng.toFixed(6)}`);
      copyStatus.textContent = 'Координаты скопированы.';
    } catch {
      copyStatus.textContent = 'Буфер обмена недоступен. Координаты можно выделить и скопировать вручную.';
    }
  });
}

function addRiverCredit(map) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 500 150');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Вайбкодил Моисеенко Илья)');
  svg.classList.add('river-credit');
  svg.innerHTML = `
    <defs><path id="kama-credit-path" d="M15 140 Q48 118 87 127 C124 133 149 142 184 138 S244 134 289 129 S362 115 399 90 Q440 64 470 14"/></defs>
    <text text-anchor="middle" dy=".34em"><textPath href="#kama-credit-path" startOffset="61%">Вайбкодил Моисеенко Илья)</textPath></text>`;
  // The viewBox and bounds are matched in Web Mercator at zoom 11.
  const northwest = [55.98976135, 58.06443997];
  const southeast = [56.33308411, 58.00991667];
  const text = svg.querySelector('text');
  map.getContainer().append(svg);

  function updateLabel() {
    const zoom = map.getZoom() + 1;
    svg.style.display = zoom < 9 || zoom > 16 ? 'none' : '';
    if (svg.style.display === 'none') return;
    const a = map.project(northwest);
    const b = map.project(southeast);
    svg.style.transform = `translate(${a.x}px, ${a.y}px)`;
    svg.setAttribute('width', b.x - a.x);
    svg.setAttribute('height', b.y - a.y);
    const screenSize = Math.min(20, 8 + (zoom - 9) * 3.5);
    text.setAttribute('font-size', screenSize / 2 ** (zoom - 11));
  }

  map.on('move', updateLabel);
  map.on('resize', updateLabel);
  updateLabel();
}
