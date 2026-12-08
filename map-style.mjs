export const homeBounds = [[55.98, 57.91], [56.57, 58.17]];
export const basinBounds = [[46.687316, 52.642088], [60.473176, 61.962649]];
export const feature = (type, coordinates, properties = {}) => ({
  type: 'Feature', geometry: { type, coordinates }, properties,
});
export const collection = (features = []) => ({ type: 'FeatureCollection', features });

const osm = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
const esri = '<a href="https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer">Esri</a>, Vantor, Earthstar Geographics, GIS User Community';
const assignment = 'Тематические слои: web_mapping_1, ПГНИУ';
const geojson = (data, attribution) => ({ type: 'geojson', data, ...(attribution ? { attribution } : {}) });
const raster = (url, maxzoom, attribution) => ({ type: 'raster', tiles: [url], tileSize: 256, maxzoom, attribution });
const styleLayer = (id, type, source, paint, filter) => ({ id, type, source, paint, ...(filter ? { filter } : {}) });
const overviewOpacity = (opacity) => ['interpolate', ['linear'], ['zoom'], 6, opacity, 11, opacity * .4];
const [sw, ne] = homeBounds;
const homeRing = [sw, [ne[0], sw[1]], ne, [sw[0], ne[1]], sw];

const thematic = {
  basin: [styleLayer('basin-edge', 'line', 'basin', { 'line-color': '#97471e', 'line-width': 2.8, 'line-opacity': .9 })],
  rivers: [styleLayer('river-lines', 'line', 'rivers', { 'line-color': '#1266af', 'line-width': ['interpolate', ['linear'], ['zoom'], 4, .7, 10, 1.7], 'line-opacity': overviewOpacity(.85) })],
  water: [styleLayer('water-fill', 'fill', 'water', { 'fill-color': '#38a7cf', 'fill-opacity': overviewOpacity(.55), 'fill-outline-color': '#207d9d' })],
  'flood-areas': [styleLayer('flood-polygons', 'fill', 'flood-areas', { 'fill-color': '#d76538', 'fill-opacity': .42, 'fill-outline-color': '#9b391e' })],
  'flood-points': [styleLayer('flood-circles', 'circle', 'flood-points', { 'circle-radius': 4.5, 'circle-color': '#bb4335', 'circle-stroke-color': '#fff', 'circle-stroke-width': 1.3 })],
};

const measurementColor = '#00786c';
const pointFilter = ['==', ['geometry-type'], 'Point'];
const overlays = {
  'home-extent': [styleLayer('home-outline', 'line', 'home-extent', { 'line-color': '#065a55', 'line-width': 2, 'line-dasharray': [3, 2.5] })],
  measurements: [
    styleLayer('measurement-area', 'fill', 'measurements', { 'fill-color': measurementColor, 'fill-opacity': .25 }, ['==', ['geometry-type'], 'Polygon']),
    styleLayer('measurement-line', 'line', 'measurements', { 'line-color': measurementColor, 'line-width': 3 }, ['!=', ['geometry-type'], 'Point']),
    styleLayer('measurement-points', 'circle', 'measurements', { 'circle-radius': ['get', 'radius'], 'circle-color': measurementColor, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 }, pointFilter),
  ],
};

export const layerGroups = { ...thematic, ...overlays };
export const thematicLayerIds = Object.values(thematic).flat().map(({ id }) => id);
export function createStyle(basemap, visibleLayers) {
  const sources = {
    osm: raster('https://tile.openstreetmap.org/{z}/{x}/{y}.png', 19, osm),
    imagery: raster('https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', 20, esri),
    'home-extent': geojson(feature('LineString', homeRing)),
    measurements: geojson(collection()),
    location: geojson(collection()),
  };
  for (const id of Object.keys(thematic)) {
    sources[id] = geojson(new URL(`./data/${id}.geojson`, import.meta.url).href, assignment);
  }
  const withVisibility = (layer, visible) => ({ ...layer, layout: { visibility: visible ? 'visible' : 'none' } });
  return {
    version: 8, sources,
    layers: [
      { id: 'background', type: 'background', paint: { 'background-color': '#e0ece8' } },
      ...['osm', 'imagery'].map((id) => withVisibility({ id, type: 'raster', source: id }, id === basemap)),
      ...['basin', 'water', 'rivers', 'flood-areas', 'flood-points', 'home-extent', 'measurements']
        .flatMap((id) => layerGroups[id].map((layer) => withVisibility(layer, visibleLayers[id]))),
      styleLayer('user-location', 'circle', 'location', { 'circle-radius': 7, 'circle-color': '#1769aa', 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 }),
    ],
  };
}
