// Corps du mannequin 3D : un vrai modèle d'homme musclé (Quaternius, « Universal Base Characters », CC0),
// converti une fois en fichiers compacts (public/modeles) : maillage + attaches aux os, relief sculpté, carte des muscles.
// La peau suit le squelette de mannequin.js ; les muscles sollicités par l'exercice se colorent.
import {
  AdditiveBlending, Bone, BufferAttribute, BufferGeometry, Color, DataTexture, DoubleSide, Float32BufferAttribute, Group, LinearFilter, LinearMipmapLinearFilter, Matrix4,
  MeshStandardMaterial, Quaternion, RGFormat, ShaderMaterial, Skeleton, SkinnedMesh, Texture, Vector2, Vector3,
} from "three";
import { cadrePied, CHAUSSURE, paume, SEMELLE, tourChaussure } from "./contacts.js";
import { PRISES } from "./prises3d.js";
import { CHEVEUX, creerCoiffe, creerRegard, GLSL_REFLET, glslTete } from "./tete.js";

// Debout, bras écartés du corps, jambes légèrement ouvertes
export const REPOS = {
  bassin: [0, 0.95, 0], epaules: [0, 1.5, 0], devant: [1, 0, 0],
  md: [0, 0.97, 0.4], mg: [0, 0.97, -0.4], coude_d: [-1, 0, 0], coude_g: [-1, 0, 0],
  pd: [0, 0.07, 0.16], pg: [0, 0.07, -0.16],
};
export const ZONES = ["pectoraux", "dos", "epaules", "biceps", "triceps", "avant-bras", "abdos", "fessiers", "quadriceps", "ischios", "mollets"];

const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1);
const borne = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const orth = (a, b) => a.clone().addScaledVector(b, -a.dot(b));
function unit(...c) {
  for (const v of c) if (v.lengthSq() > 1e-8) return v.clone().normalize();
  return X.clone();
}
// Orientation d'un repère : y le long de l'os, x du côté `versX`
function orient(versX, y) {
  const yy = unit(y), x = unit(orth(versX, yy), orth(X, yy), orth(Z, yy));
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, yy, new Vector3().crossVectors(x, yy)));
}
// Étirement d'un facteur s le long de l'axe a
function etire(a, s) {
  const k = s - 1;
  return new Matrix4().set(1 + k * a.x * a.x, k * a.x * a.y, k * a.x * a.z, 0, k * a.y * a.x, 1 + k * a.y * a.y, k * a.y * a.z, 0,
    k * a.z * a.x, k * a.z * a.y, 1 + k * a.z * a.z, 0, 0, 0, 0, 1);
}
// Déplacement d'un os : rotation q (et étirement le long de `axe`), le point de repos pr arrive en pt
function delta(q, pr, pt, axe, s = 1) {
  const m = new Matrix4().makeRotationFromQuaternion(q);
  if (axe && s !== 1) m.multiply(etire(axe, s));
  const o = pr.clone().applyMatrix4(m);
  return m.setPosition(pt.x - o.x, pt.y - o.y, pt.z - o.z);
}
const pivot = (p, axe, angle) => delta(new Quaternion().setFromAxisAngle(axe, angle), p, p);
const balance = (de, vers) => new Quaternion().setFromUnitVectors(de, vers);

// --- Chargement (une fois) ---
// Deux corps : « homme » et « femme » (même squelette, mêmes zones)
const fichiers = (n) => ({ bin: `/modeles/${n}.bin?v=2`, relief: `/modeles/${n}-relief.jpg`, zones: `/modeles/${n}-zones.png` });
const sources = {}, charges = {};
// Page autonome : bin peut être un ArrayBuffer, les images des adresses data:
export function sourcesModele(s, nom = "homme") { sources[nom] = { ...fichiers(nom), ...s }; delete charges[nom]; }
const image = (src) => new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = src; });
const DOIGTS = ["index", "middle", "ring", "pinky"];
// Prise sur une barre : rayon de la barre, demi-épaisseur d'un doigt, position de la barre sous la base des doigts

