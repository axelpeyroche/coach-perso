// Mannequin 3D de démonstration des exercices (séance guidée → « Voir le mouvement »).
// Un corps modelé (corps.js, homme ou femme selon le Profil) prend
// les poses décrites en JSON (voir animations.py) : bassin, épaules, mains, pieds…
// Les coudes et les genoux se placent seuls (cinématique inverse à deux os).
// Repère : mètres, y vers le haut, sol en y = 0 ; debout face à +x, la droite est en +z.
import {
  ACESFilmicToneMapping, BoxGeometry, CanvasTexture, CatmullRomCurve3, ConeGeometry, CircleGeometry, CylinderGeometry, DirectionalLight,
  Group, HemisphereLight, Matrix4, Quaternion, Mesh, MeshBasicMaterial, MeshStandardMaterial, PCFSoftShadowMap, PMREMGenerator, PerspectiveCamera,
  SRGBColorSpace, Scene, SphereGeometry, TubeGeometry, Vector3, WebGLRenderer,
} from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { centreMain, creerContacts, ik, lireDecor, reperesChaise, support } from "./contacts.js";
import { creerCorps, TEINTES } from "./corps.js";

export const TRONC = 0.52, BRAS = 0.3, AVANT_BRAS = 0.27, CUISSE = 0.45, TIBIA = 0.45, EPAULES = 0.212, HANCHES = 0.114;
const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1);
const FOV = 32;
const DEPART = { az: 0.62, el: 0.2 };
// Angles proposés par le bouton « Changer d'angle » : face, profil, autre profil, dessus
export const VUES = { face: [Math.PI / 2, 0.08], profil: [0, 0.12], dos: [-Math.PI / 2 - 0.35, 0.16], dessus: [0.62, 1.35] };
// Raccourcis symétriques : la valeur donnée vaut pour la droite, la gauche est son miroir (z → -z)
const SYM = {
  m: ["mg", "md"], p: ["pg", "pd"], coude: ["coude_g", "coude_d"], genou: ["genou_g", "genou_d"],
  doigts: ["doigts_g", "doigts_d"], prise: ["prise_g", "prise_d"], orteils: ["orteils_g", "orteils_d"],
  paume: ["paume_g", "paume_d"],
};

const v3 = (a) => new Vector3(a[0], a[1], a[2]);
const ease = (x) => (1 - Math.cos(Math.PI * x)) / 2;
// Départ et arrivée plus doux que le cosinus : le geste ne « claque » pas en bout de course
const doux = (x) => x * x * x * (x * (6 * x - 15) + 10);

// Dégradé circulaire (fond de studio, fondu du sol, pastille de trajectoire)
function degrade(arrets, cx = 0.5, cy = 0.5) {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d"), d = g.createRadialGradient(256 * cx, 256 * cy, 0, 256 * cx, 256 * cy, 128);
  arrets.forEach(([p, couleur]) => d.addColorStop(p, couleur));
  g.fillStyle = d;
  g.fillRect(0, 0, 256, 256);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}
// a privé de sa composante selon b (unitaire)
const orth = (a, b) => a.clone().addScaledVector(b, -a.dot(b));
// Premier vecteur non nul, normé
function unitaire(...candidats) {
  for (const c of candidats) if (c && c.lengthSq() > 1e-6) return c.clone().normalize();
  return X.clone();
}
const horizontal = (v) => new Vector3(v.x, 0, v.z);

// Côté du monde (z) où se trouve la droite du corps : -1 sur le dos, tête vers +x
function coteDroit(pose) {
  if (!pose.bassin) return 1;
  const u = unitaire(v3(pose.epaules ?? [0, 1.5, 0]).sub(v3(pose.bassin)), Y);
  const n = unitaire(orth(v3(pose.devant ?? [1, 0, 0]), u), orth(X, u), orth(Z, u));
  return new Vector3().crossVectors(n, u).z < -0.5 ? -1 : 1;
}

// Le raccourci va au membre qui se trouve de ce côté : bras et jambes ne se croisent pas
function deplier(pose, cote = 1) {
  const r = {};
  for (const [k, v] of Object.entries(pose)) if (!SYM[k]) r[k] = v;
  for (const [k, [g, d]] of Object.entries(SYM)) {
    const v = pose[k];
    if (!v) continue;
    if (!(d in r)) r[d] = [v[0], v[1], cote * v[2]];
    if (!(g in r)) r[g] = [v[0], v[1], -cote * v[2]];
  }
  return r;
}

// Passage d'une position à l'autre : les os tournent ensemble, sans bascule. Chaque membre garde un plan de pliage qui suit
// son axe, et la main tourne avec l'avant-bras (ou reste posée quand la pose donne ses doigts aux deux bouts).
const M4 = new Matrix4();
const repere = (a, b) => new Quaternion().setFromRotationMatrix(M4.makeBasis(a, b, new Vector3().crossVectors(a, b)));
function suivre(T, nom, d) {
  const [a, b] = [T.a.axes[nom], T.b.axes[nom]];
  const e0 = a[1].clone().applyQuaternion(new Quaternion().setFromUnitVectors(a[0], d)), e1 = b[1].clone().applyQuaternion(new Quaternion().setFromUnitVectors(b[0], d));
  let angle = Math.atan2(new Vector3().crossVectors(e0, e1).dot(d), e0.dot(e1));
  const ref = (T.refs[nom] ??= angle);
  while (angle - ref > Math.PI) angle -= 2 * Math.PI;
  while (ref - angle > Math.PI) angle += 2 * Math.PI;
  return e0.applyAxisAngle(d, angle * T.k);
}
// Bras levé puis baissé (saut, burpee) : la main fait le tour par l'avant au lieu de passer en ligne droite à travers l'épaule
function viser(T, nom, S, cible, devant) {
  const [a, b] = [T.a.axes[nom][0], T.b.axes[nom][0]], k = T.k;
  if (a.dot(b) > -0.2) return cible;
  const cote = nom.at(-1), long = T.a.cotes[cote].W.distanceTo(T.a.cotes[cote].S) * (1 - k) + T.b.cotes[cote].W.distanceTo(T.b.cotes[cote].S) * k;
  const m = unitaire(a.clone().add(b).multiplyScalar(0.5).addScaledVector(devant, 0.6)), q = (x, y, t) => x.clone().applyQuaternion(new Quaternion().slerp(new Quaternion().setFromUnitVectors(x, y), t));
  return S.clone().addScaledVector(q(q(a, m, k), q(m, b, k), k), long);
}
const tourner = (T, nom, q) => { const r = q.clone().multiply(T.a.relatifs[nom].clone().slerp(T.b.relatifs[nom], T.k)); return [X.clone().applyQuaternion(r), Y.clone().applyQuaternion(r)]; };

