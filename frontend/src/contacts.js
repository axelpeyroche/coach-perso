// Contacts du mannequin avec le matériel : mains enroulées autour des barres et des poignées,
// mains à plat sur un appui, pieds posés sur le sol sans traverser chaise, caisse, barre ni autre jambe.
// Les poses (animations.py) disent où vont les mains et les pieds ; ici on règle le contact exact.
import { Vector3 } from "three";

const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1);
const v3 = (a) => new Vector3(a[0], a[1], a[2]);
const borne = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const lisse = (x) => { const t = borne(x); return t * t * (3 - 2 * t); };
const orth = (a, b) => a.clone().addScaledVector(b, -a.dot(b));
function unitaire(...candidats) {
  for (const c of candidats) if (c && c.lengthSq() > 1e-6) return c.clone().normalize();
  return X.clone();
}
export const RAYON = { barre: 0.016, poteau: 0.024, embase: 0.075 };
export const SEMELLE = 0.01;            // la semelle descend d'un centimètre sous le pied nu
const DELTA_PIED = 0.117;               // écart entre l'axe cheville → avant-pied du squelette et celui du modèle (rad)
// Mesures des deux corps : poignet → base des doigts, épaisseur de la paume, avant-pied et talon
export const GABARIT = {
  homme: { main: 0.116, paume: 0.038, avant: [0.055, 0.015, 0.114], pied: [-0.087, 0.086], talon: 0.0541, creux: [0.015, 0.0215], coude: 0.07, marge: 0.028, pouce: [0.095, 0.125] },
  femme: { main: 0.087, paume: 0.016, avant: [0.062, 0.015, 0.111], pied: [-0.076, 0.071], talon: 0.0549, creux: [0.009, 0.016], coude: 0.055, marge: 0.042, pouce: [0.068, 0.103] },
};
// Visage, crâne coiffé et chignon, à tenir à l'écart de la barre : hauteur depuis la nuque, avancée, rayon
const NUQUE = 0.068, COU = 0.073;   // de la base du cou à la nuque, puis au crâne
const COIFFE = {
  homme: [[0.19, 0.09, 0.09], [0.27, 0.075, 0.101], [0.305, 0.078, 0.09]],
  femme: [[0.19, 0.07, 0.085], [0.27, 0.045, 0.103], [0.3, 0.042, 0.092], [0.371, -0.013, 0.038]],
};
// Où passe la barre dans la main, en part de la longueur poignet → base des doigts, et à quelle profondeur sous l'os
const DECALAGE = -0.003;
// Épaisseur du corps autour des os, mesurée sur les deux maillages : vers l'avant, l'arrière et le côté, d'un bout à l'autre
const rond = (...r) => [r, r, r];
const FORMES = {
  homme: {
    cuisse: [[0.125, 0.106, 0.107, 0.106, 0.089, 0.068], [0.097, 0.09, 0.092, 0.096, 0.088, 0.068], [0.066, 0.076, 0.082, 0.082, 0.076, 0.062]],
    tibia: [[0.063, 0.05, 0.045, 0.038, 0.038, 0.04], [0.077, 0.101, 0.104, 0.081, 0.065, 0.046], [0.06, 0.072, 0.073, 0.063, 0.05, 0.039]],
    bassin: [[0.128, 0.13, 0.143, 0.153, 0.154, 0.151], [0.108, 0.118, 0.102, 0.082, 0.066, 0.04], [0.171, 0.163, 0.164, 0.164, 0.155, 0.153]],
    buste: [[0.154, 0.165, 0.18, 0.19, 0.183, 0.15], [0.041, 0.04, 0.075, 0.102, 0.104, 0.092], [0.153, 0.15, 0.175, 0.185, 0.18, 0.15]],
    tete: [[0.07, 0.087, 0.141, 0.171, 0.192, 0.18], [0.06, 0.05, 0.03, 0.02, 0.022, 0.025], [0.08, 0.09, 0.093, 0.088, 0.085, 0.08]],
    bras: rond(0.07, 0.065, 0.062, 0.055, 0.05, 0.048), avantBras: rond(0.05, 0.052, 0.048, 0.042, 0.036, 0.032),
  },
  femme: {
    cuisse: [[0.134, 0.132, 0.125, 0.115, 0.088, 0.055], [0.11, 0.093, 0.075, 0.07, 0.067, 0.066], [0.08, 0.09, 0.09, 0.081, 0.068, 0.056]],
    tibia: [[0.041, 0.035, 0.03, 0.03, 0.032, 0.035], [0.078, 0.108, 0.11, 0.096, 0.052, 0.038], [0.055, 0.057, 0.07, 0.06, 0.042, 0.04]],
    bassin: [[0.119, 0.133, 0.14, 0.143, 0.146, 0.146], [0.108, 0.112, 0.086, 0.056, 0.041, 0.03], [0.205, 0.197, 0.183, 0.171, 0.145, 0.135]],
    buste: [[0.146, 0.162, 0.176, 0.203, 0.2, 0.141], [0.03, 0.02, 0.025, 0.049, 0.077, 0.079], [0.135, 0.118, 0.127, 0.142, 0.15, 0.14]],
    tete: [[0.05, 0.057, 0.09, 0.146, 0.167, 0.158], [0.05, 0.05, 0.045, 0.04, 0.047, 0.066], [0.06, 0.06, 0.07, 0.08, 0.085, 0.085]],
    bras: rond(0.05, 0.05, 0.05, 0.045, 0.04, 0.038), avantBras: rond(0.042, 0.042, 0.038, 0.034, 0.028, 0.025),
  },
};
export const LOGE = { tire: 0.96, appui: 0.76 };   // écart entre la barre et la base des doigts, en part de l'épaisseur de la main

