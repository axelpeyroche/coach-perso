// Sons de la séance guidée : décompte (« trois, deux, un » + mot final) et annonces vocales.
//
// Une seule règle pour le décompte : `programmerDecompte(fin, mot)` reçoit l'instant exact de l'échéance
// affichée à l'écran et joue UN enregistrement assemblé d'avance, qui se termine sur cet instant.
// L'échéance change (repos passé, +15 s, série terminée, séance quittée) : `annulerDecompte` coupe tout.
//
// Tout passe par UN SEUL élément <audio> (WAV générés à la volée). Sur iPhone, c'est la voie la plus fiable
// (catégorie « lecture » comme une vidéo, non coupée par le bouton silencieux) ; Web Audio reste en secours.
// iOS n'autorise un son qu'après un geste : `debloquerSon()` est appelé dans le clic qui lance la séance,
// puis à chaque toucher de l'écran ; le décompte lancé au doigt part directement dans le geste.

const TAUX = 44100;

// WAV mono 16 bits à partir d'échantillons entre -1 et 1
function encoderWav(ech, taux = TAUX) {
  const n = ech.length;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const txt = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  txt(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); txt(8, "WAVE");
  txt(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, taux, true); v.setUint32(28, taux * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  txt(36, "data"); v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i += 1) v.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, ech[i])) * 32767), true);
  return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
}

// Bip : sinus avec attaque et extinction douces
function bip(frequence, duree, volume = 0.9) {
  const n = Math.round(TAUX * duree);
  const ech = new Float32Array(n);
  const attaque = TAUX * 0.005;
  for (let i = 0; i < n; i += 1) {
    const env = Math.min(1, i / attaque) * Math.pow(1 - i / n, 1.5);
    ech[i] = Math.sin((2 * Math.PI * frequence * i) / TAUX) * env * volume;
  }
  return ech;
}

// Voix du décompte (fichiers de public/voix : trois, deux, un, go, repos ; voix d'homme « Henri » générée une fois
// par synthèse neuronale) : silence de tête et de queue coupé, volume poussé au maximum
// pour que le mot tombe pile sur la seconde.
const VOIX = ["trois", "deux", "un", "go", "repos"];
const SONS = { court: [880, 0.18], long: [1320, 0.65] };
const morceaux = {};   // mot → échantillons (à TAUX)
const urls = {};       // décompte → URL du WAV
let lecteur = null;    // l'unique <audio>
let lecteurDebloque = false;
let chargement = null;
let ctx = null;        // Web Audio, en secours
let prog = null;       // décompte programmé : { cle, fin, mot, lance, enCours, minuteries, partiel }

function preparerVoix() {
  if (!chargement) chargement = chargerVoix();
  return chargement;
}

async function chargerVoix() {
  if (typeof Audio === "undefined") return;
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!OAC) return;
  await Promise.all(VOIX.map(async (nom) => {
    try {
      const brut = await (await fetch(`/voix/${nom}.mp3`)).arrayBuffer();
      const tampon = await new Promise((ok, ko) => {
        const p = new OAC(1, 1, TAUX).decodeAudioData(brut, ok, ko);
        if (p?.catch) p.catch(ko);
      });
      const d = tampon.getChannelData(0);
      let debut = 0; while (debut < d.length && Math.abs(d[debut]) < 0.01) debut += 1;
      let fin = d.length - 1; while (fin > debut && Math.abs(d[fin]) < 0.01) fin -= 1;
      debut = Math.max(0, debut - Math.round(tampon.sampleRate * 0.01));
      fin = Math.min(d.length, fin + Math.round(tampon.sampleRate * 0.12));
      const morceau = d.slice(debut, fin);
      let crete = 0; for (const x of morceau) crete = Math.max(crete, Math.abs(x));
      const gain = crete > 0 ? 0.98 / crete : 1;
      for (let i = 0; i < morceau.length; i += 1) morceau[i] *= gain;
      morceaux[nom] = morceau;
    } catch { /* fichier absent : un bip prend la place du mot */ }
  }));
}