function melanger(a, b, k) {
  const r = {};
  for (const cle of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[cle], y = b[cle];
    if (x == null || y == null) r[cle] = x ?? y;
    else if (Array.isArray(x)) r[cle] = x.map((xi, i) => xi + (y[i] - xi) * k);
    else r[cle] = x + (y - x) * k;
  }
  return r;
}

// Poses complètes (les suivantes héritent de la première) et frise des phases
export function preparer(anim) {
  const sources = Object.entries(anim.poses ?? {});
  const tronc = (p) => ({ bassin: p.bassin, epaules: p.epaules, devant: p.devant });
  const base = sources[0]?.[1] ?? {};
  const brutes = sources.map(([nom, p]) => [nom, deplier(p, coteDroit({ ...tronc(base), ...p }))]);
  const premiere = brutes[0]?.[1] ?? {};
  const poses = Object.fromEntries(brutes.map(([nom, p]) => [nom, { ...premiere, ...p }]));
  const phases = (anim.phases ?? []).filter((ph) => poses[ph[0]]).map(([pose, duree, libelle]) => ({ pose, duree: Math.max(0.1, +duree || 1), libelle: libelle ?? "" }));
  if (!phases.length) phases.push({ pose: brutes[0]?.[0], duree: 1, libelle: "" });
  const total = phases.reduce((s, ph) => s + ph.duree, 0);
  // Ce qu'une position ne précise pas prend la valeur qu'elle a vraiment, sinon le corps sauterait au changement de phase
  const cles = new Set(Object.values(poses).flatMap(Object.keys)), bouts = {}, passages = {};
  const { solides } = lireDecor(anim);
  for (const [nom, p] of Object.entries(poses)) {
    // Pied posé sur une caisse ou une assise : à plat dessus, comme au sol
    let sq = squelette(p);
    for (const c of ["d", "g"]) if (!p["orteils_" + c]) {
      const { A, O } = sq.cotes[c], h = support(solides, A, 0.02, 0.05), v = O.clone().sub(A).setY(0);
      if (h > 0.02 && A.y - h < 0.13) p["orteils_" + c] = A.clone().addScaledVector(unitaire(v, horizontal(sq.n), X), 0.13).setY(h + 0.02).toArray();
    }
    sq = bouts[nom] = squelette(p);
    const vraies = { flexion: 0, epaules: sq.E.toArray() };
    for (const c of ["d", "g"]) { const k = sq.cotes[c]; Object.assign(vraies, { ["m" + c]: k.W.toArray(), ["p" + c]: k.A.toArray() }); }
    for (const [c, v] of Object.entries(vraies)) if (cles.has(c) && p[c] == null) p[c] = v;
    for (const c of ["d", "g"]) if (cles.has("orteils_" + c) || !(sq.cotes[c].A.y < 0.15)) p["orteils_" + c] ??= sq.cotes[c].O.toArray();
  }
  // Pied en l'air dans une position : ses orteils sont donnés dans toutes, pour qu'il ne se redresse pas d'un coup
  for (const c of ["d", "g"]) if (Object.values(poses).some((p) => p["orteils_" + c])) for (const [nom, p] of Object.entries(poses)) p["orteils_" + c] ??= bouts[nom].cotes[c].O.toArray();
  phases.forEach((ph, i) => {
    const de = phases[(i - 1 + phases.length) % phases.length].pose;
    const T = { a: bouts[de], b: bouts[ph.pose], refs: {}, k: 0.5 };
    squelette({ ...melanger(poses[de], poses[ph.pose], 0.5), passage: T });
    passages[i] = T;
  });
  return { poses, phases, total, passages };
}

export function poseA(prep, t) {
  const { poses, phases, total, passages } = prep;
  let reste = ((t % total) + total) % total;
  for (let i = 0; i < phases.length; i++) {
    const ph = phases[i];
    if (reste < ph.duree || i === phases.length - 1) {
      const nomAvant = phases[(i - 1 + phases.length) % phases.length].pose;
      const x = Math.min(1, reste / ph.duree);
      // effort : 0 à l'arrêt, 1 au plus fort du déplacement
      return { pose: { ...melanger(poses[nomAvant], poses[ph.pose], doux(x)), passage: { ...passages[i], k: doux(x) } }, libelle: ph.libelle,
               effort: nomAvant === ph.pose ? 0 : Math.sin(Math.PI * x), i, x, reste: ph.duree - reste, arrivee: nomAvant === ph.pose ? null : poses[ph.pose] };
    }
    reste -= ph.duree;
  }
}