// Coude ou genou : deux os de longueurs a et b entre S et la cible, plié du côté du pôle
export function ik(S, cible, a, b, pole) {
  const d0 = cible.clone().sub(S);
  const dir = unitaire(d0, Y.clone().negate());
  const d = Math.min(Math.max(d0.length(), Math.abs(a - b) + 1e-3), a + b - 1e-3);
  const ca = (a * a + d * d - b * b) / (2 * a * d), sa = Math.sqrt(Math.max(0, 1 - ca * ca));
  const pp = unitaire(orth(pole, dir), orth(Y, dir), orth(X, dir));
  return { milieu: S.clone().addScaledVector(dir, a * ca).addScaledVector(pp, a * sa), fin: S.clone().addScaledVector(dir, d) };
}

// --- Matériel : ce qui se tient, et les volumes que rien ne doit traverser ---
export function lireDecor(anim) {
  const barres = [], halteres = [], solides = [];
  const pave = (c, t, ux = X, uy = Y, uz = Z, appui = false) => solides.push({ c: c.clone(), d: [t[0] / 2, t[1] / 2, t[2] / 2], u: [ux, uy, uz], appui });
  const tige = (a, b, r) => solides.push({ a, b, r });
  for (const d of anim.decor ?? []) {
    if (d.type === "barre" && d.a && d.b) {
      const a = v3(d.a), b = v3(d.b);
      barres.push({ a, b, axe: unitaire(b.clone().sub(a)), l: a.distanceTo(b) });
      tige(a, b, RAYON.barre); barres.at(-1).solide = solides.at(-1);
      if (d.poteaux !== false) for (const e of [a, b]) {
        tige(new Vector3(e.x, 0, e.z), new Vector3(e.x, e.y + 0.02, e.z), RAYON.poteau);
        pave(new Vector3(e.x, 0.009, e.z), [2 * RAYON.embase, 0.018, 2 * RAYON.embase]);
      }
    } else if ((d.type === "boite" || d.type === "tapis") && d.c && d.t) pave(v3(d.c), d.t, X, Y, Z, true);
    else if (d.type === "chaise" && d.c) {
      const { dos, cote } = reperesChaise(d), o = new Vector3(d.c[0], 0, d.c[2]);
      const en = (a, y, b) => o.clone().addScaledVector(dos, a).addScaledVector(cote, b).setY(y);
      pave(en(0, 0.43, 0), [0.42, 0.04, 0.42], X, Y, Z, true);
      for (const a of [-0.18, 0.18]) for (const b of [-0.18, 0.18]) tige(en(a, 0, b), en(a, 0.41, b), 0.015);
      for (const b of [-0.18, 0.18]) tige(en(0.19, 0.45, b), en(0.19, 0.88, b), 0.014);
      pave(en(0.19, 0.78, 0), [0.4, 0.16, 0.025], cote, Y, dos);
    } else if (d.type === "haltere" && d.main) halteres.push(d.main);
  }
  return { barres, halteres, solides };
}
export function reperesChaise(d) {
  const o = v3(d.dossier ?? [-1, 0, 0]), dos = unitaire(new Vector3(o.x, 0, o.z));
  return { dos, cote: new Vector3().crossVectors(Y, dos) };
}
// Profondeur d'un point (d'épaisseur r) dans un volume, et direction pour en sortir ; null s'il est dehors
export function enfoncement(s, p, r = 0) {
  if (s.r) {
    const ab = s.b.clone().sub(s.a), t = borne(p.clone().sub(s.a).dot(ab) / ab.lengthSq()), v = p.clone().sub(s.a.clone().addScaledVector(ab, t)), d = v.length();
    return d < s.r + r ? { prof: s.r + r - d, vers: d > 1e-5 ? v.multiplyScalar(1 / d) : X.clone() } : null;
  }
  const v = p.clone().sub(s.c);
  let mieux = null;
  for (let i = 0; i < 3; i++) {
    const x = v.dot(s.u[i]), e = s.d[i] + r - Math.abs(x);
    if (e <= 0) return null;
    if (!mieux || e < mieux.prof) mieux = { prof: e, vers: s.u[i].clone().multiplyScalar(x < 0 ? -1 : 1) };
  }
  return mieux;
}
// Hauteur du support (sol, tapis, caisse, assise) sous un point
export function support(solides, p, marge = 0.02, tolerance = 0.05) {
  let h = 0;
  for (const s of solides) if (s.appui) {
    const haut = s.c.y + s.d[1];
    if (Math.abs(p.x - s.c.x) < s.d[0] + marge && Math.abs(p.z - s.c.z) < s.d[2] + marge && p.y > haut - tolerance && haut > h) h = haut;
  }
  return h;
}

// --- Mains ---
// Côté de la paume : celui demandé par la pose (ou par la barre tenue), sinon face au sol si la main y est posée, sinon côté fléchisseur, vers le corps ou vers l'avant
export function paume(sq, c, prec, libre = false) {
  const k = sq.cotes[c], s = c === "d" ? 1 : -1;
  const base = new Vector3().crossVectors(k.doigts, k.prise).normalize();
  if (k.paume && Math.abs(base.dot(k.paume)) > 0.05) return base.dot(k.paume) >= 0 ? base : base.negate();
  if (prec) return base.dot(prec) >= 0 ? base : base.negate();
  const dA = unitaire(k.W.clone().sub(k.coude)), fl = orth(k.S.clone().sub(k.coude), dA);
  if (fl.lengthSq() > 1e-8) fl.normalize();
  const note = 0.5 * base.dot(fl) - 0.6 * s * base.dot(sq.L) + 0.6 * base.dot(sq.n) - (!libre && k.W.y < 0.2 ? 5 * base.y : 0);
  return note >= 0 ? base : base.negate();
}

