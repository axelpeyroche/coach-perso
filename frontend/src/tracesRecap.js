// Tracés de l'année pour le récap : cadrés sur le terrain habituel, projetés comme les cartes de l'app
// (Web Mercator) pour se poser sur les tuiles satellite, et réduits à des lignes en pixels.
import { decoderTraces } from "./passages";

export const TUILES_SATELLITE = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
const TERRE_KM = 40075;
const MAX_TUILES = 48;

// Web Mercator ramené à [0, 1] sur les deux axes
const merc = (lat, lon) => {
  const s = Math.sin(Math.max(-85, Math.min(85, lat)) * Math.PI / 180);
  return [(lon + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
};
const quantile = (trie, q) => trie[Math.min(trie.length - 1, Math.max(0, Math.floor(q * trie.length)))];

/**
 * Le « terrain habituel » : les départs qui se tiennent de proche en proche autour du coin le plus fréquenté.
 * Une sortie faite ailleurs (vacances, course loin de chez soi) écraserait tout le reste : elle reste hors cadre.
 */
function terrainHabituel(departs, kmParUnite) {
  const lien = 4 / kmParUnite;            // deux départs à moins de 4 km sont du même coin
  const n = departs.length;
  const proches = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= lien;
  let coeur = 0, meilleur = -1;
  for (let i = 0; i < n; i++) {
    let v = 0;
    for (let j = 0; j < n; j++) if (proches(departs[i], departs[j])) v++;
    if (v > meilleur) { meilleur = v; coeur = i; }
  }
  const garde = new Array(n).fill(false);
  const file = [coeur];
  garde[coeur] = true;
  while (file.length) {
    const i = file.pop();
    for (let j = 0; j < n; j++) {
      if (!garde[j] && proches(departs[i], departs[j])) { garde[j] = true; file.push(j); }
    }
  }
  return garde;
}

/**
 * carte : réponse de /api/traces/carte ; annee : seuls ses tracés sont gardés.
 * largeur × hauteur : cadre en pixels ; finesse : densité de l'écran (tuiles plus détaillées si > 1).
 * Renvoie { lignes: [[x, y, x, y…]…] dans l'ordre des dates, tuiles: [{ url, x, y, cote }] }.
 */
export function cadrerTraces(carte, annee, largeur, hauteur, { finesse = 1 } = {}) {
  const vide = { lignes: [], tuiles: [] };
  if (!carte?.traces?.length) return vide;
  const ordre = carte.meta.map((m, i) => [m, i]).filter(([m]) => m[2] === annee)
    .sort((a, b) => String(a[0][4]).localeCompare(String(b[0][4])));
  if (!ordre.length) return vide;
  const traces = decoderTraces(ordre.map(([, i]) => carte.traces[i])).filter((t) => t.lat.length > 1)
    .map((t) => Array.from(t.lat, (la, i) => merc(la, t.lon[i])));   // lat/lon sont des Float64Array
  if (!traces.length) return vide;

  // Échelle km ↔ Mercator prise à la latitude des sorties (assez juste pour quelques dizaines de km)
  const yMilieu = traces[0][0][1];
  const latMilieu = Math.atan(Math.sinh(Math.PI * (1 - 2 * yMilieu))) * 180 / Math.PI;
  const kmParUnite = TERRE_KM * Math.cos(latMilieu * Math.PI / 180);
  const garde = terrainHabituel(traces.map((t) => t[0]), kmParUnite);
  const gardes = traces.filter((_, i) => garde[i]);

  // Cadre : l'essentiel des points (les grandes boucles peuvent déborder du bord), au moins 3 km de côté
  const xs = [], ys = [];
  for (const t of gardes) for (let i = 0; i < t.length; i += 3) { xs.push(t[i][0]); ys.push(t[i][1]); }
  xs.sort((a, b) => a - b);
  ys.sort((a, b) => a - b);
  const minimum = 3 / kmParUnite;
  let x0 = quantile(xs, 0.03), x1 = quantile(xs, 0.97), y0 = quantile(ys, 0.03), y1 = quantile(ys, 0.97);
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const lx = Math.max(minimum, (x1 - x0) * 1.08), ly = Math.max(minimum, (y1 - y0) * 1.08);
  const e = Math.min(largeur / lx, hauteur / ly);          // pixels par unité de Mercator
  const ox = cx - largeur / (2 * e), oy = cy - hauteur / (2 * e);

  // Tuiles satellite : le niveau dont la taille colle à l'échelle, un cran plus fin sur un écran dense
  const zoomExact = Math.log2(e / 256);
  let z = Math.max(2, Math.min(18, Math.round(zoomExact + Math.log2(Math.max(1, finesse)))));
  const plage = (zz) => {
    const n = 2 ** zz;
    return [Math.floor(ox * n), Math.floor((ox + largeur / e) * n), Math.floor(oy * n), Math.floor((oy + hauteur / e) * n)];
  };
  let [tx0, tx1, ty0, ty1] = plage(z);
  while (z > 2 && (tx1 - tx0 + 1) * (ty1 - ty0 + 1) > MAX_TUILES) [tx0, tx1, ty0, ty1] = plage(--z);
  const n = 2 ** z, cote = e / n, tuiles = [];
  for (let ty = Math.max(0, ty0); ty <= Math.min(n - 1, ty1); ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const x = ((tx % n) + n) % n;
      tuiles.push({
        url: TUILES_SATELLITE.replace("{z}", z).replace("{y}", ty).replace("{x}", x),
        x: Math.round((tx / n - ox) * e * 10) / 10, y: Math.round((ty / n - oy) * e * 10) / 10,
        cote: Math.round(cote * 10) / 10 + 0.5,   // un demi-pixel de recouvrement : pas de joint visible
      });
    }
  }

  // Lignes en pixels : un point tous les ~0,6 px ; ce qui sort franchement du cadre est coupé
  const pas = Math.max(0.6, largeur / 500), mx = largeur * 0.1, my = hauteur * 0.1;
  const saut = Math.max(largeur, hauteur) / 3;     // un bond pareil entre deux points est un raté du GPS
  const dedans = (x, y) => x >= -mx && x <= largeur + mx && y >= -my && y <= hauteur + my;
  const lignes = [];
  for (const t of gardes) {
    let ligne = [], px = NaN, py = NaN, avant = false;
    for (let i = 0; i < t.length; i++) {
      const x = (t[i][0] - ox) * e, y = (t[i][1] - oy) * e;
      const bond = Math.hypot(x - px, y - py) > saut;
      if (bond) {                                     // on lève le crayon
        if (ligne.length >= 4) lignes.push(ligne);
        ligne = [];
        avant = false;
      }
      const ici = dedans(x, y);
      if (!ici && !avant) { px = x; py = y; continue; }
      // On rentre dans le cadre : le trait part du dernier point dehors (sauf après un raté du GPS)
      if (ici && !avant && i && !bond && Number.isFinite(px)) ligne.push(Math.round(px * 10) / 10, Math.round(py * 10) / 10);
      if (i && i < t.length - 1 && ici && avant && Math.hypot(x - px, y - py) < pas) continue;
      ligne.push(Math.round(x * 10) / 10, Math.round(y * 10) / 10);
      px = x; py = y; avant = ici;
      if (!ici) {                                   // la ligne sort : on la ferme
        if (ligne.length >= 4) lignes.push(ligne);
        ligne = [];
      }
    }
    if (ligne.length >= 4) lignes.push(ligne);
  }
  return { lignes, tuiles };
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
