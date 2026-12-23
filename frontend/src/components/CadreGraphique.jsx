// Cadre commun des graphiques recharts : il dimensionne le dessin et le décrit en une phrase
// pour les lecteurs d'écran, à partir des séries et des axes du graphique lui-même.

import { Children, Fragment, createContext, isValidElement, useContext } from "react";
import { Area, Bar, Line, ResponsiveContainer, Scatter, Tooltip, XAxis, YAxis } from "recharts";
import { nombre } from "../carnet";

// Titre de la carte qui contient le graphique, pour ne pas le répéter sur chaque dessin
export const TitreGraphique = createContext(null);

const DETAIL_MAX = 8;   // jusqu'à 8 points, chaque valeur est lue ; au-delà, un résumé

// Éléments du graphique, fragments ouverts et conditions vides retirées
const aplatir = (enfants) => Children.toArray(enfants).flatMap((e) =>
  !isValidElement(e) ? [] : e.type === Fragment ? aplatir(e.props.children) : [e]);

const lire = (point, cle) => (typeof cle === "function" ? cle(point) : point?.[cle]);
const estNombre = (v) => typeof v === "number" && Number.isFinite(v);

// Texte d'une valeur : le format de l'infobulle d'abord (avec son unité), puis celui de l'axe
function formateur(axe, serie, infobulle) {
  const bulle = infobulle?.props.content?.props?.format;
  return (v, point) => {
    for (const essai of [serie && bulle && (() => bulle(v, { ...serie.props, value: v, payload: point })), () => axe?.props.tickFormatter?.(v, 0)]) {
      if (!essai) continue;
      const t = essai();
      if (typeof t === "string" && t.trim()) return t.trim();
    }
    if (typeof point?.label === "string" && !serie) return point.label;
    return estNombre(v) ? nombre(v, Math.abs(v) < 100 && !Number.isInteger(v) ? 1 : 0) : String(v ?? "");
  };
}

const bornes = (vals, f) => {
  const bas = f(Math.min(...vals)), haut = f(Math.max(...vals));
  return bas === haut ? `toujours ${bas}` : `entre ${bas} et ${haut}`;
};

export function resumeGraphique(graphique) {
  if (!isValidElement(graphique)) return "";
  const elements = aplatir(graphique.props.children);
  const axeX = elements.find((e) => e.type === XAxis);
  const infobulle = elements.find((e) => e.type === Tooltip);
  const axesY = elements.filter((e) => e.type === YAxis);

  const nuages = elements.filter((e) => e.type === Scatter);
  if (nuages.length) {
    const points = nuages.flatMap((e) => e.props.data ?? []);
    const dire = (axe, defaut) => {
      const vals = points.map((p) => lire(p, axe?.props.dataKey)).filter(estNombre);
      return vals.length ? `${axe.props.name ?? defaut} ${bornes(vals, formateur(axe))}` : null;
    };
    return [`${points.length} points`, dire(axeX, "abscisse"), dire(axesY[0], "ordonnée")].filter(Boolean).join(", ");
  }

  const data = graphique.props.data ?? [];
  if (!data.length) return "";
  const fx = formateur(axeX);
  const nomX = (p) => fx(lire(p, axeX?.props.dataKey ?? "label") ?? "", p);
  const toutes = elements.filter((e) => [Line, Bar, Area].includes(e.type) && e.props.dataKey != null);
  const nommees = toutes.filter((e) => e.props.name);
  const phrases = (nommees.length ? nommees : toutes).map((e) => {
    const f = formateur(axesY.find((a) => (a.props.yAxisId ?? 0) === (e.props.yAxisId ?? 0)), e, infobulle);
    const pts = data.map((p) => [nomX(p), lire(p, e.props.dataKey)]).filter(([, v]) => estNombre(v));
    if (!pts.length) return null;
    const tete = e.props.name ? `${e.props.name} : ` : "";
    if (pts.length <= DETAIL_MAX) return tete + pts.map(([x, v]) => `${x} ${f(v)}`.trim()).join(", ");
    const [x, v] = pts[pts.length - 1];
    return `${tete}${f(v)} au dernier point${x ? ` (${x})` : ""}, ${bornes(pts.map((p) => p[1]), f)}`;
  }).filter(Boolean);
  if (!phrases.length) return "";
  const debut = nomX(data[0]), fin = nomX(data[data.length - 1]);
  const etendue = data.length > DETAIL_MAX && debut && fin && debut !== fin ? `Période : ${debut} – ${fin.replace(/\.$/, "")}. ` : "";
  return etendue + phrases.join(". ");
}

export default function CadreGraphique({ label, width = "100%", height = "100%", className, children }) {
  const titre = useContext(TitreGraphique);
  const resume = resumeGraphique(children);
  return (
    <div role="figure" aria-label={[label ?? titre ?? "Graphique", resume].filter(Boolean).join(". ")}
      className={className} style={{ width, height }}>
      <ResponsiveContainer width="100%" height="100%">{children}</ResponsiveContainer>
    </div>
  );
}