function preparer(buf, relief, zones, nom) {
  const vue = new DataView(buf), lj = vue.getUint32(0, true), base = 4 + lj;
  const e = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, lj)));
  const bloc = (n, T, pas) => new T(buf, base + e.blocs[n][0], e.blocs[n][1] / pas);
  const A = Object.fromEntries(Object.entries(e.art).map(([n, p]) => [n, new Vector3(p[0], p[1], p[2])]));
  const pos = bloc("pos", Float32Array, 4);
  // Yeux : direction de chaque point depuis le centre du globe (l'iris se dessine dans le matériau)
  const oeil = new Float32Array(e.nv * 3);
  for (let i = e.corps; i < e.nv; i++) {
    const c = e.yeux[pos[3 * i + 2] < 0 ? 0 : 1].c;
    const d = new Vector3(pos[3 * i] - c[0], pos[3 * i + 1] - c[1], pos[3 * i + 2] - c[2]).normalize();
    oeil.set([d.x, d.y, d.z], 3 * i);
  }
  // Carte des muscles : numéro de zone de chaque point de la peau
  const T = zones.naturalWidth, toile = document.createElement("canvas");
  toile.width = toile.height = T;
  const ctx = toile.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(zones, 0, 0);
  const px = ctx.getImageData(0, 0, T, T).data, idZone = new Uint8Array(T * T);
  for (let i = 0; i < T * T; i++) idZone[i] = Math.round(px[4 * i] / 20);

  // Repères de la pose de repos
  const mil = (a, b) => A[a].clone().add(A[b]).multiplyScalar(0.5);
  const Br = mil("thigh_l", "thigh_r"), Er = mil("upperarm_l", "upperarm_r"), ur = unit(Er.clone().sub(Br)), lt = Er.distanceTo(Br);
  const R = { Br, ur, Mr: Br.clone().addScaledVector(ur, 0.327 * lt), lP: 0.327 * lt, lC: 0.673 * lt, qR: orient(X, ur).invert(), cotes: {} };
  for (const [c, x] of [["d", "r"], ["g", "l"]]) {
    const n = (b) => `${b}_${x}`, dir = (a, b) => unit(A[n(b)].clone().sub(A[n(a)])), lg = (a, b) => A[n(a)].distanceTo(A[n(b)]);
    const dB = dir("upperarm", "lowerarm"), dA = dir("lowerarm", "hand"), dH = dir("hand", "middle_01");
    const dC = dir("thigh", "calf"), dT = dir("calf", "foot"), dF = dir("foot", "ball");
    const dn = new Vector3(0, -1, 0);   // côté paume, au repos
    R.cotes[c] = {
      n, dB, dA, dC, dT, dF, lB: lg("upperarm", "lowerarm"), lA: lg("lowerarm", "hand"), lC: lg("thigh", "calf"), lT: lg("calf", "foot"), lF: lg("foot", "ball"),
      qB: orient(X.clone().negate(), dB).invert(), qA: orient(X.clone().negate(), dA).invert(), qH: orient(dn, dH).invert(),
      qC: orient(X, dC).invert(), qT: orient(X, dT).invert(), qF: orient(Y, dF).invert(),
      pied: { avant: A[n("ball")].toArray(), pied: A[n("foot")].toArray(), talon: e.talon },
      doigts: DOIGTS.map((d) => [1, 2, 3].map((i) => {
        const a = A[n(`${d}_0${i}`)], b = A[n(i < 3 ? `${d}_0${i + 1}` : `${d}_04_leaf`)];
        return { nom: n(`${d}_0${i}`), p: a, axe: unit(new Vector3().crossVectors(b.clone().sub(a), dn)) };
      })),
      pouce: [1, 2, 3].map((i) => {
        const a = A[n(`thumb_0${i}`)], b = A[n(i < 3 ? `thumb_0${i + 1}` : "thumb_04_leaf")];
        return { nom: n(`thumb_0${i}`), p: a, axe: unit(new Vector3().crossVectors(b.clone().sub(a), new Vector3(-0.35, -0.85, dH.z * 0.4))) };
      }),
    };
    // Prises calculées une fois pour toutes sur la vraie peau de la main (voir prises3d.js) :
    // la barre se loge au creux de la main, chaque phalange se couche dessus, le pouce passe de l'autre côté
    const { G, D, P, plat } = PRISES[nom][c];
    Object.assign(R.cotes[c], { barre: G.map((_, i) => ({ G: new Vector3(...G[i]), doigts: D[i], pouce: P[i] })), plat });
  }
  return { e, A, R, pos, oeil, idZone, T, relief, nor: bloc("nor", Float32Array, 4), uv: bloc("uv", Float32Array, 4), ios: bloc("os", Uint8Array, 1),
           poids: bloc("poids", Uint8Array, 1), tri: bloc("tri", Uint16Array, 2), cuir: bloc("cuir", Float32Array, 4), poils: bloc("poils", Float32Array, 4), NO: Object.fromEntries(e.os.map((n, i) => [n, i])) };
}
export function charger(nom) {
  const s = sources[nom] ?? fichiers(nom);
  const binaire = () => (typeof s.bin === "string" ? fetch(s.bin).then((r) => { if (!r.ok) throw new Error(`Modèle ${r.status}`); return r.arrayBuffer(); }) : s.bin);
  // Réseau faible (salle de sport) : trois essais. Un échec n'est jamais gardé, la prochaine ouverture réessaie
  const essai = (attentes) => Promise.all([binaire(), image(s.relief), image(s.zones)]).catch((e) => {
    if (!attentes.length) throw e;
    return new Promise((ok) => setTimeout(ok, attentes[0])).then(() => essai(attentes.slice(1)));
  });
  charges[nom] ??= essai([800, 2500]).then(([b, r, z]) => preparer(b, r, z, nom)).catch((e) => { delete charges[nom]; throw e; });
  return charges[nom];
}

