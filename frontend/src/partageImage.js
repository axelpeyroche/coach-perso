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
// story = { titre, sousTitre, pastille, carte: vueEnsemble(…) cadrée sur STORY_CARTE ({ tuiles, traits, points }),
//           legende: [{ couleur, texte, nb }], chiffres: [[valeur, libellé] × 3], titreBarres, barres: [{ v, label, fort }] }
export const STORY_CARTE = { largeur: 960, hauteur: 650 };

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
  const charger = async (vue) => (vue ? (await chargerTuiles(vue.tuiles || [])).filter(Boolean) : []);
  const [images, imagesEncart] = carte?.traits?.length ? await Promise.all([charger(carte), charger(carte.encart)]) : [[], []];
  try {
    return await dessinerStoryAvec(story, carte, images, imagesEncart);
  } catch {
    return dessinerStoryAvec(story, carte, [], []);   // canvas refusé à l'export : sans la photo
  }
}

// Une vue fixe (tracesRecap.vueEnsemble) dans un cadre arrondi posé en (x, y) : photo, tracés cernés d'ombre, lieux
function dessinerVue(g, vue, images, x, y, { arrondi, epais, rayon }) {
  const { l, h } = vue;
  g.save();
  g.beginPath();
  g.roundRect(x, y, l, h, arrondi);
  g.clip();
  g.fillStyle = "#1C1C1E";
  g.fillRect(x, y, l, h);
  g.translate(x, y);
  for (const t of images) g.drawImage(t.img, t.x, t.y, t.cote, t.cote);
  g.fillStyle = "rgba(0, 0, 0, 0.18)";
  g.fillRect(0, 0, l, h);
  g.lineCap = g.lineJoin = "round";
  const chemins = vue.traits.map((t) => {
    const p = new Path2D();
    for (const li of t.lignes) {
      p.moveTo(li[0], li[1]);
      for (let i = 2; i < li.length; i += 2) p.lineTo(li[i], li[i + 1]);
    }
    return [t.couleur, p];
  });
  g.strokeStyle = "rgba(0, 0, 0, 0.5)";        // liseré sombre : le trait reste lisible sur la photo
  g.lineWidth = epais + 3.5;
  for (const [, p] of chemins) g.stroke(p);
  g.globalAlpha = 0.95;
  g.lineWidth = epais;
  for (const [couleur, p] of chemins) { g.strokeStyle = couleur; g.stroke(p); }
  g.globalAlpha = 1;
  for (const pt of vue.points || []) {
    const r = pt.principal ? rayon * 1.3 : rayon;
    g.beginPath();
    g.arc(pt.x, pt.y, r, 0, 2 * Math.PI);
    g.fillStyle = pt.couleur;
    g.fill();
    g.lineWidth = r * 0.36;
    g.strokeStyle = "#fff";
    g.stroke();
  }
  g.restore();
}

function dessinerStoryAvec({ titre, sousTitre, pastille, legende = [], chiffres = [], titreBarres, barres = [] }, carte, images, imagesEncart) {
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

  // Tous les tracés de l'année sur la photo satellite, chaque sport dans sa couleur, dans un cadre arrondi
  const ox = 60, oy = 460, { largeur: cl, hauteur: chc } = STORY_CARTE;
  const traits = carte?.traits || [];
  if (traits.length) {
    dessinerVue(g, carte, images, ox, oy, { arrondi: 48, epais: 4.5, rayon: 13 });
    if (carte.encart) {                          // la carte de tous les lieux de l'année, en bas à gauche
      const e = carte.encart, ex = ox + e.x, ey = oy + e.y;
      g.save();
      g.shadowColor = "rgba(0, 0, 0, 0.45)";
      g.shadowBlur = 24;
      g.fillStyle = "#fff";
      g.beginPath();
      g.roundRect(ex - 4, ey - 4, e.l + 8, e.h + 8, 24);
      g.fill();
      g.restore();
      dessinerVue(g, e, imagesEncart, ex, ey, { arrondi: 20, epais: 0, rayon: 9 });
    }
    g.save();
    g.translate(ox, oy);
    if (images.length) {
      g.fillStyle = "rgba(255, 255, 255, 0.6)";
      g.font = police(18, 500);
      const aGauche = carte.encart && carte.encart.x > cl / 2 && carte.encart.y > chc / 2;
      g.textAlign = aGauche ? "left" : "right";
      g.fillText("Esri, Maxar, Earthstar Geographics", aGauche ? 24 : cl - 24, chc - 18);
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

  // Légende des couleurs, sous la carte
  let bas = oy + chc;
  if (traits.length && legende.length) {
    let x = 66, y = bas + 62;
    g.font = police(30, 600);
    for (const { couleur, texte, nb } of legende) {
      const w1 = largeur(g, texte, police(30, 600)), w2 = largeur(g, String(nb), police(30, 500));
      const w = 44 + w1 + 10 + w2;
      if (x + w > L - 60) { x = 66; y += 50; }
      g.fillStyle = couleur;
      g.beginPath();
      g.roundRect(x, y - 16, 32, 10, 5);
      g.fill();
      g.fillStyle = "#1C1C1E";
      g.font = police(30, 600);
      g.fillText(texte, x + 44, y);
      g.fillStyle = "#8E8E93";
      g.font = police(30, 500);
      g.fillText(String(nb), x + 44 + w1 + 10, y);
      x += w + 34;
    }
    bas = y + 8;
  }

  // Carte blanche : trois chiffres, puis les barres
  const cy = bas + 40, ch = barres.length ? 460 : 210;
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
