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

// ── Ouverture du récap : tous les tracés de l'année, carte plein écran qui voyage ──────────────────

// Couleurs des tracés sur la photo satellite : celles des sports, poussées pour rester vives sur l'imagerie
export const COULEURS_TRACES = {
  course: "#FF9F0A", trail: "#FFD60A", velo: "#64D2FF", marche: "#30D158", randonnee: "#BF5AF2",
  natation: "#0A84FF", autre: "#F2F2F7",
};
export const couleurTrace = (sport) => COULEURS_TRACES[sport] ?? COULEURS_TRACES.autre;

const MONDE = 512;              // taille du monde au zoom 0 chez MapLibre (px)
const ESPACEMENT_M = 12;        // un point gardé tous les ~12 m
const BOND_M = 3000;            // plus de 3 km entre deux points : raté du GPS (ou montre en pause), on lève le crayon
const LIEN_LIEU_KM = 30;        // deux départs à moins de 30 km : même lieu
const MAX_VOYAGES = 5;          // lieux visités un à un par la caméra (les autres apparaissent sur la vue d'ensemble)
// Durées (ms)
export const T = { depart: 700, vol: 1800, dessinLieu: 1200, arretLieu: 500, volFin: 2000, finale: 3400, marge: 900 };

export const versLonLat = (x, y) => [x * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI];

/**
 * Tracés de l'année prêts à animer : points Mercator [0, 1] (Float32Array x, y, x, y…), coupés aux ratés du GPS,
 * regroupés en lieux (le lieu principal = celui des sorties les plus nombreuses), ordonnés pour le dessin :
 * le lieu principal au fil de l'année, puis les autres lieux par date, puis le reste.
 */
export function preparerTournee(carte, annee) {
  if (!carte?.traces?.length) return null;
  const choisis = carte.meta.map((m, i) => [m, i]).filter(([m]) => m[2] === annee)
    .sort((a, b) => String(a[0][4]).localeCompare(String(b[0][4])));
  if (!choisis.length) return null;
  const decodes = decoderTraces(choisis.map(([, i]) => carte.traces[i]));
  const traces = [];
  decodes.forEach((t, k) => {
    const [m] = choisis[k];
    const morceaux = [];
    let morceau = [], plat = NaN, plon = NaN, nb = 0;
    for (let i = 0; i < t.lat.length; i++) {
      const la = t.lat[i], lo = t.lon[i];
      if (!Number.isFinite(la) || !Number.isFinite(lo) || (la === 0 && lo === 0)) continue;
      const d = Number.isFinite(plat) ? 111_195 * Math.hypot((lo - plon) * Math.cos(la * Math.PI / 180), la - plat) : Infinity;
      if (d > BOND_M) {
        if (morceau.length >= 4) morceaux.push(morceau);
        morceau = [];
      } else if (d < ESPACEMENT_M && i < t.lat.length - 1) continue;
      const [x, y] = merc(la, lo);
      morceau.push(x, y);
      plat = la; plon = lo;
    }
    if (morceau.length >= 4) morceaux.push(morceau);
    if (!morceaux.length) return;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const mc of morceaux) for (let i = 0; i < mc.length; i += 2) {
      x0 = Math.min(x0, mc[i]); x1 = Math.max(x1, mc[i]); y0 = Math.min(y0, mc[i + 1]); y1 = Math.max(y1, mc[i + 1]);
    }
    nb += morceaux.reduce((s, mc) => s + mc.length / 2, 0);
    traces.push({
      sport: m[0], km: m[1] || 0, jour: String(m[4] || ""), morceaux: morceaux.map((mc) => Float32Array.from(mc)),
      depart: [morceaux[0][0], morceaux[0][1]], boite: [x0, y0, x1, y1], points: nb,
    });
  });
  if (!traces.length) return null;

  // Lieux : départs reliés de proche en proche (30 km)
  const y = traces[0].depart[1];
  const kmParUnite = TERRE_KM * Math.cos(Math.atan(Math.sinh(Math.PI * (1 - 2 * y))));
  const lien = LIEN_LIEU_KM / kmParUnite;
  const lieuDe = new Array(traces.length).fill(-1), lieux = [];
  for (let i = 0; i < traces.length; i++) {
    if (lieuDe[i] >= 0) continue;
    const membres = [i], file = [i];
    lieuDe[i] = lieux.length;
    while (file.length) {
      const a = traces[file.pop()].depart;
      for (let j = 0; j < traces.length; j++) {
        if (lieuDe[j] < 0 && Math.hypot(traces[j].depart[0] - a[0], traces[j].depart[1] - a[1]) <= lien) {
          lieuDe[j] = lieux.length; membres.push(j); file.push(j);
        }
      }
    }
    membres.sort((a, b) => a - b);
    lieux.push({ membres, boite: unionBoites(membres.map((k) => traces[k].boite)), debut: traces[membres[0]].jour,
      km: membres.reduce((s, k) => s + traces[k].km, 0) });
  }
  const principal = lieux.reduce((best, l) => (l.membres.length > best.membres.length ? l : best), lieux[0]);
  const autres = lieux.filter((l) => l !== principal);
  // Les lieux visités : les plus parcourus, dans l'ordre de l'année
  const visites = [...autres].sort((a, b) => b.km - a.km || b.membres.length - a.membres.length).slice(0, MAX_VOYAGES)
    .sort((a, b) => a.debut.localeCompare(b.debut));
  const reste = autres.filter((l) => !visites.includes(l));
  const ordre = [...principal.membres, ...visites.flatMap((l) => l.membres), ...reste.flatMap((l) => l.membres)];

  const sports = {};
  for (const t of traces) {
    const s = (sports[t.sport] ??= { sport: t.sport, nb: 0, km: 0 });
    s.nb++; s.km += t.km;
  }
  return {
    traces, ordre, principal, visites, reste, lieux,
    boite: unionBoites(traces.map((t) => t.boite)),
    sports: Object.values(sports).sort((a, b) => b.nb - a.nb),
  };
}

