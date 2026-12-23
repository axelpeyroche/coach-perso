// Tête du mannequin : regard vivant (paupières, clignements, petits mouvements des yeux), sourcils, cils et vraie chevelure.
// Tout est décrit dans la pose de repos : visage vers +x, droite du corps vers +z. Les données viennent de public/modeles (voir preparer dans corps.js).
import {
  AddEquation, BufferAttribute, BufferGeometry, Color, CustomBlending, DoubleSide, Float32BufferAttribute, Group, InstancedBufferAttribute, InstancedBufferGeometry,
  Mesh, MeshStandardMaterial, OneFactor, Quaternion, TorusGeometry, Vector3, ZeroFactor,
} from "three";

const f = (x) => (Number.isInteger(x) ? `${x}.0` : String(x));
const poly = (p, s) => `(${f(p[0])}+${s}*(${f(p[1])}+${s}*(${f(p[2])}+${s}*${f(p[3])})))`;
const REPOS_PAUPIERE = { homme: 0.085, femme: 0.045 };   // paupière au repos : elle couvre le haut de l'iris (radians)

export const CHEVEUX = { homme: { racine: 0x0d0906, pointe: 0x38261b }, femme: { racine: 0x150c08, pointe: 0x4a2e1f } };
const GRIS = { racine: 0x1d1c1e, pointe: 0x4b494d };

// Bouche et sourcils peints sur la peau : [hauteur de la ligne des lèvres, demi-largeur, haut, bas], [début, fin, hauteurs]
const TRAITS = {
  homme: { bouche: [1.6245, 0.0285, 0.0085, 0.0118, 0.0027, 0.0012], levres: "vec3(0.86, 0.62, 0.58)", sourcil: [0.0115, 0.0545, 1.7095, 1.7155, 1.7115, 0.0042], force: 0.5 },
  femme: { bouche: [1.5848, 0.0300, 0.0098, 0.0145, 0.0046, 0.0], levres: "vec3(0.90, 0.50, 0.50)", sourcil: [0.0125, 0.0540, 1.6675, 1.6738, 1.6690, 0.0030], force: 0.42 },
};

