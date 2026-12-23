// Corps du mannequin 3D : un homme et une femme réalistes, tirés du projet MakeHuman (CC0, voir modeles/LICENCE.txt),
// convertis une fois en fichiers compacts (src/modeles) : peau, vêtements, yeux, cheveux, attaches aux os, photos de peau.
// Tout suit le squelette de mannequin.js ; les muscles sollicités par l'exercice se colorent.
import {
  AdditiveBlending, Bone, BufferAttribute, BufferGeometry, Color, DoubleSide, Group, Matrix4, MeshPhysicalMaterial, MeshStandardMaterial, Quaternion, ShaderMaterial, Skeleton, SkinnedMesh,
  SRGBColorSpace, Texture, Vector2, Vector3,
} from "three";
import { cadrePied, paume, SEMELLE } from "./contacts.js";
import { creerRegard } from "./tete.js";
// Debout, bras écartés du corps, jambes légèrement ouvertes
export const REPOS = {
  bassin: [0, 0.95, 0], epaules: [0, 1.5, 0], devant: [1, 0, 0],
  md: [0, 0.97, 0.4], mg: [0, 0.97, -0.4], coude_d: [-1, 0, 0], coude_g: [-1, 0, 0],
  pd: [0, 0.07, 0.16], pg: [0, 0.07, -0.16],
};
export const ZONES = ["pectoraux", "dos", "epaules", "biceps", "triceps", "avant-bras", "abdos", "fessiers", "quadriceps", "ischios", "mollets"];


export const TEINTES = { peau: 0xa67a62, principal: 0xff2d1a, appui: 0xff9a1f, tissu: 0x35343f, accent: 0xaf52de, bord: 0xb9a7ff };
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

// new URL(…, import.meta.url) : Vite donne à chaque fichier une adresse définitive (/assets, gardée sur le téléphone)
const COMMUNS = { sourcils: new URL("./modeles/sourcils.webp", import.meta.url).href, oeil: new URL("./modeles/oeil.webp", import.meta.url).href, chaussures: new URL("./modeles/chaussures.webp", import.meta.url).href };
const FICHIERS = {
  homme: {
    bin: new URL("./modeles/homme.bin", import.meta.url).href, peau: new URL("./modeles/peau-homme.webp", import.meta.url).href, relief: new URL("./modeles/relief-homme.webp", import.meta.url).href,
    cils: new URL("./modeles/cils-homme.webp", import.meta.url).href, cheveux: new URL("./modeles/cheveux-homme.webp", import.meta.url).href, ...COMMUNS,
  },
  femme: {
    bin: new URL("./modeles/femme.bin", import.meta.url).href, peau: new URL("./modeles/peau-femme.webp", import.meta.url).href, relief: new URL("./modeles/relief-femme.webp", import.meta.url).href,
    cils: new URL("./modeles/cils-femme.webp", import.meta.url).href, cheveux: new URL("./modeles/cheveux-femme.webp", import.meta.url).href, ...COMMUNS,
  },
};
const DOIGTS = ["index", "middle", "ring", "pinky"], charges = {};
const image = (src) => new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = src; });
// Un bloc = [début, points, colonnes, bits, mini, pas] : écarts d'un point au suivant, octets forts à part (se compresse bien)
function lire(u8, [debut, n, k, bits, mini, pas]) {
  const t = n * k, brut = pas == null, r = brut ? new (bits === 8 ? Uint8Array : Uint16Array)(t) : new Float32Array(t), max = (1 << bits) - 1;
  for (let c = 0, i = debut; c < k; c++) {
    let v = 0;
    for (let j = c; j < t; j += k, i++) {
      const z = bits === 8 ? u8[i] : u8[i] | (u8[i + t] << 8);
      v = (v + ((z >> 1) ^ -(z & 1))) & max;
      r[j] = brut ? v : mini + v * pas;
    }
  }
  return r;
}
function preparer(buf, nom) {
  const lj = new DataView(buf).getUint32(0, true), base = 4 + lj;
  const e = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, lj)));
  const A = Object.fromEntries(Object.entries(e.art).map(([n, p]) => [n, new Vector3(...p)]));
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

    const { G, D, P, plat } = e.prises[c];
    Object.assign(R.cotes[c], { barre: G.map((_, i) => ({ G: new Vector3(...G[i]), doigts: D[i], pouce: P[i] })), plat });
  }
  const u8 = new Uint8Array(buf, base);
  const pieces = Object.fromEntries(e.pieces.map((p) => [p.nom, Object.fromEntries(Object.entries(p.blocs).map(([k, bloc]) => [k, lire(u8, bloc)]))]));
  return { e, A, R, pieces, nom, NO: Object.fromEntries(e.os.map((n, i) => [n, i])) };
}
export function charger(nom) {
  const { bin, ...photos } = FICHIERS[nom], noms = Object.keys(photos);
  const binaire = () => fetch(bin).then((r) => { if (!r.ok) throw new Error(`Modèle ${r.status}`); return r.arrayBuffer(); });
  // Réseau faible (salle de sport) : trois essais. Un échec n'est jamais gardé, la prochaine ouverture réessaie
  const essai = (attentes) => Promise.all([binaire(), ...noms.map((k) => image(photos[k]))]).catch((e) => {
    if (!attentes.length) throw e;
    return new Promise((ok) => setTimeout(ok, attentes[0])).then(() => essai(attentes.slice(1)));
  });
  charges[nom] ??= essai([800, 2500]).then(([b, ...im]) => ({ ...preparer(b, nom), images: Object.fromEntries(noms.map((k, i) => [k, im[i]])) }))
    .catch((e) => { delete charges[nom]; throw e; });
  return charges[nom];
}
const POINT = `attribute vec3 clin; attribute vec3 repos; attribute float coupe; attribute float ao; attribute vec2 feu; uniform float uClin;
  varying vec3 vRepos; varying float vCoupe; varying float vAo; varying vec2 vFeu;`;
