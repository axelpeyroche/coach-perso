import { useEffect, useRef, useState } from "react";
import {
  ACESFilmicToneMapping, DirectionalLight, Group, HemisphereLight, Object3D, PerspectiveCamera, Scene, WebGLRenderer,
} from "three";
import { creerCorps, REPOS } from "../corps.js";
import { squelette } from "../mannequin.js";

const L = 140, H = 246;

// Le corps 3D de la séance guidée, debout, qui tourne lentement : chaque muscle est teinté selon son niveau (0 à 1).
// On peut le faire tourner du doigt. Sans WebGL, rien ne s'affiche (la liste à côté dit la même chose).
// onPrise(vrai/faux) : prévient quand le doigt tient le corps (le récap suspend alors sa page).
export default function CorpsNiveaux({ niveaux, silhouette = "homme", couleur = 0x5856d6, description, onPrise }) {
  const hote = useRef(null), prise = useRef(onPrise);
  prise.current = onPrise;
  const [absent, setAbsent] = useState(false);
  const cle = JSON.stringify(niveaux);

  useEffect(() => {
    // Une toile neuve à chaque montage : un contexte WebGL libéré ne se reprend pas
    const canvas = document.createElement("canvas");
    canvas.setAttribute("role", "img");
    if (description) canvas.setAttribute("aria-label", description);
    canvas.style.cssText = `display:block;width:${L}px;height:${H}px;touch-action:none;cursor:grab`;
    let rendu;
    try {
      rendu = new WebGLRenderer({ canvas, antialias: true, alpha: true });
    } catch {
      setAbsent(true);
      return undefined;
    }
    rendu.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    rendu.setSize(L, H, false);
    rendu.toneMapping = ACESFilmicToneMapping;
    rendu.setClearColor(0x000000, 0);
    hote.current.prepend(canvas);

    const sc = new Scene(), tour = new Group();
    tour.position.set(0, 0.8, 0);
    sc.add(tour);
    const cam = new PerspectiveCamera(32, L / H, 0.05, 30);
    cam.position.set(0, 0, 3.95); // le chignon de la silhouette femme doit tenir dans le cadre
    tour.add(cam);
    sc.add(new HemisphereLight(0xffffff, 0x26262e, 1.25));
    // Mêmes lumières que la séance guidée, attachées à la caméra : l'éclairage reste le même pendant la rotation
    for (const [teinte, force, x, y, z] of [[0xfff4e8, 3.4, 2.6, 4, 1.8], [0xc9d6ff, 0.7, -2.5, 1.2, 2.5], [0xe6e9ff, 1.3, -2.4, 2.2, -2.6]]) {
      const l = new DirectionalLight(teinte, force), cible = new Object3D();
      l.position.set(x, y, z);
      l.target = cible;
      tour.add(l, cible);
    }
    const corps = creerCorps(JSON.parse(cle), silhouette, { couleur });
    corps.lueur(0.12);
    corps.poser(squelette(REPOS), { d: 0.35, g: 0.35 });
    sc.add(corps.mesh);

    const fixe = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    let angle = fixe ? -1.0 : -2.2, dernier = 0, image = 0, pris = false, glisse = false, gx = 0;
    const boucle = (ts) => {
      const d = dernier ? Math.min(100, ts - dernier) : 0;
      dernier = ts;
      if (!pris && !fixe) angle += d * 0.0008;
      tour.rotation.y = angle;
      corps.vivre(d / 1000);
      rendu.render(sc, cam);
      image = requestAnimationFrame(boucle);
    };
    image = requestAnimationFrame(boucle);

    const appui = (ev) => { pris = true; glisse = false; gx = ev.clientX; canvas.setPointerCapture?.(ev.pointerId); ev.stopPropagation(); prise.current?.(true); };
    const mouvement = (ev) => {
      if (!pris) return;
      const dx = ev.clientX - gx;
      if (Math.abs(dx) > 3) glisse = true;
      if (glisse) { angle -= dx * 0.03; gx = ev.clientX; }
    };
    const lache = (ev) => { pris = false; ev.stopPropagation(); prise.current?.(false); };
    // Un glissement sur le corps ne tourne pas la page du récap
    const clic = (ev) => { if (glisse) { glisse = false; ev.stopPropagation(); } };
    canvas.addEventListener("pointerdown", appui);
    canvas.addEventListener("pointermove", mouvement);
    canvas.addEventListener("pointerup", lache);
    canvas.addEventListener("pointercancel", lache);
    canvas.addEventListener("click", clic);
    return () => {
      cancelAnimationFrame(image);
      if (pris) prise.current?.(false);
      canvas.removeEventListener("pointerdown", appui);
      canvas.removeEventListener("pointermove", mouvement);
      canvas.removeEventListener("pointerup", lache);
      canvas.removeEventListener("pointercancel", lache);
      canvas.removeEventListener("click", clic);
      corps.detruire();
      rendu.dispose();
      rendu.forceContextLoss();
      canvas.remove();
    };
  }, [cle, silhouette, couleur, description]);

  if (absent) return null;
  return (
    <div ref={hote} className="relative flex-none rounded-[14px] overflow-hidden" style={{ width: L, height: H, background: "#17171c" }}>
      <p className="absolute left-0 right-0 bottom-1.5 text-center text-[11px] pointer-events-none" style={{ color: "#9a9aa3" }}>
        Glisse pour tourner
      </p>
    </div>
  );
}