function texture(sortie, T) {
  const t = new DataTexture(sortie, T, T, RGFormat);
  t.magFilter = LinearFilter; t.minFilter = LinearMipmapLinearFilter; t.generateMipmaps = true; t.needsUpdate = true;
  return t;
}

// Masque des muscles : plein au cœur du muscle, il s'éteint vers ses bords (au lieu d'une plaque à bord net).
// Canal R : muscle principal ; canal V : muscles d'appui.
function masque(M, muscles) {
  const T = M.T, n = T * T, canal = new Uint8Array(32);
  muscles.forEach((m, i) => { const z = ZONES.indexOf(m); if (z >= 0) canal[z + 1] = i === 0 ? 1 : 2; });
  // Distance au bord de la zone (deux balayages)
  const d = new Float32Array(n), id = M.idZone, D = 1.4142;
  for (let i = 0; i < n; i++) d[i] = canal[id[i]] ? 1e6 : 0;
  for (let y = 1; y < T - 1; y++) for (let x = 1; x < T - 1; x++) {
    const i = y * T + x;
    if (d[i]) d[i] = Math.min(d[i], d[i - 1] + 1, d[i - T] + 1, d[i - T - 1] + D, d[i - T + 1] + D);
  }
  const maxi = new Float32Array(32);
  for (let y = T - 2; y > 0; y--) for (let x = T - 2; x > 0; x--) {
    const i = y * T + x;
    if (!d[i]) continue;
    d[i] = Math.min(d[i], d[i + 1] + 1, d[i + T] + 1, d[i + T + 1] + D, d[i + T - 1] + D);
    if (d[i] < 1e5) maxi[id[i]] = Math.max(maxi[id[i]], d[i]);
  }
  const sortie = new Uint8Array(2 * n);
  for (const c of [1, 2]) {
    let a = new Float32Array(n), b = new Float32Array(n);
    for (let i = 0; i < n; i++) if (d[i] && canal[id[i]] === c) { const x = borne(d[i] / (0.42 * Math.min(maxi[id[i]], 62))); a[i] = 255 * x * (2 - x); }
    for (let passe = 0; passe < 10; passe++) {
      for (let i = 1; i < n - 1; i++) b[i] = (a[i - 1] + 2 * a[i] + a[i + 1]) / 4;
      for (let i = T; i < n - T; i++) a[i] = (b[i - T] + 2 * b[i] + b[i + T]) / 4;
    }
    for (let i = 0; i < n; i++) sortie[2 * i + c - 1] = a[i];
  }
  return texture(sortie, T);
}

// Teinte graduée (bilan des muscles travaillés) : chaque zone à son niveau, de 0 à 1, dans le canal R
function masqueGradue(M, niveaux) {
  const actif = new Uint8Array(32), T = M.T, n = T * T;
  for (const [m, v] of Object.entries(niveaux)) { const i = ZONES.indexOf(m); if (i >= 0) actif[i + 1] = Math.round(255 * borne(v)); }
  const a = new Uint8Array(n), b = new Uint8Array(n), sortie = new Uint8Array(2 * n);
  for (let i = 0; i < n; i++) a[i] = actif[M.idZone[i]];
  for (let passe = 0; passe < 14; passe++) {
    for (let i = 1; i < n - 1; i++) b[i] = (a[i - 1] + 2 * a[i] + a[i + 1]) >> 2;
    for (let i = T; i < n - T; i++) a[i] = (b[i - T] + 2 * b[i] + b[i + T]) >> 2;
  }
  for (let i = 0; i < n; i++) sortie[2 * i] = a[i];
  return texture(sortie, T);
}

