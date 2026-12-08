// Tracés de l'année pour le récap : cadrés sur le terrain habituel et réduits à des lignes en pixels.
import { decoderTraces } from "./passages";

const quantile = (v, q) => [...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(q * v.length))];

/**
 * carte : réponse de /api/traces/carte ; annee : seuls ses tracés sont gardés.
 * Le cadre suit le terrain habituel : les sorties faites très loin (vacances, courses) sortiraient
 * tout le reste de l'image, elles sont laissées de côté.
 * Renvoie des lignes [[x, y, x, y…]…] dans un cadre largeur × hauteur, dans l'ordre des dates.
 */
export function cadrerTraces(carte, annee, largeur, hauteur, marge = 6) {
  if (!carte?.traces?.length) return [];
  const ordre = carte.meta.map((m, i) => [m, i]).filter(([m]) => m[2] === annee)
    .sort((a, b) => String(a[0][4]).localeCompare(String(b[0][4])));
  if (!ordre.length) return [];
  const traces = decoderTraces(ordre.map(([, i]) => carte.traces[i])).filter((t) => t.lat.length > 1);
  if (!traces.length) return [];
  const centres = traces.map((t) => {
    const n = t.lat.length >> 1;
    return [t.lat[n], t.lon[n]];
  });
  const lat0 = quantile(centres.map((c) => c[0]), 0.5), lon0 = quantile(centres.map((c) => c[1]), 0.5);
  const k = Math.cos(lat0 * Math.PI / 180);
  const eloignement = centres.map(([la, lo]) => Math.hypot((lo - lon0) * k, la - lat0));
  const rayon = Math.max(0.03, quantile(eloignement, 0.85) * 1.25);   // au moins 3 km environ
  const gardes = traces.filter((_, i) => eloignement[i] <= rayon);

  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const t of gardes) {
    for (let i = 0; i < t.lat.length; i++) {
      const x = t.lon[i] * k, y = -t.lat[i];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  const e = Math.min((largeur - 2 * marge) / Math.max(1e-9, x1 - x0), (hauteur - 2 * marge) / Math.max(1e-9, y1 - y0));
  const dx = (largeur - (x1 - x0) * e) / 2, dy = (hauteur - (y1 - y0) * e) / 2;
  const pas = Math.max(0.6, largeur / 500);   // un point tous les ~0,6 px suffit
  return gardes.map((t) => {
    const ligne = [];
    let px = NaN, py = NaN;
    for (let i = 0; i < t.lat.length; i++) {
      const x = dx + (t.lon[i] * k - x0) * e, y = dy + (-t.lat[i] - y0) * e;
      if (i && i < t.lat.length - 1 && Math.hypot(x - px, y - py) < pas) continue;
      ligne.push(Math.round(x * 10) / 10, Math.round(y * 10) / 10);
      px = x; py = y;
    }
    return ligne;
  }).filter((l) => l.length >= 4);
}

// Lignes → attribut « d » d'un seul chemin SVG
export function cheminSvg(lignes) {
  let d = "";
  for (const l of lignes) {
    d += `M${l[0]} ${l[1]}`;
    for (let i = 2; i < l.length; i += 2) d += `L${l[i]} ${l[i + 1]}`;
  }
  return d;
}