// Position de chaque articulation pour une pose
const enjamber = (T, c, cle) => {
  const s = T.marche[c], k = T.k, tot = 1 - (1 - k) ** 3, tard = k ** 3, [ky, kx] = s > 0 ? [tot, tard] : [tard, tot];
  const a = T.a.cotes[c][cle], b = T.b.cotes[c][cle];
  return [a.x + (b.x - a.x) * kx, a.y + (b.y - a.y) * ky + 0.24 * k * (1 - k), a.z + (b.z - a.z) * kx];
};
export function squelette(p) {
  if (p.passage?.marche) { p = { ...p }; for (const c of Object.keys(p.passage.marche)) { p["p" + c] = enjamber(p.passage, c, "A"); p["orteils_" + c] = enjamber(p.passage, c, "O"); } }
  const B = v3(p.bassin);
  const u = unitaire(v3(p.epaules ?? [0, 1.5, 0]).sub(B), Y);
  const E = B.clone().addScaledVector(u, TRONC);
  const T = p.passage, axes = {}, relatifs = {};
  const n = T ? suivre(T, "tronc", u) : unitaire(orth(v3(p.devant ?? [1, 0, 0]), u), orth(X, u), orth(Z, u));
  axes.tronc = [u, n];
  const L = new Vector3().crossVectors(n, u);
  // Flexion : la taille recule, le dos s'arrondit
  const M = B.clone().addScaledVector(u, 0.17).addScaledVector(n, -0.1 * (p.flexion ?? 0));
  const uP = unitaire(M.clone().sub(B)), uC = unitaire(E.clone().sub(M));
  const nP = unitaire(orth(n, uP)), nC = unitaire(orth(n, uC));
  let t = unitaire(p.tete ? v3(p.tete) : null, uC), nT = unitaire(orth(nC, t), orth(n, t));
  const cou = repere(uC, nC);
  if (T) [t, nT] = tourner(T, "tete", cou);
  relatifs.tete = cou.invert().multiply(repere(t, nT));
  const sq = { B, E, M, u, n, L, uP, uC, nP, nC, t, nT, cotes: {}, axes, relatifs };
  for (const s of [1, -1]) {
    const c = s > 0 ? "d" : "g";
    const S = E.clone().addScaledVector(L, EPAULES * s);
    const cibleM = T ? viser(T, "bras" + c, S, v3(p["m" + c] ?? [0, 0, 0]), n) : p["m" + c] ? v3(p["m" + c]) : S.clone().addScaledVector(u, -0.55);
    const poleC = p["coude_" + c] ? v3(p["coude_" + c]) : n.clone().multiplyScalar(-0.6).addScaledVector(uC, -0.5).addScaledVector(L, 0.75 * s);
    const vers = (a, b) => unitaire(b.clone().sub(a), Y.clone().negate());
    const plier = (nom, a, cible, pole) => { const d = vers(a, cible), e = T ? suivre(T, nom, d) : unitaire(orth(pole, d), orth(Y, d), orth(X, d)); axes[nom] = [d, e]; return e; };
    const eB = plier("bras" + c, S, cibleM, poleC);
    const bras = ik(S, cibleM, BRAS, AVANT_BRAS, eB);
    const W = bras.fin, fB = vers(bras.milieu, W);
    let doigts = unitaire(p["doigts_" + c] ? v3(p["doigts_" + c]) : null, fB);
    let prise = unitaire(orth(p["prise_" + c] ? v3(p["prise_" + c]) : n, doigts), orth(uC, doigts), orth(L, doigts));
    const pose = !!p["doigts_" + c], avant = repere(fB, new Vector3().crossVectors(axes["bras" + c][0], eB));
    if (T) [doigts, prise] = T.a.fixes[c] && T.b.fixes[c] ? tourner(T, "monde" + c, new Quaternion()) : tourner(T, "main" + c, avant);
    (sq.fixes ??= {})[c] = pose;
    relatifs["monde" + c] = repere(doigts, prise);
    relatifs["main" + c] = avant.invert().multiply(relatifs["monde" + c]);
    const H = B.clone().addScaledVector(L, HANCHES * s);
    const cibleP = p["p" + c] ? v3(p["p" + c]) : H.clone().addScaledVector(u, -0.88);
    // Sans consigne, le genou plie vers l'avant du corps, un peu vers le haut : sur le dos, bassin levé,
    // l'avant du corps est presque dans l'axe de la jambe et le genou basculait d'un côté à l'autre
    const jambe = ik(H, cibleP, CUISSE, TIBIA, plier("jambe" + c, H, cibleP, p["genou_" + c] ? v3(p["genou_" + c]) : n.clone().addScaledVector(Y, 0.5)));
    const A = jambe.fin, K = jambe.milieu;
    const k = unitaire(K.clone().sub(A));
    let O;
    if (p["orteils_" + c]) O = v3(p["orteils_" + c]);
    else {
      // Pied à plat s'il touche le sol, sinon détendu dans le prolongement
      // Buste couché ou penché, genou plié : le pied suit le tibia (pointe à l'opposé de la hanche), pas le buste,
      // sinon il se retournait vers la tête quand le bassin se lève
      const plie = orth(K.clone().sub(H), unitaire(A.clone().sub(H)));
      const selonTibia = u.y < 0.5 && plie.length() > 0.05 ? horizontal(unitaire(orth(plie, k))) : null;
      const h = unitaire(selonTibia && selonTibia.length() > 0.3 ? selonTibia : null,
        horizontal(n).length() > 0.3 ? horizontal(n) : null, horizontal(K.clone().sub(H)), X);
      // En l'air : le pied pend devant le tibia, pointe un peu baissée, jamais replié contre la jambe
      const devantTibia = unitaire(orth(unitaire(orth(K.clone().sub(H), unitaire(A.clone().sub(H))), n), k), orth(h, k));
      O = A.y < 0.15 ? new Vector3(A.x + h.x * 0.14, 0.02, A.z + h.z * 0.14)
        : A.clone().add(unitaire(devantTibia.multiplyScalar(0.9).addScaledVector(k, -0.42)).multiplyScalar(0.15));
    }
    O.y = Math.max(O.y, 0.015);
    const f = unitaire(O.clone().sub(A), X);
    const w = unitaire(orth(k, f), orth(Y, f));
    const talon = A.clone().addScaledVector(f, -0.033).addScaledVector(w, -0.063);
    sq.cotes[c] = { S, coude: bras.milieu, W, doigts, prise, H, K, A, O, talon, paume: p["paume_" + c] ? v3(p["paume_" + c]) : null };
  }
  return sq;
}