// À ajouter en tête du fragment de la peau
export function glslTete(M, femme) {
  const { haut, bas } = M.e.paupieres, t = TRAITS[femme ? "femme" : "homme"], [y0, l, h, b, le, cr] = t.bouche, [z0, z1, a0, a1, a2, ep] = t.sourcil, oe = M.e.yeux.find((y) => y.c[2] > 0), repos = REPOS_PAUPIERE[femme ? "femme" : "homme"];
  return `
    uniform float uClin; uniform vec2 uRegard; uniform vec3 uRacine; float gPaup, gBouche;
    float bruit1(float x) { float i = floor(x), u = fract(x); u = u * u * (3.0 - 2.0 * u); return mix(fract(sin(i * 127.1) * 43758.5), fract(sin((i + 1.0) * 127.1) * 43758.5), u); }
    // Traits du visage peints sur la peau
    vec3 visage(vec3 chair, vec3 p) {
      gBouche = 0.0;
      if (p.y < 1.5 || p.x < 0.0) return chair;
      float az = abs(p.z), u = az / ${f(l)}, v = p.y - ${f(y0)}, arc = max(0.0, 1.0 - u * u);
      float haut = ${f(h)} * arc * (1.0 - 0.18 * smoothstep(0.006, 0.0, az)), bas = ${f(b)} * arc;
      float levre = smoothstep(0.0, 0.0022, v > 0.0 ? haut - v : bas + v) * step(0.065, p.x);
      chair = mix(chair, chair * ${t.levres}, levre * 0.85);
      // Creux entre les lèvres : le dessous de la lèvre du haut reste dans l'ombre
      gBouche = smoothstep(${f(le)}, ${f(le * 0.35)}, v) * smoothstep(-0.0022, -0.0006, v + ${f(cr)} * smoothstep(0.010, 0.0, az)) * smoothstep(1.0, 0.82, u) * step(0.065, p.x);
      chair *= mix(vec3(1.0), vec3(0.36, 0.22, 0.20), gBouche);
      // Bord des paupières, plus sombre et un peu rosé au contact de l'œil
      chair *= mix(vec3(0.72, 0.61, 0.58), vec3(1.0), smoothstep(${f(+(oe.r * 1.02).toFixed(5))}, ${f(+(oe.r * 1.24).toFixed(5))}, length(vec3(p.xy, az) - vec3(${oe.c.map((x) => f(Math.abs(x))).join(", ")}))));
      float t = clamp((az - ${f(z0)}) / ${f(z1 - z0)}, 0.0, 1.0);
      float ya = mix(mix(${f(a0)}, ${f(a1)}, smoothstep(0.0, 0.62, t)), ${f(a2)}, smoothstep(0.55, 1.0, t));
      float sourcil = smoothstep(${f(ep)}, 0.0006, abs(p.y - ya)) * smoothstep(${f(z0 - 0.002)}, ${f(z0 + 0.007)}, az) * smoothstep(${f(z1 + 0.002)}, ${f(z1 - 0.012)}, az);
      chair = mix(chair, uRacine * 1.6, sourcil * ${f(t.force)});
      ${femme ? "chair *= mix(vec3(1.0), vec3(1.04, 0.90, 0.88), smoothstep(0.022, 0.0, length(vec2(az - 0.045, (p.y - 1.622) * 1.2))) * 0.8);" : `
      float barbe = smoothstep(1.652, 1.628, p.y + 0.25 * max(0.0, 0.05 - p.x)) * smoothstep(1.55, 1.585, p.y) * smoothstep(0.015, 0.05, p.x) * (1.0 - levre);
      barbe = max(barbe, smoothstep(0.004, 0.0, abs(p.y - 1.6385)) * smoothstep(0.026, 0.016, az) * step(0.08, p.x));
      chair = mix(chair, chair * vec3(0.72, 0.74, 0.78), barbe * (0.35 + 0.35 * alea(p * 1500.0)));`}
      return chair;
    }
    // Œil : globe, iris, pupille, et la paupière qui glisse dessus
    vec3 regarder(vec3 d, float cote, vec3 chair, vec3 fonce, vec3 clair, vec3 blanc) {
      float s = clamp(d.z * cote, -0.9, 0.9), a = atan(d.y, d.x), h = ${poly(haut, "s")}, b = ${poly(bas, "s")};
      float bord = mix(h - ${f(repos)}, b + 0.02, uClin);
      vec3 r = normalize(vec3(1.0, uRegard.y, uRegard.x)), g1 = normalize(cross(vec3(0.0, 1.0, 0.0), r)), g2 = cross(r, g1);
      float t = acos(clamp(dot(d, r), -1.0, 1.0)), an = atan(dot(d, g2), dot(d, g1)), q = t / 0.425;
      float fibre = 0.55 * bruit1(an * 11.0 + 40.0) + 0.45 * bruit1(an * 27.0 + 90.0 + q * 2.0);
      vec3 iris = mix(clair, fonce, smoothstep(0.35, 0.95, q + 0.35 * (fibre - 0.5))) * (0.65 + 0.7 * fibre);
      iris *= 1.0 - 0.75 * smoothstep(0.80, 1.0, q);
      iris = mix(vec3(0.006), iris, smoothstep(0.36, 0.44, q));
      vec3 oeil = blanc * mix(vec3(1.0), vec3(0.88, 0.62, 0.56), smoothstep(0.5, 0.85, abs(s)) * 0.8);
      oeil = mix(iris, oeil, smoothstep(0.93, 1.06, q));
      // Ombre portée de la paupière et des cils, creux des coins
      oeil *= mix(0.30, 1.0, smoothstep(0.0, 0.24, bord - a)) * mix(0.62, 1.0, smoothstep(-0.02, 0.10, a - b)) * (1.0 - 0.45 * smoothstep(0.62, 0.88, abs(s)));
      gPaup = smoothstep(-0.012, 0.012, a - bord);
      vec3 pli = chair * vec3(0.93, 0.84, 0.82) * mix(0.72, 1.0, smoothstep(0.0, 0.22, a - bord));
      vec3 c = mix(oeil, pli, gPaup);
      // Ligne des cils au bord de la paupière
      return mix(c, uRacine * 0.5, smoothstep(0.045, 0.012, abs(a - bord)) * ${femme ? "0.92" : "0.68"});
    }`;
}
// Reflet de la cornée : c'est lui qui rend le regard vivant
export const GLSL_REFLET = `totalEmissiveRadiance += vec3(0.75) * gOeil * (1.0 - gPaup) * (smoothstep(0.984, 0.993, dot(normal, normalize(vec3(-0.30, 0.42, 0.86)))));`;

