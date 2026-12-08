// Musique de fond du récap de l'année : une boucle légère à 116 à la minute, fabriquée sur place
// (WebAudio), sans fichier à télécharger. Quatre accords, une basse, un arpège, un peu de rythme.
const T = 60 / 116 / 2;   // une croche
const ACCORDS = [[60, 64, 67, 72], [59, 62, 67, 71], [57, 60, 64, 69], [57, 60, 65, 69]];
const BASSES = [36, 43, 45, 41];
const ARPEGE = [0, 1, 2, 3, 2, 1, 2, 3];
const frequence = (m) => 440 * 2 ** ((m - 69) / 12);

export function creerMusique() {
  let ctx = null, sortie = null, bruit = null, horloge = null, pas = 0, prochain = 0;

  function note(m, t, d, type, v) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type;
    o.frequency.value = frequence(m);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(v, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    o.connect(g).connect(sortie);
    o.start(t);
    o.stop(t + d + 0.05);
  }
  function coup(t) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.setValueAtTime(130, t);
    o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
    g.gain.setValueAtTime(0.5, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
    o.connect(g).connect(sortie);
    o.start(t);
    o.stop(t + 0.25);
  }
  function souffle(t, freq, v, d) {
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = bruit;
    f.type = freq > 5000 ? "highpass" : "bandpass";
    f.frequency.value = freq;
    g.gain.setValueAtTime(v, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    s.connect(f).connect(g).connect(sortie);
    s.start(t);
    s.stop(t + d + 0.02);
  }
  function planifier() {
    while (prochain < ctx.currentTime + 0.15) {
      const k = pas % 8, m = Math.floor(pas / 8) % 4, a = ACCORDS[m], haut = Math.floor(pas / 32) % 2;
      if (k % 4 === 0) coup(prochain);
      if (k % 2 === 1) souffle(prochain, 8000, 0.05, 0.05);
      if (k === 2 || k === 6) souffle(prochain, 1800, 0.1, 0.12);
      if (k === 0) {
        note(BASSES[m], prochain, T * 3.5, "sine", 0.22);
        for (let q = 0; q < 3; q++) note(a[q], prochain, T * 7.8, "triangle", 0.03);
      }
      if (k === 5) note(BASSES[m] + 12, prochain, T * 1.5, "sine", 0.16);
      note(a[ARPEGE[k]] + (haut ? 12 : 0), prochain, 0.24, "triangle", 0.085);
      pas++;
      prochain += T;
    }
  }

  return {
    get active() { return horloge != null; },
    // À appeler depuis un geste (clic) : les navigateurs ne laissent pas démarrer le son autrement
    jouer() {
      if (horloge != null) return true;
      try {
        if (!ctx) {
          const Ctx = window.AudioContext || window.webkitAudioContext;
          if (!Ctx) return false;
          ctx = new Ctx();
          sortie = ctx.createGain();
          sortie.gain.value = 0.5;
          sortie.connect(ctx.destination);
          bruit = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.3), ctx.sampleRate);
          const d = bruit.getChannelData(0);
          for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
        }
        ctx.resume();
        prochain = ctx.currentTime + 0.08;
        horloge = setInterval(planifier, 30);
        return true;
      } catch {
        return false;
      }
    },
    couper() {
      if (horloge != null) clearInterval(horloge);
      horloge = null;
      ctx?.suspend?.();
    },
    fermer() {
      if (horloge != null) clearInterval(horloge);
      horloge = null;
      ctx?.close?.().catch(() => {});
      ctx = null;
    },
  };
}
