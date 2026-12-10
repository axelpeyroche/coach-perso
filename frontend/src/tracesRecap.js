// Tracés de l'année pour le récap, projetés comme les cartes de l'app (Web Mercator) pour se poser sur les
// tuiles satellite : la carte animée de l'ouverture et l'image fixe de la dernière page.
import { decoderTraces } from "./passages";

export const TUILES_SATELLITE = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
const TERRE_KM = 40075;
const MAX_TUILES = 48;

// Web Mercator ramené à [0, 1] sur les deux axes
const merc = (lat, lon) => {
  const s = Math.sin(Math.max(-85, Math.min(85, lat)) * Math.PI / 180);
  return [(lon + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
};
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

/**
 * Image fixe d'un cadre (boîte Mercator) : tuiles satellite, tracés aux couleurs des sports, points sur les lieux.
 * largeur × hauteur : cadre en pixels ; finesse : densité de l'écran (tuiles plus détaillées si > 1) ;
 * traits : dessiner les tracés ; points : « petits » (lieux trop petits pour qu'on voie leurs tracés), « tous » ou « aucun ».
 * Renvoie { l, h, tuiles: [{ url, x, y, cote }], traits: [{ sport, couleur, lignes: [[x, y, x, y…]…] }]
 * (le sport le plus pratiqué dessous), points: [{ x, y, couleur, principal }] }.
 */
function vueFixe(prep, boite, largeur, hauteur, { finesse = 1, marge = 0.07, traits: avecTraits = true, points: quels = "petits" } = {}) {
  const m = Math.round(Math.min(largeur, hauteur) * marge);
  const cam = cameraPour(boite, largeur, hauteur, { haut: m, bas: m, cote: m });
  const { k, ox, oy } = projecteur(cam, largeur, hauteur);

  // Tuiles de 256 px : le niveau qui colle à l'échelle, un cran plus fin sur un écran dense
  let z = Math.max(1, Math.min(18, Math.round(Math.log2(k / 256) + Math.log2(Math.max(1, finesse)))));
  const plage = (zz) => {
    const n = 2 ** zz;
    return [Math.floor((-ox / k) * n), Math.floor(((largeur - ox) / k) * n), Math.floor((-oy / k) * n), Math.floor(((hauteur - oy) / k) * n)];
  };
  let [tx0, tx1, ty0, ty1] = plage(z);
  while (z > 1 && (tx1 - tx0 + 1) * (ty1 - ty0 + 1) > MAX_TUILES) [tx0, tx1, ty0, ty1] = plage(--z);
  const n = 2 ** z, cote = k / n, tuiles = [];
  for (let ty = Math.max(0, ty0); ty <= Math.min(n - 1, ty1); ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      tuiles.push({
        url: TUILES_SATELLITE.replace("{z}", z).replace("{y}", ty).replace("{x}", ((tx % n) + n) % n),
        x: Math.round(((tx / n) * k + ox) * 10) / 10, y: Math.round(((ty / n) * k + oy) * 10) / 10,
        cote: Math.round(cote * 10) / 10 + 0.5,   // un demi-pixel de recouvrement : pas de joint visible
      });
    }
  }

  // Lignes en pixels, groupées par sport ; un point à moins d'un pixel et demi du précédent ne sert à rien,
  // un morceau qui ne passe pas par le cadre non plus
  const parSport = new Map();
  if (avecTraits) {
    const [bx0, by0, bx1, by1] = [-ox / k, -oy / k, (largeur - ox) / k, (hauteur - oy) / k];
    for (const j of prep.ordre) {
      const tr = prep.traces[j];
      const [x0, y0, x1, y1] = tr.boite;
      if (x1 < bx0 || x0 > bx1 || y1 < by0 || y0 > by1) continue;
      if (!parSport.has(tr.sport)) parSport.set(tr.sport, []);
      const lignes = parSport.get(tr.sport);
      for (const mc of tr.morceaux) {
        let px = mc[0] * k + ox, py = mc[1] * k + oy;
        const l = [Math.round(px * 10) / 10, Math.round(py * 10) / 10];
        for (let i = 2; i < mc.length; i += 2) {
          const x = mc[i] * k + ox, y = mc[i + 1] * k + oy;
          if (i < mc.length - 2 && Math.abs(x - px) + Math.abs(y - py) < 1.4) continue;
          l.push(Math.round(x * 10) / 10, Math.round(y * 10) / 10);
          px = x; py = y;
        }
        if (l.length >= 4) lignes.push(l);
      }
    }
  }
  const rang = new Map(prep.sports.map((sp, i) => [sp.sport, i]));
  const traits = [...parSport].sort((a, b) => (rang.get(a[0]) ?? 99) - (rang.get(b[0]) ?? 99))
    .map(([sport, lignes]) => ({ sport, couleur: couleurTrace(sport), lignes })).filter((t) => t.lignes.length);

  const seuil = Math.max(10, Math.min(largeur, hauteur) * 0.05), points = [];
  for (const lieu of quels === "aucun" ? [] : prep.lieux) {
    const [x0, y0, x1, y1] = lieu.boite;
    if (quels !== "tous" && (x1 - x0) * k > seuil && (y1 - y0) * k > seuil) continue;
    points.push({ x: ((x0 + x1) / 2) * k + ox, y: ((y0 + y1) / 2) * k + oy, principal: lieu === prep.principal,
      couleur: couleurTrace(prep.traces[lieu.membres[0]].sport) });
  }
  return { l: largeur, h: hauteur, tuiles, traits, points };
}

/**
 * Toute l'année en une image fixe (dernière page, image à partager). Si tout tient dans le cadre en restant
 * lisible : la vue d'ensemble, comme à la fin de l'ouverture. Sinon (sorties loin de chez soi) : le lieu principal
 * en grand, et en encart la carte de tous les lieux de l'année (encart = vue de taille encart.l × encart.h).
 */
export function vueEnsemble(prep, largeur, hauteur, { finesse = 1, marge = 0.07 } = {}) {
  if (!prep) return null;
  const tout = vueFixe(prep, prep.boite, largeur, hauteur, { finesse, marge });
  const [x0, y0, x1, y1] = prep.principal.boite, [bx0, by0, bx1, by1] = prep.boite;
  const part = Math.max((x1 - x0) / Math.max(bx1 - bx0, 1e-9), (y1 - y0) / Math.max(by1 - by0, 1e-9));
  if (prep.lieux.length < 2 || part >= 0.3) return tout;
  const vue = vueFixe(prep, prep.principal.boite, largeur, hauteur, { finesse, marge, points: "aucun" });
  const lE = Math.round(largeur * 0.34), hE = Math.round(lE * 0.78), pad = Math.round(largeur * 0.028);
  // L'encart va dans le coin où il cache le moins de tracés (en haut à droite : la pastille de l'image partagée)
  const coins = [[pad, hauteur - hE - pad], [largeur - lE - pad, hauteur - hE - pad], [pad, pad]];
  const caches = coins.map(([cx, cy]) => {
    let n = 0;
    for (const t of vue.traits) for (const l of t.lignes) for (let i = 0; i < l.length; i += 2) {
      if (l[i] >= cx && l[i] <= cx + lE && l[i + 1] >= cy && l[i + 1] <= cy + hE) n++;
    }
    return n;
  });
  const meilleur = caches.indexOf(Math.min(...caches));
  vue.encart = { ...vueFixe(prep, prep.boite, lE, hE, { finesse, marge: 0.16, traits: false, points: "tous" }),
    x: coins[meilleur][0], y: coins[meilleur][1] };
  return vue;
}
