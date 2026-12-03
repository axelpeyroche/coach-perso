// Contrôle des animations 3D : le squelette calculé par mannequin.js ne doit traverser ni le décor
// (barres, poteaux, caisses, chaises, haltères) ni le sol, ni lui-même, et mains et pieds doivent
// atteindre la position demandée.
// Usage : node scripts/verifier_animations.mjs animations.json   ({nom: animation})
import { readFileSync } from "node:fs";
import { Vector3 } from "three";
import { preparer, poseA, squelette, BRAS, AVANT_BRAS, CUISSE, TIBIA } from "../src/mannequin.js";

const v3 = (a) => new Vector3(a[0], a[1], a[2]);
const TOL = 0.025; // pénétration tolérée (m) : la peau s'écrase un peu
const COTE = { g: "gauche", d: "droite" };

// Distance entre deux segments [p1,q1] et [p2,q2]
function distSeg(p1, q1, p2, q2) {
  const d1 = q1.clone().sub(p1), d2 = q2.clone().sub(p2), r = p1.clone().sub(p2);
  const a = d1.dot(d1), e = d2.dot(d2), f = d2.dot(r);
  let s, t;
  if (a < 1e-9 && e < 1e-9) return p1.distanceTo(p2);
  if (a < 1e-9) { s = 0; t = Math.min(1, Math.max(0, f / e)); }
  else {
    const c = d1.dot(r);
    if (e < 1e-9) { t = 0; s = Math.min(1, Math.max(0, -c / a)); }
    else {
      const b = d1.dot(d2), den = a * e - b * b;
      s = den > 1e-9 ? Math.min(1, Math.max(0, (b * f - c * e) / den)) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = Math.min(1, Math.max(0, -c / a)); }
      else if (t > 1) { t = 1; s = Math.min(1, Math.max(0, (b - c) / a)); }
    }
  }
  return p1.clone().addScaledVector(d1, s).distanceTo(p2.clone().addScaledVector(d2, t));
}

// Distance signée segment – boîte alignée (négative à l'intérieur), échantillonnée
function distBoite(p, q, c, t) {
  let m = Infinity;
  for (let i = 0; i <= 20; i++) {
    const x = p.clone().lerp(q, i / 20);
    const ex = Math.abs(x.x - c.x) - t.x / 2, ey = Math.abs(x.y - c.y) - t.y / 2, ez = Math.abs(x.z - c.z) - t.z / 2;
    const dans = Math.max(ex, ey, ez);
    m = Math.min(m, dans < 0 ? dans : Math.hypot(Math.max(ex, 0), Math.max(ey, 0), Math.max(ez, 0)));
  }
  return m;
}

// Morceaux du corps : capsules [nom, a, b, rayon]
function morceaux(sq) {
  const tete = sq.E.clone().addScaledVector(sq.t, 0.17);
  const r = [["buste", sq.B.clone().addScaledVector(sq.u, 0.08), sq.E.clone().addScaledVector(sq.u, -0.04), 0.11],
             ["tête", tete, tete, 0.1]];
  for (const c of ["g", "d"]) {
    const k = sq.cotes[c];
    r.push([`bras ${COTE[c]}`, k.S, k.coude, 0.045],
           [`avant-bras ${COTE[c]}`, k.coude, k.coude.clone().lerp(k.W, 0.75), 0.035],
           [`cuisse ${COTE[c]}`, k.H.clone().lerp(k.K, 0.15), k.K, 0.065],
           [`tibia ${COTE[c]}`, k.K, k.A, 0.045]);
  }
  return r;
}

function obstacles(anim) {
  const o = [];
  for (const d of anim.decor ?? []) {
    if (d.type === "barre") {
      o.push({ nom: "la barre", seg: [v3(d.a), v3(d.b)], r: 0.016 });
      if (d.poteaux !== false) for (const e of [d.a, d.b]) o.push({ nom: "un poteau", seg: [v3([e[0], 0, e[2]]), v3(e)], r: 0.022 });
    } else if (d.type === "boite") o.push({ nom: "la caisse", boite: [v3(d.c), v3(d.t)] });
    else if (d.type === "chaise") {
      const [x, , z] = d.c, dos = v3(d.dossier ?? [-1, 0, 0]).setY(0).normalize();
      const cote = new Vector3().crossVectors(new Vector3(0, 1, 0), dos);
      o.push({ nom: "l'assise", assise: true, boite: [v3([x, 0.43, z]), v3([0.42, 0.04, 0.42])] });
      for (const b of [-1, 1]) {
        const m = dos.clone().multiplyScalar(0.19).addScaledVector(cote, 0.18 * b);
        o.push({ nom: "le dossier", seg: [v3([x + m.x, 0.45, z + m.z]), v3([x + m.x, 0.88, z + m.z])], r: 0.014 });
      }
      const c = v3([x + dos.x * 0.19, 0.78, z + dos.z * 0.19]);
      o.push({ nom: "le dossier", seg: [c.clone().addScaledVector(cote, -0.2), c.clone().addScaledVector(cote, 0.2)], r: 0.03 });
    }
  }
  return o;
}

