// Images à partager. Carrée (1080 px) : un grand chiffre, trois tuiles et des barres, pour les bilans de l'année,
// du mois et de la semaine. Story (1080 × 1920) : le récap de l'année avec la carte des tracés.
const police = (px, poids = 600) => `${poids} ${px}px -apple-system, "SF Pro Display", "Segoe UI", Roboto, sans-serif`;

function largeur(g, texte, font) {
  const avant = g.font;
  g.font = font;
  const w = g.measureText(texte).width;
  g.font = avant;
  return w;
}

// carte = { surtitre, valeur, unite, comp, tuiles: [[valeur, libellé] × 3], barres: [{ v, label, fort }] }
export function dessinerCarte({ surtitre, valeur, unite, comp, tuiles = [], barres = [] }) {
  const N = 1080, c = document.createElement("canvas");
  c.width = c.height = N;
  const g = c.getContext("2d");
  const fond = g.createLinearGradient(0, 0, N, N);
  fond.addColorStop(0, "#0a84ff");
  fond.addColorStop(1, "#5e5ce6");
  g.fillStyle = fond;
  g.fillRect(0, 0, N, N);
  g.fillStyle = "rgba(255,255,255,0.8)";
  g.font = police(34, 600);
  g.fillText(surtitre.toUpperCase(), 80, 130);
  g.fillStyle = "#fff";
  // Le grand chiffre rétrécit s'il est long (« 12 h 30 »)
  const taille = Math.min(220, Math.floor(220 * 700 / Math.max(700, largeur(g, valeur, police(220, 800)) + (unite ? 160 : 0))));
  g.font = police(taille, 800);
  g.fillText(valeur, 72, 350);
  if (unite) {
    g.font = police(Math.round(taille * 0.36), 600);
    g.fillText(unite, 72 + largeur(g, valeur, police(taille, 800)) + 20, 350);
  }
  if (comp) {
    g.fillStyle = "rgba(255,255,255,0.9)";
    g.font = police(34, 500);
    g.fillText(comp, 80, 410);
  }
  const lt = (N - 160 - 2 * 28) / 3;
  tuiles.slice(0, 3).forEach(([v, l], i) => {
    const x = 80 + i * (lt + 28), y = 460;
    g.fillStyle = "rgba(255,255,255,0.14)";
    g.beginPath();
    g.roundRect(x, y, lt, 150, 26);
    g.fill();
    g.fillStyle = "#fff";
    g.font = police(60, 700);
    g.fillText(String(v), x + 28, y + 80);
    g.fillStyle = "rgba(255,255,255,0.85)";
    g.font = police(28, 500);
    g.fillText(l, x + 28, y + 122);
  });
  if (barres.length) {
    const max = Math.max(...barres.map((b) => b.v), 1);
    const esp = barres.length > 14 ? 6 : 14;
    const lb = (N - 160 - (barres.length - 1) * esp) / barres.length, base = 940, H = 230;
    barres.forEach((b, i) => {
      const h = Math.max(6, (b.v / max) * H), x = 80 + i * (lb + esp);
      g.fillStyle = b.fort ? "#fff" : "rgba(255,255,255,0.4)";
      g.beginPath();
      g.roundRect(x, base - h, lb, h, [Math.min(10, lb / 2), Math.min(10, lb / 2), 4, 4]);
      g.fill();
      if (b.label) {
        g.fillStyle = "rgba(255,255,255,0.75)";
        g.font = police(26, 600);
        g.textAlign = "center";
        g.fillText(b.label, x + lb / 2, base + 40);
        g.textAlign = "left";
      }
    });
  }
  g.fillStyle = "rgba(255,255,255,0.55)";
  g.font = police(26, 500);
  g.textAlign = "right";
  g.fillText("Carnet", N - 80, N - 40);
  return new Promise((ok) => c.toBlob(ok, "image/png"));
}

// Image au format story (1080 × 1920) du récap de l'année : la carte des tracés, trois chiffres, les heures par mois.
// Le haut et le bas restent libres (boutons des réseaux). Toujours en clair, quel que soit le thème.
// story = { titre, sousTitre, pastille, carte: { lignes: [[x, y, x, y…]…], tuiles: [{ url, x, y, cote }] } cadrée sur STORY_CARTE,
//           chiffres: [[valeur, libellé] × 3], titreBarres, barres: [{ v, label, fort }] }
export const STORY_CARTE = { largeur: 960, hauteur: 690 };

// Tuiles satellite chargées en CORS (sinon le canvas ne pourrait plus être exporté) ; une tuile en échec reste vide
function chargerTuiles(tuiles, delai = 8000) {
  return Promise.all(tuiles.map((t) => new Promise((ok) => {
    const img = new Image();
    const fin = (v) => { clearTimeout(minuteur); ok(v); };
    const minuteur = setTimeout(() => fin(null), delai);
    img.crossOrigin = "anonymous";
    img.onload = () => fin({ ...t, img });
    img.onerror = () => fin(null);
    img.src = t.url;
  })));
}

export async function dessinerStory({ carte, ...story }) {
  const images = carte?.lignes?.length ? (await chargerTuiles(carte.tuiles || [])).filter(Boolean) : [];
  try {
    return await dessinerStoryAvec(story, carte?.lignes || [], images);
  } catch {
    return dessinerStoryAvec(story, carte?.lignes || [], []);   // canvas refusé à l'export : sans la photo
  }
}