// Squelettes d'une animation, mains et pieds réglés sur le matériel
export function creerPlacement(anim, prep, options = {}) {
  const N = 24;
  // Pied qui monte sur une caisse ou en descend : il s'élève d'abord, puis avance, sans couper le coin
  const { solides } = lireDecor(anim);
  for (const T of Object.values(prep.passages)) for (const c of ["d", "g"]) {
    const a = T.a.cotes[c].O, b = T.b.cotes[c].O, plan = Math.hypot(a.x - b.x, a.z - b.z);
    if (plan > 0.05 && Math.abs(a.y - b.y) > 0.02 && Math.max(support(solides, a, 0.03, 0.03), support(solides, b, 0.03, 0.03)) > 0.05) (T.marche ??= {})[c] = b.y > a.y ? 1 : -1;
  }
  const essais = Array.from({ length: N }, (_, i) => squelette(poseA(prep, (i / N) * prep.total).pose));
  const contacts = creerContacts(anim, essais, { ...options, longueurs: { bras: [BRAS, AVANT_BRAS], jambe: [CUISSE, TIBIA] } });
  return { contacts, placer: (pose) => contacts.placer(squelette(pose)) };
}

// --- Géométrie : chaque pièce est placée par sa matrice ---
function placerSeg(m, a, b) {
  const d = b.clone().sub(a), l = d.length();
  d.normalize();
  const p = new Vector3().crossVectors(d, Math.abs(d.y) < 0.9 ? Y : X).normalize();
  const q = new Vector3().crossVectors(p, d);
  m.matrix.makeBasis(p, d.clone().multiplyScalar(l), q);
  m.matrix.setPosition(a.clone().add(b).multiplyScalar(0.5));
}
// Objet orienté selon un axe (son y local)
function placerAxe(m, c, axe) {
  const d = unitaire(axe, Y);
  const p = new Vector3().crossVectors(d, Math.abs(d.y) < 0.9 ? Y : X).normalize();
  m.matrix.makeBasis(p, d, new Vector3().crossVectors(p, d));
  m.matrix.setPosition(c);
}