export const centreMain = (k) => k.centre ?? k.W.clone().addScaledVector(k.doigts, 0.055);
// Main refermée sur un axe passant par Q : direction des doigts et paume autour de l'axe pour un avant-bras `f`.
// ext : extension du poignet ; sens : pronation ou supination
function autour(axe, f, ext, sens) {
  const fp = unitaire(orth(f, axe), orth(Y, axe)), P0 = new Vector3().crossVectors(axe, fp).multiplyScalar(sens);
  return { doigts: fp.clone().multiplyScalar(Math.cos(ext)).addScaledVector(P0, -Math.sin(ext)), paume: P0.clone().multiplyScalar(Math.cos(ext)).addScaledVector(fp, Math.sin(ext)) };
}
// 0 : la barre est tirée (suspension, rowing) ; 1 : on pousse dessus (dips)
const pousse = (f) => lisse((-f.y - 0.1) / 0.6);
const extension = (a) => 0.09 + a * 0.75;
const loge = (g, a) => g.main * (LOGE.tire + a * (LOGE.appui - LOGE.tire));
const logeCreux = (g, a) => g.creux[0] + a * (g.creux[1] - g.creux[0]);

function barreTenue(barres, m) {
  let mieux = null;
  for (const b of barres) {
    const t = borne(m.clone().sub(b.a).dot(b.axe), 0.05, b.l - 0.05), q = b.a.clone().addScaledVector(b.axe, t), d = q.distanceTo(m);
    if (d < 0.075 && (!mieux || d < mieux.d)) mieux = { b, q, d };
  }
  return mieux;
}
// Le bras suit le poignet : même pli du coude que dans la pose, longueurs à peine ajustées
function plierBras(k, W, L) {
  const dir = unitaire(k.W0.clone().sub(k.S)), pole = orth(k.coude0.clone().sub(k.S), dir);
  const r = borne(W.distanceTo(k.S) / Math.max(0.05, k.W0.distanceTo(k.S)), 0.84, 1.06);
  k.coude = ik(k.S, W, L[0] * r, L[1] * r, pole).milieu;
  k.W = W;
}

// --- Pieds ---
// Repère du pied chaussé calé sur l'avant-pied : `dir` et `dos` du modèle, semelle (vers la pointe), dessus, pli des orteils
export function cadrePied(k, g, semelle) {
  const [ax, ay] = g.avant, [cx, cy] = g.pied, h = k.sol ?? 0;
  const lg = Math.hypot(ax - cx, ay - cy), cb0 = (ax - cx) / lg, sb0 = (cy - ay) / lg;   // axe cheville → avant-pied, au repos
  const tx = cx - g.talon - ax, talonY = tx * cb0 + ay * sb0, talonX = tx * sb0 - ay * cb0;
  const fp = unitaire(k.O.clone().sub(k.A)), kk = unitaire(k.K.clone().sub(k.A)), wp = unitaire(orth(kk, fp), orth(Y, fp));
  let dir = fp.clone().multiplyScalar(Math.cos(DELTA_PIED)).addScaledVector(wp, -Math.sin(DELTA_PIED));
  let dos = wp.clone().multiplyScalar(Math.cos(DELTA_PIED)).addScaledVector(fp, Math.sin(DELTA_PIED));
  const O = k.O.clone();
  O.y = Math.max(h + ay + semelle, O.y - 0.005);
  const ca = talonY * dir.y + talonX * dos.y, cb = talonY * dos.y - talonX * dir.y;
  const bas = h + (semelle || 0.008);      // hauteur du dessous du talon quand il est posé
  if (O.y - h < 0.05 && O.y + ca < bas) {
    // Le talon ne traverse pas le sol : le pied bascule autour de l'avant-pied jusqu'à s'y poser
    const r = Math.hypot(ca, cb), t0 = Math.atan2(cb, ca), d = Math.acos(borne((bas - O.y) / r, -1, 1));
    const t = Math.abs(t0 + d) < Math.abs(t0 - d) ? t0 + d : t0 - d;
    [dir, dos] = [dir.clone().multiplyScalar(Math.cos(t)).addScaledVector(dos, Math.sin(t)), dos.clone().multiplyScalar(Math.cos(t)).addScaledVector(dir, -Math.sin(t))];
  }
  const long = dir.clone().multiplyScalar(cb0).addScaledVector(dos, sb0), haut = dos.clone().multiplyScalar(cb0).addScaledVector(dir, -sb0);
  // Orteils pliés seulement quand la semelle regarde le sol : pied posé sur les lacets, ils restent dans le prolongement
  const pli = borne(Math.asin(borne(-long.y, -1, 1)), 0, 1.25) * (1 - borne((O.y - h - 0.05 - semelle) / 0.09)) * (1 - borne((-haut.y - 0.25) / 0.3));
  return { O, dir, dos, long, haut, cote: new Vector3().crossVectors(long, haut), pli };
}
// Coupes de la chaussure, du talon à la pointe : [avance, demi-largeur, milieu, dessous, dessus]
export const CHAUSSURE = [
  [-0.158, 0.006, 0.124, 0.012, 0.04], [-0.152, 0.024, 0.124, 0.004, 0.078], [-0.135, 0.034, 0.123, -0.006, 0.104], [-0.1, 0.041, 0.122, -0.008, 0.106],
  [-0.06, 0.043, 0.123, -0.008, 0.102], [-0.025, 0.046, 0.127, -0.008, 0.098], [0.005, 0.052, 0.131, -0.008, 0.088], [0.035, 0.058, 0.132, -0.009, 0.074],
  [0.065, 0.061, 0.132, -0.01, 0.062], [0.095, 0.059, 0.131, -0.009, 0.053], [0.12, 0.051, 0.127, -0.006, 0.046], [0.14, 0.037, 0.122, 0, 0.038],
  [0.152, 0.02, 0.119, 0.006, 0.029], [0.157, 0.004, 0.118, 0.012, 0.02],
];
// Contour d'une coupe à l'angle a : [hauteur, écart latéral] ; dessous plat, dessus bombé
export function tourChaussure(l, bas, haut, a) {
  const c = Math.cos(a), si = Math.sin(a), mi = bas + 0.018;
  const y = si < 0 ? mi + (bas - mi) * Math.abs(si) ** 0.5 : mi + (haut - mi) * si ** 0.85;
  return [y, l * (si < 0.05 ? 1.05 : 1) * Math.sign(c) * Math.abs(c) ** (si < 0 ? 0.32 : 0.8)];
}
const TEMOINS = CHAUSSURE.flatMap(([x, l, z, bas, haut]) => Array.from({ length: 12 }, (_, j) => {
  const [y, large] = tourChaussure(l, bas, haut, ((j + 0.5) / 12) * 2 * Math.PI);
  return [x, y, z + large, borne((x - 0.03) / 0.05, 0, 1)];
}));
// Surface de la chaussure dans l'espace, pour la garder hors du sol, du matériel et de l'autre pied
export function pointsPied(k, g, semelle, cote) {
  const r = cadrePied(k, g, semelle), s = Math.sin(r.pli), c = Math.cos(r.pli), [ax, ay, az] = g.avant;
  return TEMOINS.map(([px, py, pz, w]) => {
    const x = px - ax, y = py - ay, a = x + w * (x * c - y * s - x), b = y + w * (x * s + y * c - y);
    return r.O.clone().addScaledVector(r.long, a).addScaledVector(r.haut, b).addScaledVector(r.cote, cote * (pz - az));
  });
}

