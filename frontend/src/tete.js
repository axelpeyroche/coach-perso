// Regard du mannequin 3D : clignements et petits mouvements des yeux, au hasard et en temps réel.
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