// --- Regard : clignements et petits mouvements des yeux ---
export function creerRegard() {
  const clin = { value: 0 }, regard = { value: { x: 0, y: -0.07 } };
  const calme = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const alea = (a, b) => a + Math.random() * (b - a);
  let attente = alea(0.8, 2.5), t = -1, force = null, encore = false, saut = 1, but = [0, -0.07];
  return {
    clin, regard,
    forcer: (x) => { force = x; clin.value = x ?? 0; },
    vivre(dt) {
      if (force != null || calme) return;
      saut -= dt;
      if (saut < 0) { saut = alea(0.7, 2.8); but = Math.random() < 0.45 ? [0, -0.07] : [alea(-0.11, 0.11), alea(-0.12, -0.02)]; }
      const k = Math.min(1, dt * 28);
      regard.value.x += (but[0] - regard.value.x) * k;
      regard.value.y += (but[1] - regard.value.y) * k;
      if (t < 0) {
        attente -= dt;
        if (attente > 0) return;
        t = 0;
      }
      t += dt;
      // Fermeture vive, très court arrêt, réouverture plus douce
      const F = 0.085, A = 0.04, O = 0.19;
      if (t < F) clin.value = 1 - (1 - t / F) ** 2;
      else if (t < F + A) clin.value = 1;
      else if (t < F + A + O) { const x = (t - F - A) / O; clin.value = 1 - x * x * (3 - 2 * x); }
      else {
        clin.value = 0; t = -1;
        encore = !encore && Math.random() < 0.15;       // parfois deux de suite
        attente = encore ? 0.12 : alea(2.4, 6);
      }
    },
  };
}

// --- Chevelure et poils ---
const COUCHES = { homme: 22, femme: 14 };
const BRUIT = `
  float hh(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
  float b1(float x, float m) { float i = floor(x), u = fract(x); u = u * u * (3.0 - 2.0 * u); return mix(fract(sin(mod(i, m) * 91.7) * 43758.5), fract(sin(mod(i + 1.0, m) * 91.7) * 43758.5), u); }
  float b3(vec3 p) { vec3 i = floor(p), u = fract(p); u = u * u * (3.0 - 2.0 * u); vec2 o = vec2(0.0, 1.0);
    return mix(mix(mix(hh(i), hh(i + o.yxx), u.x), mix(hh(i + o.xyx), hh(i + o.yyx), u.x), u.y), mix(mix(hh(i + o.xxy), hh(i + o.yxy), u.x), mix(hh(i + o.xyy), hh(i + o.yyy), u.x), u.y), u.z); }`;

function cuirChevelu(M, n) {
  const [NA, NR] = M.e.cuir, src = M.cuir, T = 2 * (NA - 1), pos = [], nor = [], vers = [], info = [], tri = [];
  for (let i = 0; i <= T; i++) {
    const m = i < NA ? i : T - i, s = i < NA ? 1 : -1;
    for (let j = 0; j < NR; j++) {
      const o = 11 * (m * NR + j);
      pos.push(src[o], src[o + 1], s * src[o + 2]); nor.push(src[o + 3], src[o + 4], s * src[o + 5]);
      vers.push(src[o + 6], src[o + 7], s * src[o + 8]); info.push(src[o + 9], src[o + 10]);
      if (i < T && j < NR - 1) { const a = i * NR + j, b = a + NR; tri.push(a, b, a + 1, b, b + 1, a + 1); }
    }
  }
  const g = new InstancedBufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(pos, 3)); g.setAttribute("normal", new Float32BufferAttribute(nor, 3));
  g.setAttribute("vers", new Float32BufferAttribute(vers, 3)); g.setAttribute("info", new Float32BufferAttribute(info, 2));
  g.setAttribute("couche", new InstancedBufferAttribute(new Float32Array(Array.from({ length: n }, (_, i) => i / (n - 1))), 1));
  g.setIndex(tri); g.instanceCount = n;
  return g;
}