export function verifier(anim) {
  const prep = preparer(anim), obs = obstacles(anim), pb = new Map();
  const noter = (quoi, ecart, t, libelle) => {
    const x = pb.get(quoi);
    if (!x || ecart > x.ecart) pb.set(quoi, { ecart, t, libelle });
  };
  const N = Math.max(60, Math.round(prep.total * 30));
  const halteres = (anim.decor ?? []).filter((d) => d.type === "haltere" && d.main);
  for (let i = 0; i < N; i++) {
    const t = (i / N) * prep.total;
    const { pose, libelle } = poseA(prep, t), sq = squelette(pose), mx = morceaux(sq);
    for (const c of ["g", "d"]) {
      const k = sq.cotes[c];
      // Portée : main ou pied qui n'atteint pas la position demandée
      if (pose["m" + c]) {
        const e = v3(pose["m" + c]).distanceTo(k.S) - (BRAS + AVANT_BRAS);
        if (e > 0.02) noter(`main ${COTE[c]} hors de portée`, e, t, libelle);
      }
      if (pose["p" + c]) {
        const e = v3(pose["p" + c]).distanceTo(k.H) - (CUISSE + TIBIA);
        if (e > 0.02) noter(`pied ${COTE[c]} hors de portée`, e, t, libelle);
      }
      // Genou plié à l'envers : la rotule doit pointer comme l'avant du corps, tournée avec la cuisse
      // (jambe le long du corps → vers l'avant ; jambe tendue devant → vers le haut du buste)
      const axe = k.A.clone().sub(k.H).normalize(), pli = k.K.clone().sub(k.H);
      pli.addScaledVector(axe, -pli.dot(axe));
      const rotule = sq.n.clone().multiplyScalar(-axe.dot(sq.u)).addScaledVector(sq.u, axe.dot(sq.n));
      if (pli.length() > 0.05 && rotule.length() > 0.3 && pli.clone().normalize().dot(rotule.normalize()) < -0.3) noter(`genou ${COTE[c]} plié à l'envers`, pli.length(), t, libelle);
      if (k.W.y < -0.01) noter(`main ${COTE[c]} sous le sol`, -k.W.y, t, libelle);
    }
    // Sol
    for (const [nom, a, b, r] of mx) {
      const e = r - Math.min(a.y, b.y);
      if (e > TOL + 0.01) noter(`${nom} sous le sol`, e, t, libelle);
    }
    // Décor
    for (const o of obs) for (const [nom, a, b, r] of mx) {
      const d = o.seg ? distSeg(a, b, o.seg[0], o.seg[1]) - o.r : distBoite(a, b, o.boite[0], o.boite[1]);
      // assis : fesses et cuisses s'écrasent sur l'assise
      if (r - d > TOL + (o.assise && /cuisse|buste/.test(nom) ? 0.05 : 0)) noter(`${nom} traverse ${o.nom}`, r - d, t, libelle);
    }
    // Haltères : ni dans la tête, ni dans le buste, ni dans les cuisses
    for (const h of halteres) {
      const g = sq.cotes.g, d = sq.cotes.d;
      const prises = h.main === "gd"
        ? [[g.W.clone().add(d.W).multiplyScalar(0.5), d.W.clone().sub(g.W).normalize()]]
        : [[sq.cotes[h.main].W.clone().addScaledVector(sq.cotes[h.main].doigts, 0.05), sq.cotes[h.main].prise]];
      for (const [centre, axe] of prises) for (const s of [-1, 1]) {
        const disque = centre.clone().addScaledVector(axe, 0.085 * s);
        for (const [nom, a, b, r] of mx.filter((m) => /buste|tête|cuisse/.test(m[0]))) {
          const e = r + 0.065 - distSeg(a, b, disque, disque);
          if (e > TOL + 0.02) noter(`haltère dans : ${nom}`, e, t, libelle);
        }
      }
    }
    // Corps contre lui-même : avant-bras ou tibia dans le buste ou la tête, jambes qui se croisent
    const [buste, tete] = mx;
    for (const [nom, a, b, r] of mx.filter((m) => /^avant-bras|^tibia/.test(m[0]))) {
      for (const cible of [buste, tete]) {
        const e = r + cible[3] - distSeg(a, b, cible[1], cible[2]);
        if (e > 0.05) noter(`${nom} dans : ${cible[0]}`, e, t, libelle);
      }
    }
    const m = Object.fromEntries(mx.map((x) => [x[0], x]));
    for (const [x, y] of [["tibia gauche", "tibia droite"], ["cuisse gauche", "cuisse droite"], ["cuisse gauche", "tibia droite"], ["tibia gauche", "cuisse droite"]]) {
      const e = m[x][3] + m[y][3] - distSeg(m[x][1], m[x][2], m[y][1], m[y][2]);
      if (e > 0.04) noter(`${x} et ${y} se traversent`, e, t, libelle);
    }
  }
  return [...pb.entries()].map(([quoi, x]) => ({ quoi, cm: Math.round(x.ecart * 100), t: +x.t.toFixed(2), phase: x.libelle }))
    .sort((a, b) => b.cm - a.cm);
}

if (process.argv[2]) {
  const anims = JSON.parse(readFileSync(process.argv[2], "utf8"));
  let n = 0;
  for (const [nom, anim] of Object.entries(anims)) {
    const r = verifier(anim);
    if (!r.length) { console.log(`✓ ${nom}`); continue; }
    n++;
    console.log(`✗ ${nom}`);
    for (const x of r) console.log(`    ${x.quoi} : ${x.cm} cm à t=${x.t} s (${x.phase})`);
  }
  console.log(`\n${Object.keys(anims).length} animations, ${n} avec un défaut`);
  process.exitCode = n ? 1 : 0;
}