const PIXEL = `uniform vec3 uPrincipal, uAppui, uAccent, uBord; uniform float uLueur, uPieds, uGris; varying vec3 vRepos; varying float vCoupe; varying float vAo; varying vec2 vFeu; vec3 gFeu;
  float hasard(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }`;

export function creerCorps(muscles = [], silhouette = "homme", { fantome = false, piedsNus = false, couleur = 0xf2542d, surErreur } = {}) {
  const gradue = !Array.isArray(muscles), femme = silhouette === "femme";
  if (gradue) piedsNus = true;
  const groupe = new Group(), lueur = { value: 0.25 }, opacite = { value: 0 }, paumes = {}, jetables = [];
  const regard = fantome ? null : creerRegard();
  let M = null, os = null, attente = null, detruit = false;
  const force = (z) => { const n = ZONES[z - 1]; if (gradue) return [borne(muscles[n] ?? 0), 0]; const i = muscles.indexOf(n); return i < 0 ? [0, 0] : i ? [0, 1] : [1, 0]; };

  function monter(modele) {
    if (detruit) return;
    M = modele;
    os = M.e.os.map(() => new Bone());
    const sque = new Skeleton(os, M.e.lie.map((m) => new Matrix4().fromArray(m)));
    jetables.push(sque);
    const forces = [[0, 0], ...ZONES.map((_, i) => force(i + 1))];
    const geo = (p) => {
      const g = new BufferGeometry(), n = p.pos.length / 3, vide = (k) => new Float32Array(n * k);
      const att = (nom, a, k) => g.setAttribute(nom, new BufferAttribute(a, k));
      att("position", p.pos, 3); att("normal", p.nor, 3); att("uv", p.uv ?? vide(2), 2); att("clin", p.clin ?? vide(3), 3); att("repos", p.repos ?? p.pos, 3);
      att("coupe", p.coupe ?? vide(1).fill(-1), 1); att("ao", p.ao ?? vide(1).fill(1), 1);
      att("skinIndex", new Uint16Array(p.os), 4); g.setAttribute("skinWeight", new BufferAttribute(p.poids, 4, true));
      const f = vide(2); if (p.zone) for (let i = 0; i < n; i++) { const [a, b] = forces[p.zone[2 * i]], w = p.zone[2 * i + 1] / 255; f[2 * i] = a * w; f[2 * i + 1] = b * w; }
      att("feu", f, 2); g.setIndex(new BufferAttribute(p.tri, 1)); jetables.push(g);
      return g;
    };
    const ajouter = (g, mat, { ordre = 0, ombre = true, recoit = true } = {}) => {
      const m = new SkinnedMesh(g, mat); m.bind(sque, new Matrix4()); m.castShadow = ombre && !fantome; m.receiveShadow = recoit && !fantome; m.frustumCulled = false; m.renderOrder = ordre;
      jetables.push(mat); groupe.add(m); return m;
    };
    const habits = Object.keys(M.pieces).filter((n) => ["short", "debardeur", "legging", "brassiere"].includes(n));
    if (fantome) {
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
      for (const n of ["peau", ...habits]) {
        const g = geo(M.pieces[n]);
        ajouter(g, new ShaderMaterial({ vertexShader: sommets, fragmentShader: "void main(){ gl_FragColor = vec4(0.0); }", colorWrite: false, transparent: true, polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 }), { ordre: 5 });
        ajouter(g, new ShaderMaterial({ uniforms: { uO: opacite, uC: { value: new Color(TEINTES.bord) } }, vertexShader: sommets, transparent: true, depthWrite: false, blending: AdditiveBlending,
          fragmentShader: `uniform float uO; uniform vec3 uC; varying vec3 vN; varying vec3 vV;
          void main() { float f = 1.0 - abs(dot(normalize(vN), normalize(vV))); gl_FragColor = vec4(uC, uO * (0.05 + 0.9 * f * f * f)); }` }), { ordre: 6 });
      }
      if (attente) appliquer(...attente);
      return;
    }
    const tex = (img, srgb = true) => { const t = new Texture(img); if (srgb) t.colorSpace = SRGBColorSpace; t.anisotropy = 8; t.needsUpdate = true; jetables.push(t); return t; };
    const commun = { uPrincipal: { value: new Color(gradue ? couleur : TEINTES.principal) }, uAppui: { value: new Color(TEINTES.appui) }, uAccent: { value: new Color(TEINTES.accent) }, uBord: { value: new Color(TEINTES.bord) },
      uLueur: lueur, uClin: regard.clin, uPieds: { value: piedsNus ? 0 : 1 }, uGris: { value: gradue ? 1 : 0 } };
    // Un matériau : options, couleur (GLSL), rugosité (GLSL), diffusion sous la peau (rouge qui déborde dans l'ombre)
    const matiere = (options, { teinte = "", rugosite = "", relief = "", peau = 0, voile = 0 } = {}) => {
      const mat = new MeshPhysicalMaterial(options), cle = teinte + rugosite + relief + peau + voile;
      mat.customProgramCacheKey = () => cle;
      mat.onBeforeCompile = (sh) => {
        Object.assign(sh.uniforms, commun);
        sh.vertexShader = sh.vertexShader.replace("#include <common>", `#include <common>\n${POINT}`).replace("#include <begin_vertex>", `#include <begin_vertex>
          transformed += clin * uClin + normal * length(clin) * uClin * (1.0 - uClin) * 0.35; vRepos = repos; vCoupe = coupe; vAo = ao; vFeu = feu;`);
        let f = sh.fragmentShader.replace("#include <common>", `#include <common>\n${PIXEL}`)
          .replace("#include <color_fragment>", `#include <color_fragment>
            gFeu = uPrincipal * vFeu.x + uAppui * vFeu.y; float chaud = max(vFeu.x, vFeu.y);\n${teinte}`)
          .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>\n${rugosite}`)
          .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>\n${relief}`)
          .replace("#include <aomap_fragment>", `float creuxA = mix(1.0, vAo, 0.85); reflectedLight.indirectDiffuse *= creuxA; reflectedLight.indirectSpecular *= creuxA * creuxA; reflectedLight.directSpecular *= mix(0.55, 1.0, creuxA); reflectedLight.directDiffuse *= mix(0.72, 1.0, creuxA);`)
          .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
            totalEmissiveRadiance += gFeu * uLueur * ${peau ? "0.5" : "0.22"};`);
        if (peau) f = f.replace("#include <lights_physical_pars_fragment>", `#include <lights_physical_pars_fragment>
          void RE_Direct_Peau( const in IncidentLight L, const in vec3 pos, const in vec3 n, const in vec3 v, const in vec3 cn, const in PhysicalMaterial m, inout ReflectedLight r ) {
            float nl = dot( n, L.direction ); vec3 large = mix( vec3( 0.12, 0.08, 0.05 ), vec3( 0.32, 0.14, 0.08 ), smoothstep( 0.35, 0.85, vAo ) );
            vec3 doux = pow( clamp( ( vec3( nl ) + large ) / ( 1.0 + large ), 0.0, 1.0 ), vec3( 1.25 ) );
            r.directDiffuse += doux * L.color * BRDF_Lambert( m.diffuseColor );
            vec3 e = saturate( nl ) * L.color;
            PhysicalMaterial fin = m; fin.roughness = max( 0.24, m.roughness * 0.62 );
            r.directSpecular += e * ( 0.72 * BRDF_GGX( L.direction, v, n, m ) + 0.28 * BRDF_GGX( L.direction, v, n, fin ) );
          }`).replace("#include <lights_fragment_begin>", "#undef RE_Direct\n#define RE_Direct RE_Direct_Peau\n#include <lights_fragment_begin>");
        sh.fragmentShader = f;
      };
      return mat;
    };
    const im = M.images, tp = tex(im.peau), tr = tex(im.relief, false), P = M.pieces;
    // --- Peau ---
    ajouter(geo(P.peau), matiere({ map: tp, normalMap: tr, normalScale: new Vector2(femme ? 0.3 : 0.45, femme ? 0.3 : 0.45), roughness: 0.56, specularIntensity: 0.85, envMapIntensity: 0.9 }, {
      peau: 1,
      teinte: `if (uPieds > 0.5 && vRepos.y < 0.062) discard;
        float lum = dot(diffuseColor.rgb, vec3(0.3, 0.55, 0.15)); diffuseColor.rgb = mix(vec3(lum), diffuseColor.rgb, ${femme ? "1.12" : "1.16"}) * ${femme ? "vec3(1.0, 0.95, 0.92)" : "vec3(0.92, 0.86, 0.82)"};
        diffuseColor.rgb = mix(diffuseColor.rgb, ${femme ? "vec3(0.13, 0.055, 0.028)" : "vec3(0.075, 0.036, 0.02)"}, pow(clamp(vCoupe, 0.0, 1.0), 1.6) * 0.82);
        // Pourtour des yeux : la photo de peau y est trop rouge
        float oeilP = smoothstep(0.034, 0.014, length((vec3(vRepos.xy, abs(vRepos.z)) - vec3(${M.e.yeux[1].map((v) => v.toFixed(4)).join(", ")})) * vec3(0.7, 1.0, 0.8))); vec3 calme = vec3(lum) * ${femme ? "vec3(1.32, 0.92, 0.76)" : "vec3(1.40, 0.90, 0.68)"}; diffuseColor.rgb = mix(diffuseColor.rgb, calme, oeilP * 0.75);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.41, 0.43) * (0.6 + lum), uGris);
        // Muscle sollicité : la couleur vient de sous la peau, le grain et les ombres restent visibles
        diffuseColor.rgb = mix(diffuseColor.rgb, gFeu / max(chaud, 0.001) * (0.35 + 1.1 * lum), chaud * 0.72);`,
      rugosite: `float visage = smoothstep(${(M.e.cou + 0.03).toFixed(3)}, ${(M.e.cou + 0.08).toFixed(3)}, vRepos.y); roughnessFactor *= 1.0 - 0.10 * visage + 0.12 * (0.5 - lum);`,
    }));
    // --- Tissus : maille fine, ourlets piqués, couture de côté ---
    const maille = (pas) => `{ vec2 g = vec2(atan(vRepos.z, vRepos.x + 0.04) * 0.16, vRepos.y) * ${pas}; float net = 1.0 - smoothstep(0.15, 0.6, max(fwidth(g.x), fwidth(g.y)));
      vec3 tx = normalize(dFdx(vViewPosition)), ty = normalize(dFdy(vViewPosition)); normal = normalize(normal + (tx * sin(g.x * 6.283) + ty * sin(g.y * 6.283)) * 0.10 * net); }`;
    const ourlet = (l) => `etoffe *= 1.0 - 0.35 * smoothstep(0.0016, 0.0, abs(vCoupe - ${l})) ; etoffe *= 1.0 - 0.25 * smoothstep(0.003, 0.0, vCoupe);`;
    const tissu = (nom, base, motif, l, pas) => ajouter(geo(P[nom]), matiere({ color: base, roughness: 0.86, sheen: 0.5, sheenRoughness: 0.55, sheenColor: new Color(base).lerp(new Color(0xffffff), 0.35), side: DoubleSide, envMapIntensity: 0.8 }, {
      teinte: `vec3 etoffe = diffuseColor.rgb;\n${motif}\n${ourlet(l)}\netoffe = mix(etoffe, gFeu / max(chaud, 0.001) * 0.55, chaud * 0.55); gFeu *= 0.8; diffuseColor.rgb = etoffe;`, relief: maille(pas) }));
    const hanche = M.A.thigh_l, genou = M.A.calf_l, cheville = M.A.foot_l, g = (x) => `(${x.toFixed(4)})`;
    const axe = `float axeX = mix(mix(${g(cheville.x)}, ${g(genou.x)}, clamp((vRepos.y - ${g(cheville.y)}) / ${g(genou.y - cheville.y)}, 0.0, 1.0)), ${g(hanche.x)}, clamp((vRepos.y - ${g(genou.y)}) / ${g(hanche.y - genou.y)}, 0.0, 1.0));
      float dehors = step(mix(${g(Math.abs(cheville.z))}, ${g(Math.abs(hanche.z))}, clamp(vRepos.y / ${g(hanche.y)}, 0.0, 1.0)), abs(vRepos.z));`;
    if (femme) {
      tissu("legging", 0x23222c, `${axe} float cote = smoothstep(0.0095, 0.0085, abs(vRepos.x - axeX)) * dehors; etoffe = mix(etoffe, uAccent * 0.75, cote * step(vRepos.y, ${(hanche.y + 0.06).toFixed(3)}));
        etoffe *= mix(1.0, 1.35, smoothstep(${(hanche.y + 0.062).toFixed(3)}, ${(hanche.y + 0.064).toFixed(3)}, vRepos.y));`, "0.012", "420.0");
      tissu("brassiere", 0x8a3fb5, "", "0.0055", "420.0");
    } else {
      tissu("short", 0x24232c, `${axe} float cote = smoothstep(0.0115, 0.0105, abs(vRepos.x - axeX)) * dehors; etoffe = mix(etoffe, uAccent * 0.8, cote);
        etoffe *= mix(1.0, 0.7, smoothstep(0.034, 0.032, vCoupe) * step(${hanche.y.toFixed(3)}, vRepos.y));`, "0.020", "360.0");
      tissu("debardeur", 0x55546a, "", "0.0065", "380.0");
    }
    // --- Chaussures ---
    if (!piedsNus) ajouter(geo(P.chaussures), matiere({ map: tex(im.chaussures), roughness: 0.68, side: DoubleSide }, {
      teinte: `vec3 c0 = diffuseColor.rgb; float vert = smoothstep(0.03, 0.12, c0.g - max(c0.r, c0.b)), l0 = dot(c0, vec3(0.33)); diffuseColor.rgb = mix(vec3(l0) * vec3(0.95, 0.94, 1.0), uAccent * (0.35 + 1.6 * l0), vert);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.02), step(gl_FrontFacing ? 1.0 : 0.0, 0.5));` }));
    // --- Yeux : globe photographié, cornée brillante, ombre des paupières ---
    const cY = M.e.yeux[0][1].toFixed(4);
    ajouter(geo(P.yeux), matiere({ map: tex(im.oeil), roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.1, alphaTest: 0.35 }, {
      teinte: `float blanc = smoothstep(0.10, 0.02, max(diffuseColor.r - diffuseColor.b, 0.0)); diffuseColor.rgb *= mix(vec3(0.62, 0.55, 0.52), vec3(0.74, 0.72, 0.72), blanc);
        diffuseColor.rgb *= mix(0.38, 1.0, smoothstep(0.0062, 0.0012, vRepos.y - ${cY})) * mix(0.7, 1.0, smoothstep(-0.0075, -0.003, vRepos.y - ${cY})); if (uGris > 0.5) diffuseColor.rgb = vec3(dot(diffuseColor.rgb, vec3(0.33)));` }), { ombre: false });
    // --- Cils, sourcils, cheveux : mèches en transparence, cœur net puis pointes fondues ---
    const pointes = ` diffuseColor.rgb = mix(${femme ? "vec3(0.10, 0.04, 0.02)" : "vec3(0.045, 0.02, 0.01)"}, diffuseColor.rgb, smoothstep(0.4, 0.85, diffuseColor.a)); if (diffuseColor.a > 0.9) discard; diffuseColor.a = smoothstep(0.12, 0.62, diffuseColor.a);`;
    const poils = (g, map, options, plus, teinte) => {
      ajouter(g, matiere({ map, side: DoubleSide, alphaTest: 0.5, ...options }, { teinte, relief: plus }), { ombre: options.ombre ?? true });
      ajouter(g, matiere({ map, side: DoubleSide, transparent: true, depthWrite: false, alphaTest: 0.02, ...options, envMapIntensity: 0, specularIntensity: 0 }, { teinte: teinte + pointes, relief: plus }), { ordre: 2, ombre: false });
    };
    const tb = femme ? "vec3(1.0, 0.92, 0.85)" : "vec3(0.62, 0.52, 0.45)";
    { const g = geo(P.sourcils), t = tex(im.sourcils); ajouter(g, matiere({ map: t, transparent: true, depthWrite: false, roughness: 0.9, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: -2 }, { teinte: `diffuseColor.rgb = ${femme ? "vec3(0.055, 0.032, 0.02)" : "vec3(0.028, 0.018, 0.012)"}; diffuseColor.a *= ${femme ? "0.75" : "0.85"};` }), { ordre: 1, ombre: false }); }
    { const g = geo(P.cils), t = tex(im.cils); ajouter(g, matiere({ map: t, transparent: true, depthWrite: false, roughness: 0.8, side: DoubleSide }, { teinte: `diffuseColor.rgb = vec3(0.012, 0.009, 0.008); diffuseColor.a *= ${femme ? "0.95" : "0.6"};` }), { ordre: 3, ombre: false }); }
    poils(geo(P.cheveux), tex(im.cheveux), { roughness: 0.62, envMapIntensity: 0.45, specularIntensity: 0.28 }, "", `diffuseColor.rgb *= ${tb}; if (uGris > 0.5) diffuseColor.rgb = vec3(dot(diffuseColor.rgb, vec3(0.33)));`);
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
    for (const x of ["l", "r"]) if (regard && NO["eye_" + x] != null) { const [a, b, z] = e.yeux[x === "l" ? 0 : 1], o = new Vector3(a, b, z), v = regard.regard.value;
      mettre("eye_" + x, DT.clone().multiply(pivot(o, Y, -v.x)).multiply(pivot(o, Z, v.y + 0.05))); }

    for (const c of ["d", "g"]) {
      const k = sq.cotes[c], r = R.cotes[c], n = r.n, f = serre[c] ?? 0.35, tient = k.mode === "barre" || k.mode === "haltere";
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
      // Omoplate : quand le bras monte, l'épaule monte avec lui et se rapproche du cou
      const S0 = A[n("upperarm")].clone().applyMatrix4(DC), cl = A[n("clavicle")].clone().applyMatrix4(DC), monte = borne((unit(k.coude.clone().sub(S0)).dot(sq.uC) + 0.15) / 1.15);
      const DK = delta(balance(unit(S0.clone().sub(cl)), unit(S0.clone().addScaledVector(sq.uC, 0.06 * monte).sub(cl))).multiply(qC), A[n("clavicle")], cl);
      mettre(n("clavicle"), DK);
      const S = A[n("upperarm")].clone().applyMatrix4(DK);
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
    detruire() { detruit = true; for (const j of jetables) j.dispose(); },
  };

}