// Chaussure : sections successives du talon à la pointe [x, demi-largeur, milieu z, dessous, dessus]
function chaussures(NO) {
  const pos = [], ios = [], poids = [], cote = [], tri = [], N = 28;
  for (const [s, x] of [[1, "r"], [-1, "l"]]) {
    const deb = pos.length / 3, pied = NO[`foot_${x}`], avant = NO[`ball_${x}`];
    for (const [px, l, z, bas, haut] of CHAUSSURE) for (let j = 0; j < N; j++) {
      const a = (j / N) * 2 * Math.PI, c = Math.cos(a), [y, large] = tourChaussure(l, bas, haut, a);
      pos.push(px, y, s * (z + large));
      const w = borne((px - 0.03) / 0.05);
      ios.push(pied, avant, 0, 0); poids.push(1 - w, w, 0, 0);
      cote.push(px, y - bas, c * s);
    }
    for (let i = 0; i < CHAUSSURE.length - 1; i++) for (let j = 0; j < N; j++) {
      const a = deb + i * N + j, b = deb + i * N + (j + 1) % N, c = a + N, d = b + N;
      if (s > 0) tri.push(a, c, b, b, c, d); else tri.push(a, b, c, b, d, c);   // faces vers l'extérieur
    }
    // Talon et pointe refermés
    for (const [i, bout] of [[0, 0], [CHAUSSURE.length - 1, 1]]) for (let j = 1; j < N - 1; j++) {
      const o = deb + i * N, b = o + j, c = b + 1;
      if ((s > 0) === !!bout) tri.push(o, c, b); else tri.push(o, b, c);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(pos, 3));
  g.setAttribute("skinIndex", new BufferAttribute(new Uint16Array(ios), 4));
  g.setAttribute("skinWeight", new Float32BufferAttribute(poids, 4));
  g.setAttribute("repere", new Float32BufferAttribute(cote, 3));
  g.setIndex(tri);
  g.computeVertexNormals();
  return g;
}

export const TEINTES = { peau: 0xa67a62, principal: 0xff2d1a, appui: 0xff9a1f, tissu: 0x35343f, accent: 0xaf52de, bord: 0xb9a7ff };

// muscles : en liste, le premier est le muscle principal, les suivants l'aident ; en { muscle: niveau de 0 à 1 }, un corps
// neutre teinté de `couleur` selon chaque niveau. fantome : silhouette seule (position à atteindre)
export function creerCorps(muscles = [], silhouette = "homme", { fantome = false, piedsNus = false, couleur = 0xf2542d, surErreur } = {}) {
  const gradue = !Array.isArray(muscles);
  if (gradue) piedsNus = true;
  const femme = silhouette === "femme";
  const groupe = new Group(), lueur = { value: 0.25 }, opacite = { value: 0 }, paumes = {}, jetables = [];
  const regard = fantome ? null : creerRegard();
  let M = null, os = null, coiffe = null, attente = null, detruit = false;

  function monter(modele) {
    if (detruit) return;
    M = modele;
    const geo = new BufferGeometry();
    geo.setAttribute("position", new BufferAttribute(M.pos, 3));
    geo.setAttribute("normal", new BufferAttribute(M.nor, 3));
    geo.setAttribute("uv", new BufferAttribute(M.uv, 2));
    geo.setAttribute("oeil", new BufferAttribute(M.oeil, 3));
    geo.setAttribute("skinIndex", new BufferAttribute(new Uint16Array(M.ios), 4));
    geo.setAttribute("skinWeight", new BufferAttribute(M.poids, 4, true));
    geo.setIndex(new BufferAttribute(M.tri, 1));
    os = M.e.os.map(() => new Bone());
    const sque = new Skeleton(os, os.map(() => new Matrix4()));
    jetables.push(geo, sque);
    const peau = (g, mat, ordre = 0) => {
      const m = new SkinnedMesh(g, mat);
      m.bind(sque, new Matrix4());
      m.castShadow = m.receiveShadow = !fantome;
      m.frustumCulled = false;
      m.renderOrder = ordre;
      jetables.push(mat);
      groupe.add(m);
      return m;
    };
    if (fantome) {
      // Contour lumineux seul : on voit où aller sans cacher le corps. Un premier passage écrit la profondeur, pour ne garder que la face avant
      const sommets = `#include <common>
        #include <skinning_pars_vertex>
        varying vec3 vN; varying vec3 vV;
        void main() {
          #include <beginnormal_vertex>
          #include <skinbase_vertex>
          #include <skinnormal_vertex>
          #include <defaultnormal_vertex>
          #include <begin_vertex>
          #include <skinning_vertex>
          #include <project_vertex>
          vN = normalize(transformedNormal); vV = -mvPosition.xyz;
        }`;
      peau(geo, new ShaderMaterial({ vertexShader: sommets, fragmentShader: "void main(){ gl_FragColor = vec4(0.0); }", colorWrite: false, transparent: true, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }), 5);
      peau(geo, new ShaderMaterial({
        uniforms: { uO: opacite, uC: { value: new Color(TEINTES.bord) } }, vertexShader: sommets, transparent: true, depthWrite: false, blending: AdditiveBlending,
        fragmentShader: `uniform float uO; uniform vec3 uC; varying vec3 vN; varying vec3 vV;
          void main() { float f = 1.0 - abs(dot(normalize(vN), normalize(vV))); gl_FragColor = vec4(uC, uO * (0.05 + 0.9 * f * f * f)); }`,
      }), 6);
      if (attente) appliquer(...attente);
      return;
    }
    const relief = new Texture(M.relief);
    relief.flipY = false; relief.anisotropy = 8; relief.needsUpdate = true;
    const zones = gradue ? masqueGradue(M, muscles) : masque(M, muscles);
    jetables.push(relief, zones);
    const commun = { uPrincipal: { value: new Color(gradue ? couleur : TEINTES.principal) }, uAppui: { value: new Color(TEINTES.appui) }, uAccent: { value: new Color(TEINTES.accent) },
      uRacine: { value: new Color(gradue ? 0x1d1c1e : CHEVEUX[femme ? "femme" : "homme"].racine) }, uClin: regard.clin, uRegard: regard.regard, uBord: { value: new Color(TEINTES.bord) }, uLueur: lueur, uMasque: { value: zones } };
    coiffe = creerCoiffe(M, femme, { gris: gradue, clin: regard.clin, accent: TEINTES.accent });
    groupe.add(coiffe.groupe);
    const tete = glslTete(M, femme);
    const matiere = (options, { sommet = "", couleur }) => {
      const mat = new MeshStandardMaterial(options);
      mat.customProgramCacheKey = () => sommet + couleur;   // sinon deux tissus partagent le même programme
      mat.onBeforeCompile = (sh) => {
        Object.assign(sh.uniforms, commun);
        sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\nattribute vec3 oeil;\nvarying vec3 vOeil;\nvarying vec3 vRepos;")
          .replace("#include <begin_vertex>", `#include <begin_vertex>\nvOeil = oeil; vRepos = position;\n${sommet}`);
        sh.fragmentShader = sh.fragmentShader
          .replace("#include <common>", `#include <common>
            varying vec3 vOeil; varying vec3 vRepos; uniform sampler2D uMasque; uniform vec3 uPrincipal, uAppui, uAccent, uBord; uniform float uLueur;
            vec3 gFeu; float gOeil;
            float alea(vec3 p) { return fract(sin(dot(floor(p), vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
            ${tete}`)
          .replace("#include <color_fragment>", `#include <color_fragment>
            gOeil = step(0.25, dot(vOeil, vOeil)); gPaup = 0.0; gBouche = 0.0;
            float tete = smoothstep(1.50, 1.58, vRepos.y), face = tete * smoothstep(-0.03, 0.03, vRepos.x);
            float creux = texture2D(normalMap, vNormalMapUv).b * (1.0 - 0.4 * tete - 0.5 * face);
            vec2 zone = texture2D(uMasque, vNormalMapUv).rg * (1.0 - gOeil) * (1.0 - 0.45 * smoothstep(0.05, 0.5, creux));
            ${couleur}`)
          .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.16, gOeil * (1.0 - gPaup)) + 0.4 * gBouche;")
          .replace("#include <normal_fragment_maps>", `if (gOeil < 0.5) {
              // Relief sculpté : plein sur le corps, adouci sur le visage
              vec3 mapN = vec3((texture2D(normalMap, vNormalMapUv).xy * 2.0 - 1.0) * normalScale * (1.0 - 0.6 * tete - 0.38 * face), 0.0);
              mapN.z = sqrt(max(0.0, 1.0 - dot(mapN.xy, mapN.xy)));
              normal = normalize(tbn * mapN);
            }`)
          .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
            totalEmissiveRadiance += gFeu * uLueur;
            float ras = 1.0 - max(0.0, dot(normalize(vNormal), normalize(vViewPosition)));
            totalEmissiveRadiance += uBord * 0.16 * ras * ras * ras * (1.0 - gOeil) * (1.0 - 0.85 * max(face, smoothstep(1.62, 1.67, vRepos.y))) * (1.0 - gBouche);
            ${GLSL_REFLET}`);
      };
      return mat;
    };
    if (gradue) {
      peau(geo, matiere({ color: 0xd9dade, roughness: 0.56, normalMap: relief, normalScale: new Vector2(1, 1) }, { couleur: `
        gFeu = uPrincipal * zone.r;
        vec3 chair = mix(diffuseColor.rgb, uPrincipal, zone.r * 0.94) * (1.0 - 0.5 * creux);
        vec3 base = diffuseColor.rgb;
        diffuseColor.rgb = gOeil > 0.5 ? regarder(normalize(vOeil), sign(vRepos.z), base, vec3(0.10, 0.11, 0.13), vec3(0.24, 0.26, 0.30), vec3(0.66)) : chair;` }));
      if (attente) appliquer(...attente);
      return;
    }
    const feu = `
      vec3 teinte = mix(uAppui, uPrincipal, step(zone.g, zone.r));
      float force = max(zone.r, zone.g * 0.8);
      gFeu = teinte * force;`;
    const nus = piedsNus ? 1 : 0;
    peau(geo, matiere({ color: TEINTES.peau, roughness: 0.52, normalMap: relief, normalScale: new Vector2(1.15, 1.15) }, { couleur: `
      ${nus ? "" : "if (vRepos.y < 0.07) discard;"}
      ${feu}
      vec3 chair = diffuseColor.rgb * (1.0 - 0.55 * creux);
      chair = visage(chair, vRepos);
      chair = mix(chair, teinte, smoothstep(0.0, 0.75, force) * 0.95);
      vec3 base = diffuseColor.rgb;
      diffuseColor.rgb = gOeil > 0.5 ? regarder(normalize(vOeil), sign(vRepos.z), base, vec3(0.065, 0.032, 0.016), vec3(0.23, 0.115, 0.045), vec3(0.60, 0.55, 0.51)) : chair;` }));
    // Vêtements : la même surface, décollée du corps, gardée seulement là où il y a du tissu
    const tissu = (sommet, garde, extra) => peau(geo, matiere({ color: TEINTES.tissu, roughness: 0.92, normalMap: relief, normalScale: new Vector2(0.35, 0.35), side: DoubleSide },
      { sommet, couleur: `if (gOeil > 0.5 || !(${garde})) discard;\n${feu}\nvec3 etoffe = diffuseColor.rgb;\n${extra}\ndiffuseColor.rgb = mix(etoffe, teinte, force * 0.62); gFeu *= 0.6;` }));
    tissu("transformed += normal * (0.005 + 0.011 * smoothstep(0.86, 0.72, position.y) + 0.002 * sin(position.y * 60.0 + position.x * 40.0) * smoothstep(0.95, 0.8, position.y));",
      `vRepos.y > ${femme ? "0.76" : "0.715"} && vRepos.y < ${femme ? "1.03" : "1.035"} && abs(vRepos.z) < 0.3`,
      `float bande = smoothstep(0.004, 0.0, abs(vRepos.x + 0.03) - 0.013) * step(0.13, abs(vRepos.z)); etoffe = mix(etoffe, uAccent, bande);
       etoffe *= 1.0 - 0.35 * smoothstep(1.005, 1.008, vRepos.y);`);
    if (femme) tissu("transformed += normal * 0.004;",
      "abs(vRepos.z) < 0.175 && ((vRepos.y > 1.13 && vRepos.y < 1.345 + 0.03 * smoothstep(0.05, 0.12, abs(vRepos.z))) || (vRepos.y >= 1.3 && abs(abs(vRepos.z) - 0.085) < 0.017 && vRepos.y < 1.5))",
      "etoffe = mix(etoffe, uAccent, smoothstep(1.153, 1.15, vRepos.y));");
    if (!piedsNus) {
      const gc = chaussures(M.NO), mc = new MeshStandardMaterial({ color: 0xffffff, roughness: 0.62 });
      mc.onBeforeCompile = (sh) => {
        Object.assign(sh.uniforms, commun, { uTissu: { value: new Color(TEINTES.tissu) } });
        sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\nattribute vec3 repere;\nvarying vec3 vRep;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvRep = repere;");
        sh.fragmentShader = sh.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec3 vRep; uniform vec3 uAccent, uTissu, uBord;")
          .replace("#include <color_fragment>", `#include <color_fragment>
            vec3 dessus = uTissu * 1.7;
            float virgule = abs((vRep.y - 0.045) - (vRep.x + 0.03) * 0.45);
            dessus = mix(dessus, uAccent, smoothstep(0.009, 0.007, virgule) * step(-0.075, vRep.x) * step(vRep.x, 0.035) * step(0.45, abs(vRep.z)));
            float lacet = step(-0.005, vRep.x) * step(vRep.x, 0.06) * step(abs(vRep.z), 0.42) * step(0.045, vRep.y);
            dessus = mix(dessus, vec3(0.85), lacet * step(0.55, fract(vRep.x * 75.0)));
            diffuseColor.rgb = mix(mix(vec3(0.12), vec3(0.8, 0.8, 0.83), step(0.004, vRep.y)), dessus, smoothstep(0.0175, 0.019, vRep.y));`)
          .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
            float ras = 1.0 - max(0.0, dot(normalize(vNormal), normalize(vViewPosition))); totalEmissiveRadiance += uBord * 0.12 * ras * ras * ras;`);
      };
      jetables.push(gc);
      peau(gc, mc);
    }
    if (attente) appliquer(...attente);
  }

  function appliquer(sq, serre) {
    const { A, R, NO, e } = M;
    const mettre = (nom, m) => os[NO[nom]].matrixWorld.copy(m);
    // Tronc : du bassin au thorax, la colonne se partage la courbure
    const qP = orient(sq.nP, sq.uP).multiply(R.qR), qC = orient(sq.nC, sq.uC).multiply(R.qR), qT = orient(sq.nT, sq.t).multiply(R.qR);
    const sP = sq.M.distanceTo(sq.B) / R.lP, sC = sq.E.distanceTo(sq.M) / R.lC;
    const tronc = (w) => delta(qP.clone().slerp(qC, w), R.Mr, sq.M, R.ur, sP + (sC - sP) * w);
    const DP = tronc(0), DC = tronc(1);
    for (let i = 0; i < os.length; i++) os[i].matrixWorld.copy(DP);
    mettre("spine_01", tronc(0.3)); mettre("spine_02", tronc(0.7)); mettre("spine_03", DC);
    const DN = delta(qC.clone().slerp(qT, 0.5), A.neck_01, A.neck_01.clone().applyMatrix4(DC));
    mettre("neck_01", DN);
    const DT = delta(qT, A.Head, A.Head.clone().applyMatrix4(DN));
    mettre("Head", DT);
    if (coiffe) { coiffe.groupe.matrix.copy(DT); coiffe.groupe.matrixWorldNeedsUpdate = true; }

    for (const c of ["d", "g"]) {
      const k = sq.cotes[c], r = R.cotes[c], n = r.n, f = serre[c] ?? 0.35, tient = k.mode === "barre" || k.mode === "haltere";
      mettre(n("clavicle"), DC);
      // --- Bras ---
      const P = tient || k.mode ? k.paume : (paumes[c] = paume(sq, c, paumes[c])), gr = borne(2 * f - 1);
      const q = borne(k.appui ?? 0) * (r.barre.length - 1), iq = Math.min(r.barre.length - 2, Math.floor(q)), p0 = r.barre[iq], p1 = r.barre[iq + 1], ap = q - iq, entre = (x, y) => x + (y - x) * ap;
      // Main serrée : la barre se loge sous la base des doigts, côté paume
      const qM = orient(P, k.doigts).multiply(r.qH);
      const W = tient
        ? k.creux.clone().sub(p0.G.clone().lerp(p1.G, ap).sub(A[n("hand")]).applyQuaternion(qM))   // le creux de la main sur la barre
        : k.W.clone().addScaledVector(k.doigts, (0.055 - 0.088) * gr).addScaledVector(P, -(e.paume + 0.014) * gr);
      if (k.mode === "approche") W.y = Math.max(W.y, e.paume + 0.002);
      else if (k.mode === "plat") W.y = k.solMain + e.paume + 0.005;
      else if (P.y < -0.7 && W.y < 0.13) W.y = Math.max(W.y, e.paume + 0.002);   // main à plat : la paume touche le sol
      const S = A[n("upperarm")].clone().applyMatrix4(DC);
      const vB = k.coude.clone().sub(S), vA = W.clone().sub(k.coude), uB = unit(vB), uA = unit(vA);
      const pointe = unit(orth(vB, unit(W.clone().sub(S))), orth(sq.nC.clone().negate(), uB));   // côté de la pointe du coude
      const b0 = balance(r.dB.clone().applyQuaternion(qC), uB).multiply(qC), b1 = orient(pointe, vB).multiply(r.qB);
      const sB = vB.length() / r.lB, pB = A[n("upperarm")];
      mettre(n("upperarm"), delta(b0, pB, S, r.dB, sB));
      mettre(n("upperarm") + "_m", delta(b0.clone().slerp(b1, 0.5), pB, S, r.dB, sB));
      mettre(n("upperarm") + "_f", delta(b1, pB, S, r.dB, sB));
      const a0 = orient(pointe, vA).multiply(r.qA), a1 = balance(r.dA.clone().applyQuaternion(qM), uA).multiply(qM);
      const sA = vA.length() / r.lA, pA = A[n("lowerarm")];
      mettre(n("lowerarm"), delta(a0, pA, k.coude, r.dA, sA));
      mettre(n("lowerarm") + "_m", delta(a0.clone().slerp(a1, 0.5), pA, k.coude, r.dA, sA));
      mettre(n("lowerarm") + "_f", delta(a1, pA, k.coude, r.dA, sA));
      const DM = delta(qM, A[n("hand")], W);
      mettre(n("hand"), DM);
      // Doigts : trois charnières qui s'enroulent ; le pouce vient en opposition
      r.doigts.forEach((doigt, nd) => {
        const m = DM.clone(), plis = tient ? p0.doigts[nd].map((x, i) => entre(x, p1.doigts[nd][i])) : [1.2 * f, 1.55 * f, 0.95 * f];
        doigt.forEach((j, i) => { m.multiply(pivot(j.p, j.axe, plis[i])); mettre(j.nom, m); });
        mettre(doigt[2].nom.replace("_03_", "_04_leaf_"), m);
      });
      // Sur une barre, le pouce passe de l'autre côté et se referme vers l'index
      const pp = (tient ? p0.pouce.map((x, i) => entre(x, p1.pouce[i])) : [-0.3, 0.05, 0.16, 0.25].map((x, i) => x + (r.plat[i] - x) * Math.max(k.pouce ?? 0, borne(1 - f / 0.35))));
      if (k.leve) pp[1] -= k.leve;
      const m = DM.clone().multiply(pivot(r.pouce[0].p, Z, pp[0]));
      r.pouce.forEach((j, i) => { m.multiply(pivot(j.p, j.axe, pp[i + 1])); mettre(j.nom, m); });
      mettre(n("thumb_04_leaf"), m);

      // --- Jambe ---
      const H = A[n("thigh")].clone().applyMatrix4(DP);
      // Pied calé sur l'avant-pied : c'est lui qui touche le sol (pompes, fentes)
      const { O, dir, dos, pli } = cadrePied(k, r.pied, piedsNus ? 0 : SEMELLE);
      const qPied = orient(dos, dir).multiply(r.qF), DF = delta(qPied, A[n("ball")], O);
      mettre(n("foot"), DF);
      const DO = DF.clone().multiply(pivot(A[n("ball")], Z, pli));
      mettre(n("ball"), DO); mettre(n("ball_leaf"), DO);
      const Ac = A[n("foot")].clone().applyMatrix4(DF);
      const vC = k.K.clone().sub(H), vT = Ac.clone().sub(k.K), uC = unit(vC);
      const genou = unit(orth(vC, unit(Ac.clone().sub(H))), orth(sq.nP, uC));   // côté de la rotule
      const c0 = balance(r.dC.clone().applyQuaternion(qP), uC).multiply(qP), c1 = orient(genou, vC).multiply(r.qC);
      const sCu = vC.length() / r.lC, pC = A[n("thigh")];
      mettre(n("thigh"), delta(c0, pC, H, r.dC, sCu));
      mettre(n("thigh") + "_m", delta(c0.clone().slerp(c1, 0.5), pC, H, r.dC, sCu));
      mettre(n("thigh") + "_f", delta(c1, pC, H, r.dC, sCu));
      mettre(n("calf"), delta(orient(genou, vT).multiply(r.qT), A[n("calf")], k.K, r.dT, vT.length() / r.lT));
    }
  }

  charger(silhouette === "femme" ? "femme" : "homme").then(monter).catch(() => { if (!detruit) surErreur?.(); });
  return {
    mesh: groupe,
    noms: () => M && Object.entries(M.NO).reduce((l, [n, i]) => { l[i] = n; return l; }, []),   // contrôles
    lueur: (x) => { lueur.value = x; },
    opacite: (x) => { opacite.value = x; groupe.visible = x > 0.004; },
    // Clignements et petits mouvements des yeux, en temps réel (même quand le mouvement est en pause)
    vivre: (dt) => regard?.vivre(dt),
    paupieres: (x) => regard?.forcer(x),   // contrôles : 0 ouvertes, 1 fermées
    // serre : fermeture de chaque main, de 0 (à plat) à 1 (poing serré sur une barre)
    poser(sq, serre = {}) {
      if (M) appliquer(sq, serre);
      else attente = [sq, serre];
    },
    detruire() { detruit = true; for (const j of jetables) j.dispose(); coiffe?.detruire(); },
  };
}