function unionBoites(boites) {
  return boites.reduce((u, b) => [Math.min(u[0], b[0]), Math.min(u[1], b[1]), Math.max(u[2], b[2]), Math.max(u[3], b[3])],
    [Infinity, Infinity, -Infinity, -Infinity]);
}

// Durée du dessin du lieu principal : plus il y a de sorties, plus elle est longue (6 à 10 s)
const dureePrincipal = (n) => Math.max(6000, Math.min(10000, 4000 + 15 * n));

/** Durée totale de l'animation (ms), marge de fin comprise : ne dépend pas de la taille de l'écran. */
export function dureeTournee(prep) {
  if (!prep) return 0;
  const voyage = prep.visites.length > 0 || prep.reste.length > 0;
  return T.depart + dureePrincipal(prep.principal.membres.length)
    + prep.visites.length * (T.vol + T.dessinLieu + T.arretLieu)
    + (voyage ? T.volFin : 0) + T.finale + T.marge;
}

/**
 * Caméra qui montre une boîte (Mercator) dans un écran largeur × hauteur, marges { haut, bas, cote } comprises.
 * Renvoie { x, y, z } : centre Mercator et zoom MapLibre.
 */
export function cameraPour(boite, largeur, hauteur, marges, zoomMax = 16) {
  const [x0, y0, x1, y1] = boite;
  const utileL = Math.max(40, largeur - 2 * marges.cote), utileH = Math.max(40, hauteur - marges.haut - marges.bas);
  const bw = Math.max(x1 - x0, 1e-7), bh = Math.max(y1 - y0, 1e-7);
  const z = Math.max(1, Math.min(zoomMax, Math.log2(Math.min(utileL / (bw * MONDE), utileH / (bh * MONDE)) * 0.92)));
  const monde = MONDE * 2 ** z;
  // La boîte se centre dans la zone utile (entre l'en-tête et le texte du bas), pas au milieu de l'écran
  return { x: (x0 + x1) / 2, y: (y0 + y1) / 2 - (marges.haut - marges.bas) / 2 / monde, z };
}

const lisse = (p) => (p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2);

// Vol d'une caméra à l'autre (van Wijk et Nuij, comme flyTo) : on prend de la hauteur assez vite pour que
// le lieu quitté et le lieu d'arrivée restent à l'écran, la vitesse apparente reste constante.
const RHO = 1.42;
function voler(a, b, p, largeur) {
  const s = lisse(p);
  const w0 = largeur / (MONDE * 2 ** a.z), w1 = largeur / (MONDE * 2 ** b.z);
  const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy);
  const r2 = RHO * RHO, r4 = r2 * r2;
  let u, w;
  if (d < 1e-12) {
    u = s; w = w0 * (w1 / w0) ** s;
  } else {
    const b0 = (w1 * w1 - w0 * w0 + r4 * d * d) / (2 * w0 * r2 * d);
    const b1 = (w1 * w1 - w0 * w0 - r4 * d * d) / (2 * w1 * r2 * d);
    const q0 = Math.log(Math.sqrt(b0 * b0 + 1) - b0), q1 = Math.log(Math.sqrt(b1 * b1 + 1) - b1);
    const S = (q1 - q0) / RHO, r = RHO * s * S + q0;
    u = (w0 / (r2 * d)) * (Math.cosh(q0) * Math.tanh(r) - Math.sinh(q0));
    w = (w0 * Math.cosh(q0)) / Math.cosh(r);
  }
  return { x: a.x + dx * u, y: a.y + dy * u, z: Math.log2(largeur / (w * MONDE)) };
}