// Décompte complet : « trois » à 0 s, « deux » à 1 s, « un » à 2 s, mot final à 3 s.
// Un mot manquant (voix pas encore chargée, « bip ») est remplacé par un bip au même endroit.
function decompte(mot) {
  const ech = new Float32Array(Math.round(TAUX * 4));
  ["trois", "deux", "un", mot].forEach((m, i) => {
    const x = morceaux[m] ?? bip(...(i < 3 ? SONS.court : SONS.long));
    // un mot ne déborde jamais sur la seconde suivante
    ech.set(x.subarray(0, Math.round(TAUX * 0.95)), TAUX * i);
  });
  return ech;
}
function urlDecompte(mot) {
  const cle = `${mot}-${Object.keys(morceaux).length}`;
  if (!urls[cle]) urls[cle] = encoderWav(decompte(mot));
  return urls[cle];
}
// Décompte pris en route (repos de moins de 3 s, minuterie en retard) : on coupe l'enregistrement au lieu de
// déplacer la lecture (iOS l'ignore souvent), et un mot déjà entamé est retiré plutôt que dit à moitié
function urlPartielle(mot, retardMs) {
  const ech = decompte(mot).slice(Math.round((TAUX * retardMs) / 1000));
  const dansLeMot = retardMs % 1000;
  if (dansLeMot > 60) ech.fill(0, 0, Math.min(ech.length, Math.round((TAUX * (1000 - dansLeMot)) / 1000)));
  return encoderWav(ech);
}

function creerLecteur() {
  const voix = preparerVoix();
  if (lecteur || typeof Audio === "undefined") return voix;
  try {
    lecteur = new Audio(urlDecompte("bip"));
    lecteur.preload = "auto";
    lecteur.setAttribute("playsinline", "");
  } catch { lecteur = null; }
  return voix;
}

// À l'ouverture de la séance : voix chargées et décomptes assemblés avant le premier « trois »
export function prechargerSon() {
  Promise.resolve(creerLecteur()).then(() => ["go", "repos", "bip"].forEach(urlDecompte)).catch(() => {});
}

function bipWebAudio(frequence, duree) {
  if (!ctx || ctx.state !== "running") return;
  try {
    const t = ctx.currentTime + 0.01;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = "sine";
    o.frequency.value = frequence;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.9, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + duree);
    o.connect(g);
    g.connect(ctx.destination);
    o.start(t);
    o.stop(t + duree + 0.02);
  } catch { /* tant pis pour ce bip */ }
}

// Lecture refusée par le navigateur : bips Web Audio aux mêmes instants
function secourir(p) {
  if (prog !== p || p.lance) return;
  [3000, 2000, 1000, 0].forEach((avant) => {
    const dans = p.fin - avant - Date.now();
    if (dans > -80) p.minuteries.push(setTimeout(() => { if (!p.lance) bipWebAudio(...(avant ? SONS.court : SONS.long)); }, Math.max(0, dans)));
  });
}

function partir(p) {
  if (prog !== p) return;
  const reste = p.fin - Date.now();
  if (reste < 100) return; // trop tard : pas de mot isolé après coup
  taireAnnonce();
  creerLecteur();
  if (!lecteur) { secourir(p); return; }
  try {
    const retard = Math.max(0, 3000 - reste);
    let url = urlDecompte(p.mot);
    if (retard > 60) { url = urlPartielle(p.mot, retard); p.partiel = url; }
    lecteur.pause();
    lecteur.muted = false;
    if (lecteur.src !== url) lecteur.src = url; else lecteur.currentTime = 0;
    p.enCours = true;
    lecteur.play().then(() => { p.lance = true; lecteurDebloque = true; })
      .catch((e) => { p.enCours = false; if (e?.name !== "AbortError") secourir(p); });
  } catch { secourir(p); }
}

// Décompte qui tombe sur l'instant `fin` (en ms), à appeler dès que l'échéance est connue.
// Rappelé avec la même échéance, ne fait rien.
export function programmerDecompte(fin, mot) {
  const cle = `${fin}-${mot}`;
  if (prog?.cle === cle) return;
  annulerDecompte();
  const p = { cle, fin, mot, lance: false, enCours: false, minuteries: [], partiel: null };
  prog = p;
  const attente = fin - 3000 - Date.now();
  if (attente <= 0) { partir(p); return; }
  p.minuteries.push(setTimeout(() => partir(p), attente));
  // enregistrement mis en place juste avant, une fois le mot précédent fini : départ sans attente
  if (attente > 2500) {
    p.minuteries.push(setTimeout(() => {
      const url = urlDecompte(mot);
      if (prog === p && lecteur && lecteur.src !== url && (lecteur.paused || lecteur.ended)) lecteur.src = url;
    }, attente - 1200));
  }
}