// Chignon : une boule un peu aplatie, dont les mèches s'enroulent
function chignon(axe, r) {
  const N = 72, K = 40, pos = [], uv = [], tri = [], q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), axe);
  for (let i = 0; i <= K; i++) for (let j = 0; j <= N; j++) {
    const th = (i / K) * Math.PI, ph = (j / N) * 2 * Math.PI, tour = 3 * ph + 5.2 * th;
    const m = Math.abs(Math.sin(tour / 2)) ** 0.7, R = r * (0.90 + 0.13 * m * Math.sin(th) ** 0.6 + 0.03 * Math.sin(2 * ph + 1));
    pos.push(...new Vector3(Math.sin(th) * Math.cos(ph) * R, Math.cos(th) * R * 0.80, Math.sin(th) * Math.sin(ph) * R).applyQuaternion(q).toArray());
    uv.push(tour, th);
    if (i < K && j < N) { const a = i * (N + 1) + j, b = a + N + 1; tri.push(a, a + 1, b, b, a + 1, b + 1); }
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(pos, 3)); g.setAttribute("meche", new Float32BufferAttribute(uv, 2));
  g.setIndex(tri); g.computeVertexNormals();
  // Normales continues à la jointure
  const n = g.attributes.normal;
  for (let i = 0; i <= K; i++) {
    const a = i * (N + 1), b = a + N, v = new Vector3(n.getX(a) + n.getX(b), n.getY(a) + n.getY(b), n.getZ(a) + n.getZ(b)).normalize();
    n.setXYZ(a, v.x, v.y, v.z); n.setXYZ(b, v.x, v.y, v.z);
  }
  return g;
}

function poils(M) {
  const n = M.poils.length / 8, pos = [], nor = [], info = [], tri = [];
  for (const s of [1, -1]) for (let i = 0; i < n; i++) {
    const o = 8 * i, p = M.poils;
    pos.push(p[o], p[o + 1], s * p[o + 2]); nor.push(p[o + 3], p[o + 4], s * p[o + 5]); info.push(p[o + 6], p[o + 7]);
    if (i % 5 === 0) { const a = pos.length / 3 - 1; tri.push(a, a + 1, a + 2, a + 1, a + 3, a + 2, a + 2, a + 3, a + 4); }
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(pos, 3)); g.setAttribute("normal", new Float32BufferAttribute(nor, 3));
  g.setAttribute("info", new BufferAttribute(new Float32Array(info), 2)); g.setIndex(tri);
  return g;
}