// Déplacement minimal qui sépare deux chaussures (axes séparateurs : largeur, longueur et hauteur de chacune, et la largeur du corps)
function chevauchement(P, Q, sq, semelle, g) {
  let mieux = null;
  for (const c of ["d", "g"]) {
    const r = cadrePied(sq.cotes[c], g, semelle);
    for (const axe of [r.cote, r.haut, r.long, sq.L]) {
      let a0 = 9, a1 = -9, b0 = 9, b1 = -9;
      for (const p of P) { const x = p.dot(axe); a0 = Math.min(a0, x); a1 = Math.max(a1, x); }
      for (const p of Q) { const x = p.dot(axe); b0 = Math.min(b0, x); b1 = Math.max(b1, x); }
      const plus = b1 - a0 + 0.004, moins = a1 - b0 + 0.004;
      if (plus <= 0.004 || moins <= 0.004) return null;
      const m = Math.min(plus, moins);
      if (!mieux || m < mieux.m) mieux = { m, v: axe.clone().multiplyScalar(plus < moins ? plus : -moins) };
    }
  }
  return mieux.v;
}

// Place les mains et les pieds d'un squelette sur le matériel. `longueurs` : bras et jambes du mannequin.
export function creerContacts(anim, echantillons, { silhouette, piedsNus = false, longueurs }) {
  const g = GABARIT[silhouette === "femme" ? "femme" : "homme"], semelle = piedsNus ? 0 : SEMELLE;
  const { barres, halteres, solides } = lireDecor(anim);
  const { bras, jambe } = longueurs;

  // La main garde le même sens (pronation ou supination) sur tout le mouvement : choisi une fois, sur l'ensemble des poses
  const envies = (sq, c, b) => {
    const k = sq.cotes[c], s = c === "d" ? 1 : -1, d = orth(k.doigts, b.axe);
    // Doigts donnés le long de la barre (barres parallèles) : ils passent par l'extérieur, pouce vers l'avant
    if (d.length() < 0.5) return { doigts: sq.L.clone().multiplyScalar(s), paume: new Vector3(0, -0.4, 0) };
    return { doigts: d, paume: k.paume ?? (Math.abs(k.doigts.y) < 0.6 ? Y.clone().negate() : sq.n.clone().addScaledVector(sq.u, -0.5)) };
  };
  const sens = {}, memoire = {};
  for (const c of ["d", "g"]) for (const [i, b] of barres.entries()) {
    let note = 0;
    for (const sq of echantillons) {
      const k = sq.cotes[c], t = barreTenue([b], centreMain(k));
      if (!t) continue;
      const f = k.W.clone().sub(k.coude).normalize(), e = envies(sq, c, b), a = extension(pousse(f));
      const p = autour(b.axe, f, a, 1), q = autour(b.axe, f, a, -1);
      note += e.paume.dot(p.paume) - e.paume.dot(q.paume) + 0.8 * (e.doigts.dot(p.doigts) - e.doigts.dot(q.doigts));
    }
    sens[c + i] = note >= 0 ? 1 : -1;
  }

  // Volumes du corps (cuisses, tibias, buste, tête, bras) que les mains et les haltères contournent
  const F = FORMES[silhouette === "femme" ? "femme" : "homme"];
  const volumes = (sq, c, autre = true) => {
    const l = [], v = (a, b, f, forme) => {
      const ab = b.clone().sub(a), ax = unitaire(ab, Y), av = unitaire(orth(f, ax), orth(sq.n, ax), orth(sq.u, ax));
      l.push({ a, ab, L2: Math.max(1e-6, ab.lengthSq()), ax, av, cote: new Vector3().crossVectors(av, ax), forme });
    };
    for (const q of ["d", "g"]) {
      const k = sq.cotes[q], pli = k.K.clone().sub(k.H.clone().add(k.A).multiplyScalar(0.5)).addScaledVector(sq.n, 0.06);
      v(k.H, k.K, pli, F.cuisse); v(k.K, k.A, pli, F.tibia); l.at(-1).jambe = l.at(-2).jambe = true;
      if (autre && q !== c) { v(k.S, k.coude, sq.n, F.bras); v(k.coude, k.W, sq.n, F.avantBras); }
    }
    v(sq.B, sq.M, sq.nP, F.bassin); v(sq.M, sq.E, sq.nC, F.buste); v(sq.E, sq.E.clone().addScaledVector(sq.t, 0.24), sq.nT, F.tete);
    return l;
  };
  // Profondeur d'un point sous la peau (négative au-dehors) et direction de sortie
  const profondeur = (p, v) => {
    const d = p.clone().sub(v.a), t = borne(d.dot(v.ab) / v.L2, 0, 1), i = Math.min(4, Math.floor(t * 5)), f = t * 5 - i;
    d.addScaledVector(v.ab, -t);
    const l = Math.max(1e-6, d.length()), x = d.dot(v.av) / l, y = d.dot(v.cote) / l, z = d.dot(v.ax) / l;
    const r = (q) => v.forme[q][i] + (v.forme[q][i + 1] - v.forme[q][i]) * f, rx = r(x >= 0 ? 0 : 1), ry = r(2), rz = (rx + ry) / 2;
    const e = 1 / Math.sqrt((x / rx) ** 2 + (y / ry) ** 2 + (z / rz) ** 2) - l;
    return { e, n: v.av.clone().multiplyScalar(x / rx ** 2).addScaledVector(v.cote, y / ry ** 2).addScaledVector(v.ax, z / rz ** 2).normalize() };
  };
  const dehors = (sq, c) => sq.L.clone().multiplyScalar(c === "d" ? 1 : -1);

  // Bras croisé devant le buste : la main ressort vers l'avant, pas à travers la poitrine
  const croise = (sq, c, k) => lisse((0.05 - k.W.clone().addScaledVector(k.doigts, 0.8 * g.main).sub(sq.M).dot(dehors(sq, c))) / 0.08);
  const sortieBras = (sq, c, k) => dehors(sq, c).lerp(sq.nC, croise(sq, c, k)).normalize();

  // Décalage à donner à l'haltère (centre c0, axe ax) pour que ses deux têtes restent hors du corps
  function contourner(sq, c, c0, ax) {
    const vol = volumes(sq, c), pas = new Vector3(), ext = dehors(sq, c);
    for (let n = 0; n < 30; n++) {
      let pire = 0.0005, vers = null;
      for (const s of [-1, 1]) for (const y of [0.078, 0.11, 0.143]) {
        const p = c0.clone().add(pas).addScaledVector(ax, s * y);
        for (const v of vol) {
          const q = profondeur(p, v), e = q.e + 0.062 * Math.sqrt(Math.max(0, 1 - q.n.dot(ax) ** 2)) + g.marge - 0.022;
          if (e > pire) { pire = e; vers = v.jambe ? ext : q.n.multiplyScalar(0.8).add(ext).normalize(); }
        }
      }
      if (!vers) break;
      pas.addScaledVector(vers, pire * 0.7);
    }
    return pas;
  }

  // Main libre près du corps (mains aux hanches, bras croisés…) : elle se pose dessus, paume contre la peau
  function surLeCorps(sq, c, k, part = 1) {
    const vol = volumes(sq, c, false), ext = sortieBras(sq, c, k), W = k.W.clone(), doigts = k.doigts.clone(), W1 = k.W.clone(), doigts1 = k.doigts.clone(), paume1 = k.paume.clone();
    const pts = [[0, 0.03], [0.55, 0.032], [1, 0.024], [1.45, 0.016], [1.85, 0.014]];
    const sortir = (tours) => {
      for (let n = 0; n < tours; n++) {
        const tr = new Vector3(), ro = new Vector3(); let pire = 0;
        for (const [x, garde] of pts) {
          const p = W.clone().addScaledVector(doigts, x * g.main); let e = 0, sortie = null;
          for (const v of vol) { const q = profondeur(p, v); if (q.e + garde > e) { e = q.e + garde; sortie = q.n; } }
          if (!sortie) continue;
          pire = Math.max(pire, e);
          const s = sortie.clone().addScaledVector(ext, 0.35).normalize();
          tr.addScaledVector(s, e * (x ? 0.25 : 0.6)); if (x) ro.addScaledVector(s, (e / (x * g.main)) * 0.25);
        }
        if (pire < 0.001) break;
        W.add(tr); doigts.add(ro).normalize();
      }
    };
    sortir(16);
    // Tout près du corps, la paume se tourne vers lui et s'y pose
    const vers = new Vector3(); let pres = -1;
    for (const v of vol) {
      const q = profondeur(W.clone().addScaledVector(doigts, 0.8 * g.main), v), p = lisse((q.e + 0.12) / 0.07);
      vers.addScaledVector(q.n, -p * p); pres = Math.max(pres, q.e);
    }
    const w = lisse((pres + 0.12) / 0.07);
    if (!w) return;
    vers.normalize();
    W.addScaledVector(vers, Math.max(0, -pres - 0.03) * 0.85 * w);
    sortir(6);
    k.doigts = doigts;
    const but = unitaire(orth(vers, doigts), k.paume), P = unitaire(orth(k.paume, doigts), but), a = Math.acos(borne(P.dot(but), -1, 1));
    const sens = Math.sign(new Vector3().crossVectors(P, but).dot(doigts)) || 1;
    k.paume = P.applyAxisAngle(doigts, a * w * sens);
    k.prise = unitaire(new Vector3().crossVectors(k.paume, k.doigts));
    // Les doigts se ferment jusqu'à toucher la peau, sans y entrer ; s'ils y sont déjà ouverts, la main recule
    const cote = k.prise.clone(), pouce = unitaire(new Vector3().crossVectors(doigts, k.paume)).multiplyScalar(c === "d" ? 1 : -1), e = g.main / 0.09;
    const fond = (f) => {
      let pire = -1, n = null;
      for (const [l, t] of [[-0.044, 0.85], [0, 1], [0.044, 0.85]]) {
        const p = W.clone().addScaledVector(doigts, 1.02 * g.main).addScaledVector(cote, l * e * 0.8); let a = 0;
        for (const [long, pli] of [[0.045, 1.2], [0.028, 1.55], [0.026, 0.95]]) {
          a += pli * f; p.addScaledVector(doigts, t * long * e * Math.cos(a)).addScaledVector(k.paume, t * long * e * Math.sin(a)).addScaledVector(cote, l * 0.1 * e);
          for (const v of vol) { const q = profondeur(p, v); if (q.e > pire) { pire = q.e; n = q.n; } }
        }
      }
      return [pire + g.marge, n];
    };
    // Peau du pouce, relevée sur le maillage : la base, le milieu, puis le bout (que l'on peut relever)
    const auPouce = (lot) => {
      let pire = -1, n = null;
      for (const [x, y, z] of lot) {
        const p = W.clone().addScaledVector(doigts, x).addScaledVector(pouce, y).addScaledVector(k.paume, z);
        for (const v of vol) { const q = profondeur(p, v); if (q.e > pire) { pire = q.e; n = q.n; } }
      }
      return [pire + g.marge - 0.009, n];
    }, fort = Math.min(1, 3 * w), BASE = [[0.008, -0.033, 0.014], [0.008, 0.034, 0.015], [0.01, 0.054, 0.018], [0.004, 0.036, 0.004], [0.035, 0.045, 0.034]], BOUT = [[0.033, 0.08, 0.028], [0.06, 0.075, 0.02]];
    let touche = 0;
    for (let i = 0; i < 8; i++) {
      const [d0, n0] = fond(0), [d1, n1] = auPouce(BASE), [d2, n2] = auPouce(BOUT);
      touche = Math.max(touche, d0);
      if (d0 <= 0.001 && d1 <= 0.001 && d2 <= 0.02) break;
      if (d0 > 0) W.addScaledVector(n0, d0 * fort);
      if (d1 > 0) W.addScaledVector(n1, d1 * fort);
      if (d2 - d1 > 0.02) W.addScaledVector(n2, (d2 - d1 - 0.02) * fort);
    }
    let f = 0.35;
    if (touche > 0) f = 0;
    else if (fond(f)[0] > 0) { let bas = 0; for (let i = 0; i < 9; i++) { const m = (bas + f) / 2; if (fond(m)[0] > 0) f = m; else bas = m; } f = bas; }
    // Le pouce s'ouvre à plat, et se relève s'il touche
    k.leve = borne(auPouce(BOUT)[0] / 0.06, 0, 0.6) * w;
    k.serre = 0.35 + (f - 0.35) * w * part; k.leve *= part; k.pouce = w * part; k.mode = "corps";
    if (part < 1) {
      W.lerpVectors(W1, W.clone(), part);
      k.doigts = unitaire(doigts1.lerp(k.doigts, part), k.doigts); k.paume = unitaire(orth(paume1.lerp(k.paume, part), k.doigts), k.paume);
      k.prise = unitaire(new Vector3().crossVectors(k.paume, k.doigts));
    }
    plierBras(k, W, bras);
  }

  const libre = {};
  function mains(sq) {
    for (const c of ["d", "g"]) {
      const k = sq.cotes[c], m = centreMain(k);
      delete k.mode; delete k.pouce; delete k.leve;
      k.W0 = k.W; k.coude0 = k.coude;
      const t = barreTenue(barres, m), h = halteres.find((x) => x === c || x === "gd");
      if (t) {
        const i = barres.indexOf(t.b);
        k.mode = "barre"; k.serre = 1; k.axe = t.b.axe; k.creux = t.q;
        for (let n = 0; n < 4; n++) {
          const f = k.W.clone().sub(k.coude).normalize(), a = pousse(f), p = autour(t.b.axe, f, extension(a), sens[c + i]);
          k.doigts = p.doigts; k.paume = p.paume; k.appui = a;
          plierBras(k, t.q.clone().addScaledVector(p.doigts, -loge(g, a)).addScaledVector(p.paume, -(RAYON.barre + logeCreux(g, a))), bras);
        }
        k.prise = t.b.axe;
      } else if (h && h !== "gd") {
        // Haltère : la poignée traverse le creux de la main, à l'endroit prévu par la pose
        k.mode = "haltere"; k.serre = 1; k.appui = 0.2;
        k.creux = k.W.clone().addScaledVector(k.doigts, 0.05); k.axe = k.prise;
        const P = (memoire[c] = paume(sq, c, memoire[c]));
        k.paume = P;
        // L’haltère se décale un peu le long de la poignée pour que ses deux têtes dégagent l’index et le petit doigt
        k.milieu = k.creux.clone().addScaledVector(unitaire(new Vector3().crossVectors(k.doigts, P)), c === "d" ? DECALAGE : -DECALAGE);
        const pas = contourner(sq, c, k.milieu, unitaire(k.axe, X));
        k.creux.add(pas); k.milieu.add(pas);
        plierBras(k, k.creux.clone().addScaledVector(k.doigts, -loge(g, k.appui)).addScaledVector(P, -(RAYON.barre + logeCreux(g, k.appui))), bras);
      } else if (h === "gd") { k.mode = "plateau"; k.serre = 0.12; }
      else {
        // Main libre : posée à plat sur le sol ou sur une assise, sinon à demi ouverte, sans que les doigts traversent
        const haut = support(solides, m, -0.02, 0.06), h = k.W.y - haut, plate = g.paume + 0.005;
        const plane = unitaire(orth(k.doigts, Y), orth(sq.n, Y));
        if (h < 0.1) {
          k.mode = "plat"; k.serre = 0; k.doigts = plane; k.prise = unitaire(orth(k.prise, k.doigts), orth(sq.L, k.doigts));
          k.paume = Y.clone().negate(); k.solMain = haut;
          plierBras(k, new Vector3(k.W.x, haut + plate, k.W.z), bras);
        } else if (h < 0.24) {
          // La main approche du sol : elle s'aplatit en descendant, sans à-coup au contact
          const w = 1 - lisse((h - 0.1) / 0.14), P = paume(sq, c, libre[c], true); libre[c] = P.clone();
          k.doigts = unitaire(k.doigts.clone().lerp(plane, w), plane);
          k.paume = unitaire(orth(P.lerp(Y.clone().negate(), w), k.doigts), orth(Y.clone().negate(), k.doigts));
          k.prise = unitaire(new Vector3().crossVectors(k.paume, k.doigts));
          k.serre = 0.35 * (1 - w); k.mode = "approche";
          plierBras(k, new Vector3(k.W.x, haut + plate + (h - plate) * (1 - w), k.W.z), bras);
        } else {
          const bas = -Math.max(0, h - g.paume - 0.01) / 0.2;
          k.serre = 0.35; k.mode = "libre";
          if (k.doigts.y < bas) {
            const plan = unitaire(orth(k.doigts, Y), orth(sq.n, Y));
            k.doigts = plan.multiplyScalar(Math.sqrt(1 - bas * bas)).setY(bas);
            k.prise = unitaire(orth(k.prise, k.doigts), orth(sq.L, k.doigts));
          }
          k.paume = libre[c] = paume(sq, c, libre[c], true);
          surLeCorps(sq, c, k, Math.max(lisse((h - 0.24) / 0.18), croise(sq, c, k)));
        }
      }
      // L'avant-bras et le coude restent posés sur le sol, pas dedans
      if (k.coude.y < g.coude) k.coude = k.coude.clone().setY(g.coude);
    }
    if (halteres.includes("gd")) plateau(sq);
    else if (sq.cotes.g.mode === "plat" && sq.cotes.d.mode === "plat") ecarter(sq);
  }

  // Un seul haltère à deux mains : paumes ouvertes sous le plateau du haut, la poignée passe entre les pouces
  // Deux mains côte à côte : on écarte les poignets pour que les pouces se touchent sans se croiser
  function ecarter(sq, repli = 1) {
    const { g: a, d: b } = sq.cotes, m = a.W.clone().add(b.W).multiplyScalar(0.5);
    for (const [k, s] of [[b, 1], [a, -1]]) {
      const cote = sq.L.clone().multiplyScalar(s), dedans = unitaire(orth(cote.clone().negate(), k.doigts).projectOnPlane(k.paume), cote.clone().negate());
      const bout = k.W.clone().addScaledVector(k.doigts, g.pouce[0]).addScaledVector(dedans, g.pouce[1] * repli), d = 0.007 - bout.sub(m).dot(cote);
      if (d > 0) plierBras(k, k.W.clone().addScaledVector(cote, d), bras);
    }
  }

  function plateau(sq) {
    const { g: a, d: b } = sq.cotes, mil = (x, y) => x.clone().add(y).multiplyScalar(0.5);
    const c = mil(centreMain(a), centreMain(b)), w = unitaire(c.clone().sub(mil(a.coude, b.coude)), Y);
    const cote = unitaire(orth(sq.L, w)), arriere = new Vector3().crossVectors(cote, w);
    for (const [k, s] of [[b, 1], [a, -1]]) {
      k.doigts = arriere.clone().multiplyScalar(0.86).addScaledVector(cote, -0.51 * s).normalize();
      k.paume = w.clone(); k.prise = unitaire(new Vector3().crossVectors(k.doigts, w));
      const creux = c.clone().addScaledVector(cote, 0.076 * s);
      plierBras(k, creux.addScaledVector(k.doigts, -0.62 * g.main).addScaledVector(w, -(g.paume * 0.35 + 0.014)), bras);
    }
    ecarter(sq, 0.96);
    sq.plateau = { c: c.addScaledVector(w, -0.064), axe: w };
  }

  // Barre vue de la tête : avancée x, et place à lui laisser selon la hauteur où elle passe. Le cou suit à moitié la tête
  const passage = (sq, { l, f, r, b }) => {
    const c = sq.E.clone().addScaledVector(sq.uC, NUQUE).addScaledVector(unitaire(sq.uC.clone().add(sq.t), sq.t), COU).addScaledVector(sq.t, l - NUQUE - COU).addScaledVector(sq.nT, f);
    const d = b.a.clone().sub(c); d.addScaledVector(b.axe, -d.dot(b.axe));
    const R = r + RAYON.barre + 0.003, y = Math.abs(d.dot(sq.t)) / R, a = Math.min(1, Math.max(0, (2.2 - y) / 1.2));
    return { x: d.dot(sq.nT), place: R * Math.max(0, 1 - (y / 1.8) ** 2) ** 2, poids: a * a * (3 - 2 * a) };
  };
  const devant = barres.filter((b) => Math.abs(b.axe.z) > 0.7), horsBarre = solides.filter((s) => !devant.some((b) => b.solide === s));
  const coiffe = devant.flatMap((b) => COIFFE[silhouette === "femme" ? "femme" : "homme"].map(([l, f, r]) => {
    const v = { l, f, r, b, cote: 1 };
    v.cote = echantillons.reduce((t, sq) => { const p = passage(sq, v); return t + p.x * p.poids; }, 0) < 0 ? -1 : 1;
    return v;
  }));

  // La tête s'écarte du sol, de l'assise ou de la barre au lieu d'y entrer
  function tete(sq) {
    // Crâne puis visage (nez et menton dépassent vers l'avant)
    for (let n = 0; n < 8; n++) {
      const [l, f, r] = n % 2 ? [0.195, 0.06, 0.1] : [0.245, 0, 0.112];
      const c = sq.E.clone().addScaledVector(sq.t, l).addScaledVector(sq.nT, f), d = new Vector3();
      if (c.y < r) d.y += r - c.y;
      for (const s of horsBarre) { const e = enfoncement(s, c, r); if (e) d.addScaledVector(e.vers, e.prof); }
      if (d.lengthSq() < 1e-6) continue;
      sq.t = c.add(d).addScaledVector(sq.nT, -f).sub(sq.E).normalize(); sq.nT = unitaire(orth(sq.nT, sq.t), sq.nC);
    }
    // Cheveux et barre : la tête s'incline peu à peu, toujours du même côté, pour laisser passer la barre
    for (let n = 0; n < 3; n++) for (const v of coiffe) {
      const p = passage(sq, v), manque = (p.place - v.cote * p.x) * p.poids;
      if (manque > 1e-4) { sq.t = sq.t.clone().addScaledVector(sq.nT, (-v.cote * manque) / (v.l - NUQUE - COU / 2)).normalize(); sq.nT = unitaire(orth(sq.nT, sq.t), sq.nC); }
    }
  }

  function pieds(sq) {
    const cotes = [["d", 1], ["g", -1]], bouge = {};
    const glisser = (c, d) => { const k = sq.cotes[c]; k.O = k.O.clone().add(d); k.A = k.A.clone().add(d); k.talon = k.talon.clone().add(d); bouge[c] = true; };
    for (const [c] of cotes) {
      const k = sq.cotes[c];
      k.sol = support(solides, k.O, 0.03, 0.03);
      if (k.O.y - k.sol > 0.07) k.sol = 0;
      // Avant-pied à la hauteur de sa semelle dès le départ : le reste des corrections est alors régulier
      const manque = k.sol + g.avant[1] + semelle + 0.005 - k.O.y;
      if (manque > 0) glisser(c, new Vector3(0, manque, 0));
    }
    // Pieds proches : ils s'écartent peu à peu sur les côtés, avant de se toucher
    {
      const a = pointsPied(sq.cotes.d, g, semelle, 1), b = pointsPied(sq.cotes.g, g, semelle, -1), v = sq.cotes.d.O.clone().sub(sq.cotes.g.O);
      const long = unitaire(orth(cadrePied(sq.cotes.d, g, semelle).long, sq.L)), v2 = orth(v, sq.L), dl = Math.abs(v2.dot(long)), dv = orth(v2, long).length();
      const pres = lisse((0.44 - dl) / 0.12) * lisse((0.24 - dv) / 0.12);
      const manque = Math.max(...b.map((p) => p.dot(sq.L))) - Math.min(...a.map((p) => p.dot(sq.L))) + 0.004;
      if (pres > 0 && manque > 0) { glisser("d", sq.L.clone().multiplyScalar(0.5 * manque * pres)); glisser("g", sq.L.clone().multiplyScalar(-0.5 * manque * pres)); }
    }
    for (let n = 0; n < 8; n++) {
      let reste = 0;
      const pts = {};
      for (const [c, s] of cotes) {
        const P = (pts[c] = pointsPied(sq.cotes[c], g, semelle, s)), d = new Vector3();
        let bas = 0;
        for (const p of P) bas = Math.min(bas, p.y);
        if (bas < -0.001) d.y = -bas;
        for (const vol of solides) {
          let pire = null;
          // Sur une assise, le pied se pose dessus : on le remonte, jamais par en dessous
          const dessus = vol.appui ? vol.c.y + vol.d[1] : 9, pose = vol.appui && P.reduce((s, p) => s + p.y, 0) / P.length > dessus - 0.03;
          for (const p of P) {
            // Tapis fin : la semelle monte peu à peu en arrivant au bord, sans marche visible
            if (vol.appui && vol.d[1] < 0.02) {
              const bord = Math.max(Math.abs(p.x - vol.c.x) - vol.d[0], Math.abs(p.z - vol.c.z) - vol.d[2], 0), prof = dessus * borne(1 - bord / 0.05, 0, 1) - Math.max(p.y, 0);
              if (prof > 0 && bord < 0.05 && prof > (pire?.prof ?? 0)) pire = { prof, vers: Y };
              continue;
            }
            const e = enfoncement(vol, p); if (!e) continue;
            const q = pose ? { prof: dessus - p.y, vers: Y } : e;
            if (!pire || q.prof > pire.prof) pire = q;
          }
          if (pire && pire.prof > 0.001) d.addScaledVector(pire.vers, pire.prof);
        }
        if (d.lengthSq() > 1e-7) { glisser(c, d); for (const p of P) p.add(d); reste += d.length(); }
      }
      // Pieds joints : chacun s'écarte de la moitié de ce qui se chevauche
      const e = chevauchement(pts.d, pts.g, sq, semelle, g);
      if (e) { glisser("d", e.clone().multiplyScalar(0.5)); glisser("g", e.clone().multiplyScalar(-0.5)); reste += e.length(); }
      // Et ne rentre pas dans l'autre mollet
      for (const [c] of cotes) {
        const o = sq.cotes[c === "d" ? "g" : "d"], tibia = o.K.clone().sub(o.A), l2 = tibia.lengthSq(); let pire = null;
        for (const p of pts[c]) {
          const u = p.clone().sub(o.A).dot(tibia) / l2; if (u < 0 || u > 0.8) continue;
          const v = p.clone().sub(o.A).addScaledVector(tibia, -u), prof = 0.05 + 0.022 * Math.min(1, u * 2.5) - v.length();
          if (prof > 0.001 && (!pire || prof > pire.prof)) pire = { prof, v: v.normalize() };
        }
        if (pire) { glisser(c, pire.v.multiplyScalar(pire.prof)); reste += pire.prof; }
      }
      if (reste < 0.002) break;
    }
    for (const c of Object.keys(bouge)) {
      const k = sq.cotes[c];
      k.K = ik(k.H, k.A, jambe[0], jambe[1], orth(k.K.clone().sub(k.H), unitaire(k.A.clone().sub(k.H)))).milieu;
    }
  }
  return { g, semelle, barres, halteres, solides, placer(sq) { tete(sq); pieds(sq); mains(sq); return sq; } };
}