// Échéance abandonnée : silence immédiat. Échéance atteinte : le mot final (« go », « repos ») se termine.
export function annulerDecompte() {
  const p = prog;
  prog = null;
  if (!p) return;
  p.minuteries.forEach(clearTimeout);
  if (Date.now() < p.fin - 60) { try { lecteur?.pause(); } catch { /* rien */ } }
  if (p.partiel) setTimeout(() => URL.revokeObjectURL(p.partiel), 5000);
}

// Avec Spotify, la session « ambient » mêle les bips à la musique ; « playback »
// prendrait la main sur le son du téléphone et mettrait Spotify en pause.
let melange = false;
const typeSession = () => {
  try { if (navigator.audioSession) navigator.audioSession.type = melange ? "ambient" : "playback"; } catch { /* non pris en charge */ }
};
export function melangerSon(oui) { melange = oui; typeSession(); }

export function debloquerSon() {
  // Safari 17+ : la page se comporte comme un lecteur, le bouton silencieux ne coupe plus les bips
  // (sauf en mode mélangé avec Spotify, où le bouton silencieux coupe les bips)
  typeSession();
  creerLecteur();

  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC && !ctx) {
      ctx = new AC();
      const src = ctx.createBufferSource();
      src.buffer = ctx.createBuffer(1, 1, 22050);
      src.connect(ctx.destination);
      src.start(0);
    }
    // « suspended » au départ, « interrupted » sur iPhone après un appel ou un retour d'arrière-plan
    if (ctx && ctx.state !== "running") ctx.resume().catch(() => {});
  } catch { ctx = null; }
  debloquerAnnonces();

  // Décompte déjà entamé mais refusé faute de geste : il repart ici, au bon endroit
  if (prog && !prog.lance && !prog.enCours && prog.fin - Date.now() < 3000) { partir(prog); return; }
  // Lecture muette pendant le geste : le lecteur est ensuite autorisé à jouer seul
  // (si un décompte a démarré entre-temps, il n'est plus muet : on le laisse jouer)
  if (lecteur && !lecteurDebloque && lecteur.paused) {
    lecteur.muted = true;
    const fin = () => { if (lecteur.muted) { lecteur.pause(); lecteur.muted = false; } };
    lecteur.play()?.then(() => { lecteurDebloque = true; fin(); }).catch(fin);
  }
}

// ——— Annonces vocales (« Dernière série », nom de l'exercice…) : voix française du téléphone, sans réseau ———
const CLE_ANNONCES = "seance-annonces";
export const annoncesActives = () => { try { return localStorage.getItem(CLE_ANNONCES) !== "0"; } catch { return true; } };
export function reglerAnnonces(oui) {
  try { if (oui) localStorage.removeItem(CLE_ANNONCES); else localStorage.setItem(CLE_ANNONCES, "0"); } catch { /* stockage indisponible */ }
  if (!oui) taireAnnonce();
}
const synthese = () => (typeof window !== "undefined" && window.speechSynthesis && window.SpeechSynthesisUtterance ? window.speechSynthesis : null);
let annonceEnCours = null; // référence gardée : sans elle, certains navigateurs coupent la phrase
let annoncesDebloquees = false;

function dire(texte, volume = 1) {
  const s = synthese();
  if (!s) return;
  try {
    if (s.speaking || s.pending) s.cancel();
    const u = new window.SpeechSynthesisUtterance(texte);
    u.lang = "fr-FR";
    u.rate = 1.05;
    u.volume = volume;
    const voix = s.getVoices().filter((v) => /^fr[-_]FR/i.test(v.lang) && v.localService);
    const homme = voix.find((v) => /thomas|nicolas|paul|henri/i.test(v.name));
    if (homme ?? voix[0]) u.voice = homme ?? voix[0];
    annonceEnCours = u;
    s.speak(u);
  } catch { /* pas de voix : le décompte suffit */ }
}
export function taireAnnonce() {
  annonceEnCours = null;
  try { const s = synthese(); if (s?.speaking || s?.pending) s.cancel(); } catch { /* rien */ }
}
// iOS : la première phrase doit partir d'un geste
function debloquerAnnonces() {
  if (annoncesDebloquees || !annoncesActives()) return;
  annoncesDebloquees = true;
  if (!annonceEnCours) dire(" ", 0);
}
// Phrase courte ; laissée de côté si elle risque de déborder sur un « 3, 2, 1 »
export function annoncer(texte) {
  if (!texte || !annoncesActives()) return;
  const libre = prog && prog.fin > Date.now() ? prog.fin - 3000 - Date.now() : Infinity;
  if (libre < 700 + texte.length * 75) return;
  dire(texte);
}