// Tout ce qui se pose sur la tête ; `matrix` suit l'os de la tête
export function creerCoiffe(M, femme, { gris = false, clin, accent }) {
  const groupe = new Group(), jetables = [], teinte = gris ? GRIS : CHEVEUX[femme ? "femme" : "homme"], n = COUCHES[femme ? "femme" : "homme"];
  groupe.matrixAutoUpdate = false;
  const C = new Vector3(...M.e.centre), axe = new Vector3(-0.47, 0.88, 0).normalize();
  const commun = { uRacine: { value: new Color(teinte.racine) }, uPointe: { value: new Color(teinte.pointe) }, uClin: clin, uC: { value: C }, uAxe: { value: axe } };
  const matiere = (options, { sommet, tetes, tetef = "", fragment, normale = "" }) => {
    const m = new MeshStandardMaterial(options);
    m.customProgramCacheKey = () => sommet + fragment + normale;
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, commun);
      sh.vertexShader = sh.vertexShader.replace("#include <common>", `#include <common>\n${tetes}`).replace("#include <begin_vertex>", `#include <begin_vertex>\n${sommet}`);
      sh.fragmentShader = sh.fragmentShader.replace("#include <common>", `#include <common>\nuniform vec3 uRacine, uPointe, uC, uAxe;\n${BRUIT}\n${tetef}`)
        .replace("#include <color_fragment>", `#include <color_fragment>\n${fragment}`).replace("#include <normal_fragment_maps>", normale);
    };
    jetables.push(m);
    return m;
  };
  const poser = (g, m, ombre = false) => { const o = new Mesh(g, m); o.frustumCulled = false; o.receiveShadow = true; o.castShadow = ombre; jetables.push(g); groupe.add(o); return o; };

  // Mèches : la même surface répétée en couches de plus en plus hautes, chaque cheveu y laisse sa section
  const varyings = "varying vec3 vRacine, vBrin; varying vec2 vInfo; varying float vH;";
  poser(cuirChevelu(M, n), matiere(
    { roughness: femme ? 0.58 : 0.72, alphaToCoverage: true, blending: CustomBlending, blendEquation: AddEquation, blendSrc: OneFactor, blendDst: ZeroFactor, blendSrcAlpha: OneFactor, blendDstAlpha: OneFactor },
    {
      tetes: `attribute vec3 vers; attribute vec2 info; attribute float couche;\n${varyings}`,
      sommet: `vRacine = position; vInfo = info; vH = couche;
        ${femme ? "vec3 couche3 = vers;" : `vec3 couche3 = normalize(vers + 0.18 * vec3(sin(position.z * 150.0 + position.x * 60.0), 0.0, sin(position.x * 130.0 + position.z * 40.0 + 1.3)));`}
        vBrin = normalize(normalMatrix * couche3);
        // Les cheveux naissent courts : pas de marche au bord du front
        float pousse = info.y * mix(${femme ? "0.12" : "0.40"}, 1.0, smoothstep(0.0, 0.020, info.x));
        transformed += normal * (0.0012 + pousse * couche * ${femme ? "1.0" : "0.72"}) + couche3 * pousse * couche * couche * ${femme ? "0.0" : "0.55"};`,
      tetef: varyings,
      fragment: femme ? `
        vec3 w = normalize(vRacine - uC), e1 = vec3(0.0, 0.0, 1.0), e2 = cross(uAxe, e1);
        float ph = atan(dot(w, e2), dot(w, e1)) / 6.2831853 + 0.5, pol = acos(clamp(dot(w, uAxe), -1.0, 1.0));
        float m1 = b1(ph * 90.0, 90.0), m2 = b1(ph * 310.0 + pol * 3.0, 310.0), m3 = b1(ph * 900.0, 900.0);
        float mesure = 0.40 * m1 + 0.35 * m2 + 0.25 * m3;
        float seuil = 0.30 + 0.85 * mesure;
        float net = max(0.03, fwidth(mesure));
        float a = vH < 0.01 ? 1.0 : smoothstep(vH - net, vH + net, seuil);
        a *= smoothstep(0.0, 0.017, vInfo.x + 0.012 * (0.35 * m2 + 0.65 * m3 + b1(ph * 2100.0, 2100.0) - 1.0) + 0.004 * (b1(ph * 40.0, 40.0) - 0.7));
        if (a < 0.06) discard;
        diffuseColor.rgb = mix(uRacine, uPointe, clamp(0.10 + 0.55 * vH + 0.75 * (mesure - 0.35), 0.0, 1.0)) * (0.75 + 0.5 * m3);
        diffuseColor.a = a;` : `
        // Dessus : mèches couchées vers l'avant ; côtés et nuque : cheveux ras, en dégradé
        float dessus = smoothstep(0.0095, 0.0130, vInfo.y);
        vec3 p = vRacine + 0.0035 * vec3(sin(vRacine.z * 95.0 + 1.0), 0.0, sin(vRacine.x * 80.0));
        vec3 h1 = vec3(p.x * 0.90 + p.z * 0.42, p.z * 0.90 - p.x * 0.42, p.y), h2 = vec3(p.y * 0.94 + p.x * 0.34, p.x * 0.94 - p.y * 0.34, p.z);
        float touffe = b3(h1 * vec3(55.0, 170.0, 60.0)), m2 = b3(h1 * vec3(90.0, 620.0, 260.0) + 9.0), m3 = b3(h1 * vec3(130.0, 1050.0, 500.0) + 31.0);
        float ras = 0.55 * b3(h2 * vec3(260.0, 1100.0, 1100.0)) + 0.45 * b3(h2 * vec3(500.0, 2100.0, 2100.0) + 17.0);
        float mesure = mix(ras, 0.42 * touffe + 0.33 * m2 + 0.25 * m3, dessus), al = mix(ras, m3, dessus);
        float seuil = mix(0.10 + 1.0 * ras, 0.12 + 1.15 * mesure, dessus), net = clamp(fwidth(mesure), 0.04, 0.25);
        float a = vH < 0.01 ? 1.0 : smoothstep(vH - net, vH + net, seuil);
        float grain = hh(floor(vRacine * 2600.0)), large = mix(0.018, 0.009, max(dessus, smoothstep(0.02, 0.06, vRacine.x)));
        float fondu = smoothstep(0.0, large, vInfo.x + 0.004 * (al - 0.5));
        a *= clamp(fondu * 1.05 + (grain - 0.5) * 0.5 * (1.0 - fondu) * smoothstep(0.0, 0.2, fondu), 0.0, 1.0);
        if (a < 0.06) discard;
        diffuseColor.rgb = mix(uRacine, uPointe, clamp(0.08 + 0.45 * vH * dessus + 0.95 * (mesure - 0.35), 0.0, 1.0)) * (0.7 + 0.6 * al);
        diffuseColor.a = a;`,
      normale: femme ? "normal = normalize(normal + cross(normal, vBrin) * (m2 + m3 - 1.0) * 0.75);" : "normal = normalize(normal + vBrin * 0.15 + 1.1 * cross(normal, vBrin) * (mesure - 0.5));",
    }));

  if (femme) {
    const centre = C.clone().addScaledVector(axe, 0.122), g = chignon(axe, 0.036);
    const b = poser(g, matiere({ roughness: 0.55 }, {
      tetes: "attribute vec2 meche; varying vec2 vM; varying vec3 vT;", sommet: "vM = meche; vT = normalize(normalMatrix * cross(normal, uAxeV));".replace("uAxeV", `vec3(${axe.toArray().map(f).join(",")})`), tetef: "varying vec2 vM; varying vec3 vT;",
      fragment: `float cr = abs(sin(vM.x * 0.5)), m = b1(vM.x * 9.0 + 200.0, 1e4), mm = b1(vM.x * 31.0 + 700.0, 1e4);
        diffuseColor.rgb = mix(uRacine, uPointe, clamp(0.05 + 0.5 * cr + 0.7 * (0.5 * m + 0.5 * mm - 0.4), 0.0, 1.0)) * mix(0.45, 1.0, smoothstep(0.0, 0.35, cr));`,
      normale: "normal = normalize(normal + vT * (m + mm - 1.0) * 0.6);",
    }), true);
    b.position.copy(centre);
    const t = new TorusGeometry(0.021, 0.0055, 10, 40), mt = new MeshStandardMaterial({ color: gris ? 0x55535a : accent, roughness: 0.8 }), el = poser(t, mt);
    jetables.push(mt);
    el.position.copy(C).addScaledVector(axe, 0.099);
    el.quaternion.setFromUnitVectors(new Vector3(0, 0, 1), axe);
  }

  // Sourcils et cils : les cils du haut tournent avec la paupière
  const yeux = M.e.yeux.map((y) => `vec2(${f(y.c[0])}, ${f(y.c[1])})`);
  poser(poils(M), matiere({ roughness: 1, envMapIntensity: 0.4, side: DoubleSide }, {
    tetes: "attribute vec2 info; uniform float uClin; varying float vCil;",
    sommet: `vCil = info.y;
      if (info.x > 0.0) {
        vec2 o = position.z < 0.0 ? ${yeux[0]} : ${yeux[1]}, d = transformed.xy - o;
        float an = -mix(${f(REPOS_PAUPIERE[femme ? "femme" : "homme"])}, info.x - 0.02, uClin), c = cos(an), s = sin(an);
        transformed.xy = o + vec2(c * d.x - s * d.y, s * d.x + c * d.y);
      }`,
    tetef: "varying float vCil;",
    fragment: "diffuseColor.rgb = mix(mix(uRacine, uPointe, 0.55) * vec3(1.15, 1.0, 0.72), uRacine * 0.45, vCil);", normale: "normal = normalize(mix(normal, vec3(0.0, 0.0, 1.0), 0.6));",
  }));
  return { groupe, detruire: () => { for (const j of jetables) j.dispose(); } };
}
