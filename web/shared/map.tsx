import 'maplibre-gl/dist/maplibre-gl.css';
import { layers, namedFlavor } from '@protomaps/basemaps';
import { addProtocol, LngLatBounds, Map as GL, Marker, NavigationControl, setWorkerUrl, type StyleSpecification } from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { FileSource, PMTiles, Protocol } from 'pmtiles';
import { useEffect, useRef } from 'react';

setWorkerUrl(workerUrl);
const protocol = new Protocol();
addProtocol('pmtiles', protocol.tile);

/** Zpřístupní mapu uloženou v zařízení. Vyhodí chybu, když soubor není platná mapa. */
export async function openLocalMap(file: File) {
  const map = new PMTiles(new FileSource(file));
  await map.getHeader();
  protocol.add(map);
  return `pmtiles://${file.name}`;
}
export const remoteMap = (path: string) => `pmtiles://${location.origin}${path}`;

const style = (source: string | null): StyleSpecification => {
  const assets = `${location.origin}${import.meta.env.BASE_URL}basemap`;
  return {
    version: 8,
    glyphs: `${assets}/fonts/{fontstack}/{range}.pbf`,
    sprite: `${assets}/sprites/light`,
    sources: source
      ? { osm: { type: 'vector', url: source, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' } }
      : {},
    layers: source ? layers('osm', namedFlavor('light'), { lang: 'cs' }) : [{ id: 'bg', type: 'background', paint: { 'background-color': '#e2e8f0' } }],
  };
};

export interface Pin { id: string; lat: number; lon: number; label: string; color: string; me?: boolean }

const ZLIN: [number, number] = [17.68, 49.226];

export function MapView({ source, pins, onPick, follow, padLeft = 0, focus }: {
  source: string | null;
  pins: Pin[];
  onPick?: (lat: number, lon: number) => void;
  /** Id značky, kterou má mapa sledovat. */
  follow?: string;
  /** Šířka panelu, který zleva překrývá mapu. */
  padLeft?: number;
  /** Změna hodnoty přesune záběr na značku. */
  focus?: { id: string; n: number } | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<GL>(null);
  const markers = useRef(new Map<string, Marker>());
  const fitted = useRef(false);
  const pick = useRef(onPick);
  pick.current = onPick;

  useEffect(() => {
    const gl = new GL({ container: box.current!, style: style(source), center: ZLIN, zoom: 11, maxZoom: 18, attributionControl: { compact: true } });
    gl.addControl(new NavigationControl({ showCompass: false }), 'top-right');
    gl.on('click', (e) => pick.current?.(e.lngLat.lat, e.lngLat.lng));
    gl.on('dragstart', () => (fitted.current = true));
    gl.setPadding({ left: padLeft, top: 0, right: 0, bottom: 0 });
    map.current = gl;
    const known = markers.current;
    return () => {
      known.clear();
      gl.remove();
      map.current = null;
    };
    // Mapa se vytváří jednou, změnu podkladu řeší efekt níže.
    // eslint-disable-next-line
  }, []);

  const shown = useRef(source);
  useEffect(() => {
    if (shown.current !== source) map.current?.setStyle(style(source));
    shown.current = source;
  }, [source]);

  useEffect(() => {
    const gl = map.current!;
    const known = markers.current;
    for (const [id, marker] of known) {
      if (!pins.some((p) => p.id === id)) {
        marker.remove();
        known.delete(id);
      }
    }
    for (const p of pins) {
      let marker = known.get(p.id);
      if (!marker) {
        const element = document.createElement('div');
        element.className = p.me ? 'pin-me' : 'pin';
        marker = new Marker({ element, anchor: p.me ? 'center' : 'bottom', offset: [0, p.me ? 0 : -12] }).setLngLat([p.lon, p.lat]).addTo(gl);
        known.set(p.id, marker);
      }
      marker.setLngLat([p.lon, p.lat]);
      if (p.me) marker.getElement().ariaLabel = p.label;
      else {
        marker.getElement().textContent = p.label;
        marker.getElement().style.background = p.color;
      }
    }
    // Záběr nastavíme jen poprvé, potom si mapu řídí uživatel.
    if (!fitted.current && pins.length > 0) {
      fitted.current = !follow;
      const target = pins.find((p) => p.id === follow);
      if (target) gl.easeTo({ center: [target.lon, target.lat], zoom: Math.max(gl.getZoom(), 13) });
      else {
        const bounds = new LngLatBounds();
        pins.forEach((p) => bounds.extend([p.lon, p.lat]));
        gl.fitBounds(bounds, { padding: 70, maxZoom: 13, animate: false });
      }
    }
  }, [pins, follow]);

  useEffect(() => {
    const target = focus && pins.find((p) => p.id === focus.id);
    if (!target) return;
    fitted.current = false; // znovu sledovat, uživatel si o to řekl
    map.current?.flyTo({ center: [target.lon, target.lat], zoom: Math.max(map.current.getZoom(), 14) });
    if (!follow) fitted.current = true;
    // Jen na vyžádání, ne při každém pohybu značky.
    // eslint-disable-next-line
  }, [focus]);

  return <div ref={box} className="h-full w-full" role="region" aria-label="Mapa" />;
}