/**
 * Tuiles satellite (dans l'ordre où la caméra en aura besoin) : préchargées pendant que le lieu principal se
 * dessine, elles sont déjà là quand la caméra s'envole. Tuiles de 256 px : MapLibre prend le niveau round(z + 1).
 */
export function tuilesTournee(sc, hauteur, max = 260) {
  const vues = [];
  for (const e of sc.etapes.slice(2)) {      // le lieu principal : la carte le charge elle-même au départ
    if (e.type === "vol") for (const p of [0.15, 0.35, 0.5, 0.65, 0.85, 1]) vues.push(voler(e.camA, e.camB, p, sc.largeur));
    else vues.push(e.cam);
  }
  const vus = new Set(), liste = [];
  for (const c of vues) {
    const tz = Math.max(0, Math.min(19, Math.round(c.z + 1))), n = 2 ** tz;
    const demiL = sc.largeur / 2 / (MONDE * 2 ** c.z), demiH = hauteur / 2 / (MONDE * 2 ** c.z);
    const xa = Math.floor((c.x - demiL) * n), xb = Math.floor((c.x + demiL) * n);
    const ya = Math.max(0, Math.floor((c.y - demiH) * n)), yb = Math.min(n - 1, Math.floor((c.y + demiH) * n));
    for (let ty = ya; ty <= yb; ty++) for (let tx = xa; tx <= xb; tx++) {
      const cle = `${tz}/${ty}/${((tx % n) + n) % n}`;
      if (vus.has(cle)) continue;
      vus.add(cle); liste.push(cle);
      if (liste.length >= max) return liste;
    }
  }
  return liste;
}

/**
 * Le scénario pour un écran donné : une suite d'étapes { debut, fin, type, ... }.
 * etatTournee(scenario, t) dit où est la caméra et combien de tracés sont dessinés à l'instant t (ms).
 */
export function scenarioTournee(prep, largeur, hauteur, marges) {
  const cam = (boite) => cameraPour(boite, largeur, hauteur, marges);
  const etapes = [];
  let t = 0, dessines = 0;
  const pousser = (duree, e) => { etapes.push({ debut: t, fin: t + duree, ...e }); t += duree; };
  const camPrincipal = cam(prep.principal.boite);
  let ici = camPrincipal;
  pousser(T.depart, { type: "arret", cam: ici, de: 0, a: 0 });
  const nP = prep.principal.membres.length;
  pousser(dureePrincipal(nP), { type: "dessin", cam: ici, de: 0, a: nP, derive: 0.25 });
  ici = { ...ici, z: ici.z + 0.25 };
  dessines = nP;
  for (const lieu of prep.visites) {
    const vers = cam(lieu.boite), m = lieu.membres.length;
    // Le lieu d'arrivée commence à se dessiner pendant la descente : jamais d'écran vide
    const enVol = Math.min(m, Math.max(1, Math.round(m * 0.3)));
    pousser(T.vol, { type: "vol", de: dessines, a: dessines + enVol, retard: 0.45, camA: ici, camB: vers, lieu });
    pousser(T.dessinLieu, { type: "dessin", cam: vers, de: dessines + enVol, a: dessines + m, lieu });
    dessines += m;
    pousser(T.arretLieu, { type: "arret", cam: vers, de: dessines, a: dessines, lieu });
    ici = vers;
  }
  const n = prep.ordre.length;
  if (prep.visites.length || prep.reste.length) {
    const tout = cam(prep.boite);
    pousser(T.volFin, { type: "vol", de: dessines, a: n, camA: ici, camB: tout, ensemble: true });
    ici = tout;
  }
  pousser(T.finale + T.marge, { type: "arret", cam: ici, de: n, a: n, ensemble: true });
  return { etapes, duree: t, largeur };
}

export function etatTournee(sc, t) {
  const { etapes } = sc;
  const e = etapes.find((x) => t < x.fin) ?? etapes[etapes.length - 1];
  const p = Math.max(0, Math.min(1, (t - e.debut) / (e.fin - e.debut)));
  let cam;
  if (e.type === "vol") cam = voler(e.camA, e.camB, p, sc.largeur);
  else if (e.derive) cam = { ...e.cam, z: e.cam.z + e.derive * lisse(p) };
  else cam = e.cam;
  // Le dessin ralentit en fin d'étape, pour qu'on voie les derniers tracés venir
  const r = e.retard ?? 0, pr = Math.max(0, (p - r) / (1 - r));
  const q = e.type === "dessin" ? 1 - (1 - p) ** 1.6 : pr;
  return { cam, dessines: e.de + (e.a - e.de) * q, etape: e, p };
}

// Position à l'écran d'un point Mercator, pour une caméra MapLibre à plat (sans rotation ni inclinaison)
export function projecteur(cam, largeur, hauteur) {
  const m = MONDE * 2 ** cam.z;
  return { k: m, ox: largeur / 2 - cam.x * m, oy: hauteur / 2 - cam.y * m };
}