export function creerScene(conteneur, anim, { surPhase, surManip, surProgres, surErreur, silhouette, piedsNus, marge = 0.64 } = {}) {
  const jetables = [];
  const garder = (x) => (jetables.push(x), x);
  const rendu = new WebGLRenderer({ antialias: true });
  let nettete = Math.min(window.devicePixelRatio || 1, 2);
  rendu.setPixelRatio(nettete);
  rendu.toneMapping = ACESFilmicToneMapping;
  rendu.shadowMap.enabled = true;
  rendu.shadowMap.type = PCFSoftShadowMap;
  Object.assign(rendu.domElement.style, { display: "block", width: "100%", height: "100%", touchAction: "none", cursor: "grab" });
  conteneur.appendChild(rendu.domElement);
  const toile = rendu.domElement;

  const sc = new Scene();
  // Studio : fond en halo, sol qui se fond dans le noir, lumière principale + contre-jour violet
  sc.background = garder(degrade([[0, "#4a4458"], [0.45, "#272430"], [1, "#0f0e13"]], 0.5, 0.42));
  const cam = new PerspectiveCamera(FOV, 1, 0.05, 30);
  const pm = new PMREMGenerator(rendu), piece0 = new RoomEnvironment();
  sc.environment = garder(pm.fromScene(piece0, 0.04)).texture;
  sc.environmentIntensity = 0.38;
  pm.dispose(); piece0.dispose?.();
  rendu.toneMappingExposure = 1.05;
  sc.add(new HemisphereLight(0xffffff, 0x3a3145, 0.55));
  const soleil = new DirectionalLight(0xfff0e0, 3.1);
  soleil.castShadow = true;
  soleil.shadow.mapSize.set(2048, 2048);
  Object.assign(soleil.shadow.camera, { left: -2, right: 2, top: 2, bottom: -2, near: 0.5, far: 12 });
  sc.add(soleil, soleil.target);
  soleil.shadow.radius = 5;
  soleil.shadow.bias = -0.0004;
  soleil.shadow.normalBias = 0.012; // sans lui, la lumière rasante strie le front et les joues
  const appoint = new DirectionalLight(0xfff1e4, 0.6);
  const contre = new DirectionalLight(0xd3c0ff, 2.4);
  sc.add(appoint, appoint.target, contre, contre.target);
  const sol = new Mesh(garder(new CircleGeometry(3.6, 72)), garder(new MeshStandardMaterial({
    color: 0x3f3d49, roughness: 0.9, transparent: true, depthWrite: false,
    alphaMap: garder(degrade([[0, "#ffffff"], [0.35, "#bbbbbb"], [0.7, "#000000"]])),
  })));
  sol.rotation.x = -Math.PI / 2;
  sol.receiveShadow = true;
  sc.add(sol);

  const metal = garder(new MeshStandardMaterial({ color: 0x9a9aa2, metalness: 0.8, roughness: 0.35 }));
  const fonte = garder(new MeshStandardMaterial({ color: 0x4b4b56, metalness: 0.25, roughness: 0.6 }));
  const chrome = garder(new MeshStandardMaterial({ color: 0xd8d8e0, metalness: 1, roughness: 0.22 }));
  const violet = garder(new MeshStandardMaterial({ color: TEINTES.accent, roughness: 0.5 }));
  const hexa = garder(new CylinderGeometry(1, 1, 1, 6)), biseau = garder(new CylinderGeometry(0.8, 1, 1, 6));
  const cyl = garder(new CylinderGeometry(1, 1, 1, 20));
  const cube = garder(new BoxGeometry(1, 1, 1));
  function piece(geo, mat, parent = sc) {
    const m = new Mesh(geo, mat);
    m.castShadow = true;
    m.receiveShadow = true;
    m.matrixAutoUpdate = false;
    parent.add(m);
    return m;
  }
  // --- Décor ---
  const halteres = [];
  function haltere() {
    const g = new Group();
    g.matrixAutoUpdate = false;
    // Haltère hexagonal : poignée chromée, têtes biseautées, anneau de couleur
    piece(cyl, chrome, g).matrix.makeScale(0.016, 0.16, 0.016);
    for (const s of [-1, 1]) {
      const pose = (geo, mat, r, h, y, sens = 1) => { const m = piece(geo, mat, g); m.matrix.makeScale(r, h * sens, r * sens); m.matrix.setPosition(0, s * y, 0); };
      pose(biseau, fonte, 0.062, 0.012, 0.077, -s); pose(hexa, fonte, 0.062, 0.05, 0.108); pose(biseau, fonte, 0.062, 0.012, 0.139, s);
      pose(cyl, violet, 0.036, 0.003, 0.146);
    }
    sc.add(g);
    return g;
  }
  function boite(c, t, mat) {
    const m = piece(cube, mat);
    m.matrix.makeScale(t[0], t[1], t[2]);
    m.matrix.setPosition(c[0], c[1], c[2]);
    return m;
  }
  function barre(a, b, r, mat) {
    const m = piece(cyl, mat);
    const A = v3(a), Bv = v3(b);
    placerSeg(m, A, Bv);
    m.matrix.multiply(new Matrix4().makeScale(r, 1, r));
    return m;
  }
  const bois = garder(new MeshStandardMaterial({ color: 0xa57c55, roughness: 0.65 }));
  const caisse = garder(new MeshStandardMaterial({ color: 0x6a6675, roughness: 0.8 }));
  const mousse = garder(new MeshStandardMaterial({ color: 0x55446b, roughness: 0.95 }));
  const acier = garder(new MeshStandardMaterial({ color: 0x5d5a69, metalness: 0.4, roughness: 0.5 }));
  const pointsDecor = [], obstacles = [], dossiers = [];
  for (const d of anim.decor ?? []) {
    if (d.type === "barre" && d.a && d.b) {
      barre(d.a, d.b, 0.016, metal);
      if (d.poteaux !== false) for (const e of [d.a, d.b]) {
        barre([e[0], 0, e[2]], [e[0], e[1] + 0.02, e[2]], 0.024, acier);
        obstacles.push([[e[0], e[2]], 0.075]);
        const pied = piece(cyl, acier); pied.matrix.makeScale(0.075, 0.018, 0.075); pied.matrix.setPosition(e[0], 0.009, e[2]);
      }
      pointsDecor.push(v3(d.a), v3(d.b));
    } else if ((d.type === "boite" || d.type === "tapis") && d.c && d.t) {
      boite(d.c, d.t, d.type === "tapis" ? mousse : caisse);
      if (d.type === "boite") for (const a of [-1, 1]) for (const b of [-1, 1]) {
        obstacles.push([[d.c[0] + a * d.t[0] / 2, d.c[2] + b * d.t[2] / 2], 0.01]);
        pointsDecor.push(new Vector3(d.c[0] + a * d.t[0] / 2, d.c[1] + d.t[1] / 2, d.c[2] + b * d.t[2] / 2));
      }
    } else if (d.type === "chaise" && d.c) {
      const [x, , z] = d.c;
      const { dos, cote } = reperesChaise(d);
      // Le dossier devient translucide quand il passe entre la caméra et le corps
      const boisDos = garder(bois.clone());
      boisDos.transparent = true;
      dossiers.push({ mat: boisDos, c: new Vector3(x, 0.7, z).addScaledVector(dos, 0.19) });
      boite([x, 0.43, z], [0.42, 0.04, 0.42], bois);
      for (const a of [-1, 1]) for (const b of [-1, 1]) {
        const pied = dos.clone().multiplyScalar(0.18 * a).addScaledVector(cote, 0.18 * b);
        obstacles.push([[x + pied.x, z + pied.z], 0.03]);
        pointsDecor.push(new Vector3(x + pied.x, a > 0 ? 0.88 : 0.45, z + pied.z));
        barre([x + pied.x, 0, z + pied.z], [x + pied.x, 0.41, z + pied.z], 0.015, bois);
      }
      // Dossier : deux montants et une planche
      for (const b of [-1, 1]) {
        const m = dos.clone().multiplyScalar(0.19).addScaledVector(cote, 0.18 * b);
        barre([x + m.x, 0.45, z + m.z], [x + m.x, 0.88, z + m.z], 0.014, boisDos);
      }
      const planche = piece(cube, boisDos);
      planche.matrix.makeBasis(cote.clone().multiplyScalar(0.4), Y.clone().multiplyScalar(0.16), dos.clone().multiplyScalar(0.025));
      planche.matrix.setPosition(x + dos.x * 0.19, 0.78, z + dos.z * 0.19);
    } else if (d.type === "haltere") {
      const g = haltere();
      if (d.main) halteres.push({ g, main: d.main });
      else if (d.c) placerAxe(g, v3(d.c), v3(d.axe ?? [0, 0, 1]));
    }
  }

  // --- Mannequin : une peau continue (corps.js) qui suit le squelette ---
  const corps = garder({ ...creerCorps(anim.muscles ?? [], silhouette, { piedsNus, surErreur }) });
  corps.dispose = corps.detruire;
  sc.add(corps.mesh);
  // Fantôme : la position d'arrivée de la phase en cours
  const fantome = garder({ ...creerCorps([], silhouette, { fantome: true, piedsNus }) });
  fantome.dispose = fantome.detruire;
  sc.add(fantome.mesh);
  const prep = preparer(anim);
  const { placer } = creerPlacement(anim, prep, { silhouette, piedsNus });

  function poser(sq, cible = null) {
    (cible ?? corps).poser(sq, { d: sq.cotes.d.serre, g: sq.cotes.g.serre });
    if (cible) return;
    for (const h of halteres) {
      if (h.main === "gd") placerAxe(h.g, sq.plateau.c, sq.plateau.axe);
      else { const k = sq.cotes[h.main]; placerAxe(h.g, k.milieu, k.axe); }
    }
  }

  // --- Cadrage : tout le mouvement tient à l'écran ---
  const points = [...pointsDecor];
  // Angle de départ : celui de l'exercice, sinon de trois quarts, côté dos quand c'est lui qui travaille
  const debout = placer(poseA(prep, 0).pose);
  const deDos = anim.muscles?.[0] === "dos" && debout.E.y > debout.B.y + 0.1;
  const camAnim = { ...(deDos ? { az: -0.8, el: 0.3 } : DEPART), ...anim.camera };
  for (const pose of Object.values(prep.poses)) {
    const sq = placer(pose);
    points.push(sq.B, sq.E, sq.E.clone().addScaledVector(sq.t, 0.39));
    for (const k of Object.values(sq.cotes)) points.push(k.coude, centreMain(k), k.K, k.O, k.talon);
  }
  const mini = points.reduce((a, p) => a.min(p), points[0].clone());
  const maxi = points.reduce((a, p) => a.max(p), points[0].clone());
  const centre = mini.clone().add(maxi).multiplyScalar(0.5);
  soleil.position.copy(centre).add(new Vector3(1.8, 4, 2.6));
  soleil.target.position.copy(centre);
  appoint.target.position.copy(centre);
  contre.target.position.copy(centre);
  sol.position.set(centre.x, 0, centre.z);

  // Course du mouvement : une flèche à côté du corps, du départ à l'arrivée de la phase, avec un curseur qui avance
  const repere = new Group();
  sc.add(repere);
  const matRail = garder(new MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.4, depthWrite: false, depthTest: false }));
  const matFleche = garder(new MeshBasicMaterial({ color: TEINTES.bord, transparent: true, opacity: 0.95, depthTest: false }));
  let suivi = null, ecartRepere = null, bord = null, place = null, ecartVu = null;
  const lire = (sq) => ({ E: sq.E, B: sq.B, main: centreMain(sq.cotes.d), mainG: centreMain(sq.cotes.g), pied: sq.cotes.d.A, genou: sq.cotes.d.K });
  const fleches = [];
  {
    const N = 40, listes = {};
    for (let i = 0; i < N; i++) for (const [k, q] of Object.entries(lire(placer(poseA(prep, (i / N) * prep.total).pose)))) (listes[k] ??= []).push(q.clone());
    const etendue = (pts) => pts.reduce((a, q) => a.max(q), pts[0].clone()).sub(pts.reduce((a, q) => a.min(q), pts[0].clone())).length();
    suivi = Object.keys(listes).sort((a, b) => etendue(listes[b]) - etendue(listes[a]))[0];
    if (etendue(listes[suivi]) > 0.1) {
      // Toujours à droite de l'image et hors du corps, quel que soit l'angle
      // et à l'écart du matériel : la première place libre entre le corps et les montants, sinon au-delà
      const corpsPts = points.slice(pointsDecor.length).map((q) => q.clone().sub(centre));
      const trace = listes[suivi].map((q) => q.clone().sub(centre)), sur = (q, a) => q.x * Math.cos(a) - q.z * Math.sin(a);
      place = (a) => {
        const xs = trace.map((q) => sur(q, a)), bas = Math.min(...xs), haut = Math.max(...xs), large = haut - bas + 0.05;
        let x = Math.max(...corpsPts.map((q) => sur(q, a))) + 0.1;
        const gene = obstacles.map(([[ox, oz], r]) => { const o = sur({ x: ox - centre.x, z: oz - centre.z }, a); return [o - r - 0.05, o + r + 0.05]; }).sort((p, q) => p[0] - q[0]);
        for (const [de, vers] of gene) if (x < vers && x + large > de) x = vers;
        return { ecart: x + 0.025 - bas, bord: x + large };
      };
      bord = (a) => place(a).bord;
      ecartRepere = (a) => place(a).ecart;
      prep.phases.forEach((ph, i) => {
        const g = new Group(), avant = prep.phases.slice(0, i).reduce((x, q) => x + q.duree, 0), pts = [];
        for (let j = 0; j <= 16; j++) pts.push(lire(placer(poseA(prep, avant + ph.duree * Math.min(0.9999, j / 16)).pose))[suivi].clone());
        const l = pts[0].distanceTo(pts[16]);
        if (l > 0.06) {
          g.add(new Mesh(garder(new TubeGeometry(new CatmullRomCurve3(pts.filter((q, j) => !j || q.distanceTo(pts[j - 1]) > 0.002)), 40, 0.0055, 10)), matRail));
          const cone = new Mesh(garder(new ConeGeometry(0.024, 0.055, 20)), matFleche);
          cone.position.copy(pts[16]);
          cone.quaternion.setFromUnitVectors(Y, unitaire(pts[16].clone().sub(pts[12])));
          g.add(cone);
        }
        g.visible = false;
        repere.add(g);
        fleches.push(g);
      });
    }
  }
  const curseur = new Mesh(garder(new SphereGeometry(0.02, 24, 16)), matFleche);
  repere.add(curseur);
  const depart = { az: camAnim.az, el: camAnim.el, c: camAnim.cible ? v3(camAnim.cible) : centre };

  function distancePour(az, el, c) {
    // Distance imposée (gros plan) : réglée pour un écran large, on recule sur un téléphone tenu debout
    if (camAnim.R && az === depart.az && el === depart.el) return camAnim.R * Math.max(1, 0.8 / cam.aspect);
    const versCam = new Vector3(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az));
    const droite = unitaire(new Vector3().crossVectors(Y, versCam), X), haut = new Vector3().crossVectors(versCam, droite);
    const tv = Math.tan((FOV / 2) * Math.PI / 180), th = tv * cam.aspect;
    let R = 0.9;
    if (bord) R = (bord(az) + 0.05) / (th * 0.97);
    for (const p of points) {
      const d = p.clone().sub(c);
      const z = d.dot(versCam);
      // Marges : titre en haut, consignes et boutons en bas
      R = Math.max(R, z + (Math.abs(d.dot(droite)) + 0.09) / (th * 0.97), z + Math.abs(d.dot(haut)) / (tv * marge));
    }
    return Math.min(11, R * 1.02);
  }

  const cible = depart.c.clone();
  let az = depart.az, el = depart.el, R = 2.75, transition = null, touche = false;
  // Le contre-jour reste derrière le corps et l'appoint du côté de la caméra, quel que soit l'angle :
  // vu de dos, la lumière violette éclairait la peau de face et la rosissait
  function eclairer() {
    const vx = Math.sin(az), vz = Math.cos(az), dos = Math.max(0, -(vx * 0.57 + vz * 0.82));
    contre.position.set(centre.x - 2.6 * vx - 1.6 * vz, centre.y + 2.2, centre.z - 2.6 * vz + 1.6 * vx);
    appoint.position.set(centre.x + 2.6 * vx - 1.8 * vz, centre.y + 1.8, centre.z + 2.6 * vz + 1.8 * vx);
    appoint.intensity = 0.6 + 1.5 * dos;
  }
  function voiler(sq, dt) {
    for (const d of dossiers) {
      const v = d.c.clone().sub(sq.B.clone().lerp(sq.E, 0.5)), avant = v.x * Math.sin(az) + v.z * Math.cos(az), lat = v.x * Math.cos(az) - v.z * Math.sin(az);
      const but = avant > 0.12 && Math.abs(lat) < 0.6 ? 0.16 : 1;
      d.mat.opacity += (but - d.mat.opacity) * Math.min(1, dt * 8);
      d.mat.depthWrite = d.mat.opacity > 0.9;
    }
  }
  function placerCam() {
    eclairer();
    cam.position.set(cible.x + R * Math.cos(el) * Math.sin(az), cible.y + R * Math.sin(el), cible.z + R * Math.cos(el) * Math.cos(az));
    cam.lookAt(cible);
  }
  function borner() {
    el = Math.min(1.5, Math.max(0.02, el));
    R = Math.min(11, Math.max(0.9, R));
    cible.clamp(mini.clone().subScalar(1).setY(0.05), maxi.clone().addScalar(1));
  }
  function aller(a, e, c) {
    while (az - a > Math.PI) a += 2 * Math.PI;
    while (a - az > Math.PI) a -= 2 * Math.PI;
    transition = { t: 0, de: [az, el, R, cible.clone()], a: [a, e, distancePour(a, e, c), c.clone()] };
  }
  const recentrer = () => aller(depart.az, depart.el, depart.c);
  const vue = (nom) => (VUES[nom] ? aller(VUES[nom][0], VUES[nom][1], depart.c) : recentrer());

  // Taille de la toile ; le centre de l'image remonte un peu au-dessus des consignes
  function dimensionner() {
    const l = conteneur.clientWidth || 1, h = conteneur.clientHeight || 1;
    rendu.setSize(l, h, false);
    cam.aspect = l / h;
    cam.setViewOffset(l, h, 0, h * 0.065, l, h);
    cam.updateProjectionMatrix();
    if (!touche) R = distancePour(az, el, cible);
  }
  const obs = new ResizeObserver(dimensionner);
  obs.observe(conteneur);
  dimensionner();

  // --- Gestes : 1 doigt / clic tourne, pincer / molette zoome, 2 doigts / clic droit déplace ---
  function manip() {
    touche = true;
    surManip?.();
  }
  function deplacer(dx, dy) {
    const k = R * 0.0016;
    const dr = X.clone().applyQuaternion(cam.quaternion), du = Y.clone().applyQuaternion(cam.quaternion);
    cible.addScaledVector(dr, -dx * k).addScaledVector(du, dy * k);
  }
  const doigts = new Map();
  let mode = null, prec = null, dernierTap = 0;
  function etat() {
    const v = [...doigts.values()];
    if (v.length === 1) return { x: v[0].x, y: v[0].y };
    const [a, b] = v;
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
  }
  const ecoute = (type, f, opt) => {
    toile.addEventListener(type, f, opt);
    jetables.push({ dispose: () => toile.removeEventListener(type, f, opt) });
  };
  ecoute("contextmenu", (e) => e.preventDefault());
  ecoute("pointerdown", (e) => {
    toile.setPointerCapture?.(e.pointerId);
    doigts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    transition = null;
    if (doigts.size === 1) {
      mode = e.button === 2 || e.shiftKey ? "pan" : "tour";
      if (e.pointerType === "touch") {
        const now = performance.now();
        if (now - dernierTap < 300) recentrer();
        dernierTap = now;
      }
    } else mode = "deux";
    prec = etat();
    toile.style.cursor = "grabbing";
    manip();
  });
  ecoute("pointermove", (e) => {
    const d = doigts.get(e.pointerId);
    if (!d) return;
    d.x = e.clientX;
    d.y = e.clientY;
    const s = etat(), dx = s.x - prec.x, dy = s.y - prec.y;
    if (mode === "tour") { az -= dx * 0.011; el += dy * 0.007; }
    else if (mode === "pan") deplacer(dx, dy);
    else if (mode === "deux" && s.d && prec.d) { R *= prec.d / s.d; deplacer(dx, dy); }
    prec = s;
    borner();
    manip();
  });
  const fin = (e) => {
    doigts.delete(e.pointerId);
    if (doigts.size === 1) { mode = "tour"; prec = etat(); }
    else if (!doigts.size) { mode = null; toile.style.cursor = "grab"; }
  };
  ecoute("pointerup", fin);
  ecoute("pointercancel", fin);
  ecoute("wheel", (e) => {
    e.preventDefault();
    transition = null;
    R *= Math.exp(e.deltaY * 0.0012);
    borner();
    manip();
  }, { passive: false });
  ecoute("dblclick", recentrer);

  // --- Boucle ---
  let dernierSq = null, reperes = true, arriveeVue = null, enPause = false, vitesse = 1, t = 0, dernier = performance.now(), libelle = null, raf = 0, lueur = 0;
  // Téléphone trop lent (moins de 22 images par seconde) : image un peu moins fine, mouvement fluide
  let lentes = 0;
  function menager(ecart) {
    lentes = ecart > 0.045 ? lentes + 1 : Math.max(0, lentes - 2);
    if (lentes < 45 || nettete <= 1) return;
    lentes = 0;
    nettete = Math.max(1, nettete - 0.5);
    rendu.setPixelRatio(nettete);
  }
  function image(now) {
    const ecart = Math.min(0.3, (now - dernier) / 1000), dt = Math.min(0.05, ecart);
    dernier = now;
    menager(ecart);
    if (!enPause) t += dt * vitesse;
    if (transition) {
      transition.t = Math.min(1, transition.t + ecart / 0.6);
      const k = ease(transition.t), [a0, e0, r0, c0] = transition.de, [a1, e1, r1, c1] = transition.a;
      az = a0 + (a1 - a0) * k;
      el = e0 + (e1 - e0) * k;
      R = r0 + (r1 - r0) * k;
      cible.copy(c0).lerp(c1, k);
      if (transition.t >= 1) transition = null;
    }
    const { pose, libelle: l, effort, i, x, reste, arrivee } = poseA(prep, t);
    if (l !== libelle) { libelle = l; surPhase?.(l, i); }
    surProgres?.(i, x, reste);
    // Le fantôme montre où finit la phase, puis s'efface quand le corps le rejoint
    if (arrivee && arrivee !== arriveeVue) { arriveeVue = arrivee; poser(placer(arrivee), fantome); }
    fantome.opacite(reperes && arrivee ? 0.85 * Math.min(1, x * 8) * Math.max(0, 1 - x * x * 1.15) : 0);
    fleches.forEach((g, j) => { g.visible = j === i; });
    curseur.visible = fleches[i]?.children.length > 0;   // pas de point isolé pendant les temps de tenue
    // Les muscles sollicités brillent davantage pendant l'effort
    lueur += (effort - lueur) * Math.min(1, dt * 7);
    corps.lueur(0.12 + 0.5 * lueur);
    corps.vivre(ecart);
    const sq = (dernierSq = placer(pose));
    poser(sq);
    voiler(sq, ecart);
    if (fleches.length) {
      curseur.position.copy(lire(sq)[suivi]);
      repere.position.set(Math.cos(az), 0, -Math.sin(az)).multiplyScalar(ecartVu = ecartVu == null || !dt ? ecartRepere(az) : ecartVu + (ecartRepere(az) - ecartVu) * Math.min(1, dt * 9));
    }
    placerCam();
    rendu.render(sc, cam);
    raf = requestAnimationFrame(image);
  }
  raf = requestAnimationFrame(image);

  return {
    pause: (b) => { enPause = b ?? !enPause; return enPause; },
    vitesse: (v) => { vitesse = v; },
    vue,
    recentrer,
    reperes: (b) => { reperes = b; repere.visible = b; },
    phases: prep.phases,
    toile, instant: () => t,
    // Tests : fige le mouvement à l'instant t (secondes)
    allerA: (x) => { t = x; enPause = true; },
    cadrer: (a, e, r, c) => { [az, el, R] = [a, e, r]; cible.copy(c); touche = true; transition = null; },
    etat: () => dernierSq,
    paupieres: corps.paupieres,
    duree: prep.total,
    detruire: () => {
      cancelAnimationFrame(raf);
      obs.disconnect();
      for (const x of jetables) x.dispose();
      rendu.dispose();
      rendu.forceContextLoss();
      toile.remove();
    },
  };
}
