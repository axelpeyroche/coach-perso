import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Tooltip, XAxis, YAxis } from "recharts";
import CadreGraphique from "../components/CadreGraphique";
import ActiviteLigne from "../components/ActiviteLigne";
import Card from "../components/Card";
import FicheActivite from "../components/FicheActivite";
import { InfoBulle, Legende, axeX, axeY, curseur, grille } from "../components/graphiques";
import Page from "../components/Page";
import StatTile from "../components/StatTile";
import { Section, Segmente, Squelettes } from "../components/ui";
import { getTrajets } from "../api";
import { SPORTS, fmtDate, fmtDistance, fmtDuree, nombre, pluriel } from "../carnet";

const PAS = 20;
const MAX = 200;
const TYPES = ["velo", "marche"];

// Les totaux se lisent à la minute : pas de secondes sur une année de trajets
const temps = (sec) => fmtDuree(Math.round((sec ?? 0) / 60) * 60);

function Fait({ label, valeur, sous }) {
  return (
    <div className="flex items-baseline justify-between gap-3 px-4 py-[11px]">
      <span className="min-w-0">
        <span className="block text-[15px]">{label}</span>
        {sous && <span className="block text-[12px] text-label-2 chiffres">{sous}</span>}
      </span>
      <span className="text-[15px] font-semibold chiffres whitespace-nowrap">{valeur}</span>
    </div>
  );
}

function ParMois({ mois }) {
  const [mesure, setMesure] = useState("km");
  const donnees = mois.map((m) => ({ ...m, label: fmtDate(`${m.mois}-15`, { month: "short" }) }));
  const presents = TYPES.filter((s) => mois.some((m) => m[`h_${s}`] > 0 || m[`km_${s}`] > 0));
  return (
    <Card>
      <Segmente className="mb-3" valeur={mesure} onChange={setMesure} options={[["km", "Kilomètres"], ["h", "Heures"]]} />
      <CadreGraphique label="Trajets par mois" width="100%" height={220}>
        <BarChart data={donnees} margin={{ left: 0, right: 0, top: 4 }}>
          <CartesianGrid {...grille} />
          <XAxis dataKey="label" {...axeX} interval="equidistantPreserveStart" />
          <YAxis {...axeY} width={32} />
          <Tooltip cursor={curseur} content={<InfoBulle format={(v) => (mesure === "km" ? fmtDistance(v, 1) : `${nombre(v)} h`)} />} />
          {presents.map((s, i) => (
            <Bar key={s} dataKey={`${mesure}_${s}`} name={SPORTS[s].label} stackId="t" fill={SPORTS[s].couleur} maxBarSize={22}
              radius={i === presents.length - 1 ? [4, 4, 0, 0] : 0} />
          ))}
        </BarChart>
      </CadreGraphique>
      {presents.length > 1 && <Legende items={presents.map((s) => ({ label: SPORTS[s].label, couleur: SPORTS[s].couleur }))} />}
    </Card>
  );
}

function Annee({ d }) {
  const a = d.totaux.annee;
  const an = d.an_dernier;
  const ecart = an ? Math.round(a.km - an.km) : 0;
  return (
    <Card pad={false}>
      <div className="divide-y-[0.5px] divide-separateur py-0.5">
        {TYPES.filter((s) => a[s].nb > 0).map((s) => (
          <Fait key={s} label={SPORTS[s].label} sous={pluriel(a[s].nb, "trajet")}
            valeur={`${fmtDistance(a[s].km, 0)} · ${temps(a[s].duree_sec)}`} />
        ))}
        <Fait label="Jours avec un trajet" valeur={nombre(a.jours, 0)} sous={d.jour_prefere ? `le plus souvent le ${d.jour_prefere}` : null} />
        <Fait label="Trajet moyen" valeur={`${fmtDistance(a.km / a.nb, 1)} · ${temps(a.duree_sec / a.nb)}`} />
        {d.part_temps_pct != null && <Fait label="Part du temps d'activité" valeur={`${d.part_temps_pct} %`} />}
        {an && (
          <Fait label={`Par rapport à ${d.annee - 1}`} sous={`${fmtDistance(an.km, 0)} à la même date`}
            valeur={`${ecart > 0 ? "+" : ecart < 0 ? "−" : "±"}${fmtDistance(Math.abs(ecart), 0)}`} />
        )}
      </div>
    </Card>
  );
}

export default function Trajets() {
  const [limite, setLimite] = useState(PAS);
  const [fiche, setFiche] = useState(null);
  const { data: d, isError } = useQuery({
    queryKey: ["stats-carnet", "trajets", limite], queryFn: () => getTrajets(limite), placeholderData: keepPreviousData,
  });
  const t = d?.totaux;
  const tuile = (label, x, color) => (
    <StatTile label={label} color={color} value={fmtDistance(x.km, x.km >= 100 ? 0 : 1)}
      sub={`${pluriel(x.nb, "trajet")} · ${temps(x.duree_sec)}`} />
  );

  return (
    <Page titre="Trajets" sousTitre="Vélo et marche du quotidien">
      {isError ? <p className="card p-6 text-center text-[15px] text-label-2">Trajets indisponibles pour le moment. Réessaie dans un instant.</p>
        : !d ? <Squelettes forme="lignes" n={5} label="Chargement des trajets" />
          : t.total.nb === 0 ? <Card><p className="py-4 text-center text-[15px] text-label-2">Aucun trajet pour l'instant.</p></Card>
            : (
              <>
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  {tuile("Cette semaine", t.semaine, "orange")}
                  {tuile("Ce mois-ci", t.mois, "blue")}
                  {tuile(`Année ${d.annee}`, t.annee, "green")}
                  {tuile(`Depuis ${fmtDate(d.depuis, { month: "short", year: "numeric" })}`, t.total, "gray")}
                </div>
                <div className="grid gap-[22px] lg:gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] items-start">
                  <Section titre="Mois par mois"><ParMois mois={d.mois} /></Section>
                  {t.annee.nb > 0 && <Section titre={`En ${d.annee}`}><Annee d={d} /></Section>}
                </div>
                <Section titre="Derniers trajets">
                  <Card pad={false}>
                    <div className="py-1">{d.recents.map((a) => <ActiviteLigne key={a.id} a={a} noteRpe={null} onClick={() => setFiche(a)} />)}</div>
                  </Card>
                  {d.recents.length < t.total.nb && limite < MAX && (
                    <div className="text-center"><button type="button" className="btn-texte" onClick={() => setLimite((l) => Math.min(MAX, l + 40))}>Voir plus</button></div>
                  )}
                </Section>
              </>
            )}
      <p className="px-1 text-[13px] leading-[18px] text-label-2">
        Compte comme un trajet une sortie à vélo ou une marche de moins d'une heure sans titre, ou dont le titre contient « vélotaf » ou « trajet ».
        Avec un autre titre, elle redevient une séance.
      </p>
      {fiche && <FicheActivite key={fiche.id} activite={fiche} onClose={() => setFiche(null)} voisines={d?.recents} onChanger={setFiche} />}
    </Page>
  );
}