function dessinerStoryAvec({ titre, sousTitre, pastille, chiffres = [], titreBarres, barres = [] }, lignes, images) {
  const L = 1080, H = 1920, c = document.createElement("canvas");
  c.width = L;
  c.height = H;
  const g = c.getContext("2d");
  g.fillStyle = "#F2F2F7";
  g.fillRect(0, 0, L, H);

  g.fillStyle = "#000";
  g.font = police(88, 700);
  g.fillText(titre, 60, 360);
  if (sousTitre) {
    g.fillStyle = "#6D6D72";
    g.font = police(34, 500);
    g.fillText(sousTitre, 62, 420);
  }

  // Les tracés sur la photo satellite du coin, dans un cadre arrondi : les passages répétés éclaircissent le trait
  const ox = 60, oy = 460, { largeur: cl, hauteur: chc } = STORY_CARTE;
  if (lignes.length) {
    g.save();
    g.beginPath();
    g.roundRect(ox, oy, cl, chc, 48);
    g.clip();
    g.fillStyle = "#1C1C1E";
    g.fillRect(ox, oy, cl, chc);
    g.translate(ox, oy);
    for (const t of images) g.drawImage(t.img, t.x, t.y, t.cote, t.cote);
    g.fillStyle = "rgba(0, 0, 0, 0.22)";
    g.fillRect(0, 0, cl, chc);
    g.lineCap = g.lineJoin = "round";
    const tracer = (style, epaisseur) => {
      g.strokeStyle = style;
      g.lineWidth = epaisseur;
      for (const l of lignes) {
        g.beginPath();
        g.moveTo(l[0], l[1]);
        for (let i = 2; i < l.length; i += 2) g.lineTo(l[i], l[i + 1]);
        g.stroke();
      }
    };
    tracer("rgba(0, 0, 0, 0.35)", 7);          // liseré sombre : le trait reste lisible sur la photo
    tracer("rgba(191, 224, 255, 0.55)", 4);
    if (images.length) {
      g.fillStyle = "rgba(255, 255, 255, 0.6)";
      g.font = police(18, 500);
      g.textAlign = "right";
      g.fillText("Esri, Maxar, Earthstar Geographics", cl - 24, chc - 18);
      g.textAlign = "left";
    }
    g.restore();
  }
  if (pastille) {
    g.font = police(30, 600);
    const w = g.measureText(pastille).width + 48;
    g.fillStyle = "#fff";
    g.beginPath();
    g.roundRect(L - 84 - w, oy + 24, w, 60, 30);
    g.fill();
    g.fillStyle = "#007AFF";
    g.fillText(pastille, L - 84 - w + 24, oy + 65);
  }

  // Carte blanche : trois chiffres, puis les barres
  const cy = oy + STORY_CARTE.hauteur + 40, ch = barres.length ? 460 : 210;
  g.fillStyle = "#fff";
  g.beginPath();
  g.roundRect(60, cy, L - 120, ch, 48);
  g.fill();
  const col = (L - 120 - 80) / 3;
  chiffres.slice(0, 3).forEach(([v, l], i) => {
    const x = 100 + i * col;
    g.fillStyle = "#007AFF";
    // Un chiffre long (« 35 824 m ») rétrécit pour tenir dans sa colonne
    const taille = Math.min(64, Math.floor(64 * (col - 40) / Math.max(col - 40, largeur(g, String(v), police(64, 700)))));
    g.font = police(taille, 700);
    g.fillText(String(v), x, cy + 108);
    g.fillStyle = "#6D6D72";
    g.font = police(28, 500);
    g.fillText(l, x, cy + 154);
  });
  if (barres.length) {
    if (titreBarres) {
      g.fillStyle = "#6D6D72";
      g.font = police(26, 500);
      g.fillText(titreBarres, 100, cy + 232);
    }
    const max = Math.max(...barres.map((b) => b.v), 1), esp = 12;
    const lb = (L - 200 - (barres.length - 1) * esp) / barres.length, base = cy + 400, haut = 140;
    barres.forEach((b, i) => {
      const h = Math.max(6, (b.v / max) * haut), x = 100 + i * (lb + esp);
      g.fillStyle = b.fort ? "#007AFF" : "#A9D0FF";
      g.beginPath();
      g.roundRect(x, base - h, lb, h, 8);
      g.fill();
      if (b.label) {
        g.fillStyle = "#8E8E93";
        g.font = police(24, 600);
        g.textAlign = "center";
        g.fillText(b.label, x + lb / 2, base + 36);
        g.textAlign = "left";
      }
    });
  }
  return new Promise((ok) => c.toBlob(ok, "image/png"));
}

// Feuille de partage du système si elle accepte les fichiers, sinon téléchargement
export async function partagerImage(blob, nom, titre) {
  const fichier = new File([blob], nom, { type: "image/png" });
  if (navigator.canShare?.({ files: [fichier] })) {
    await navigator.share({ files: [fichier], title: titre });
  } else {
    const url = URL.createObjectURL(blob);
    Object.assign(document.createElement("a"), { href: url, download: nom }).click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
}
