import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ComposedChart, BarChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine, ResponsiveContainer, Cell } from "recharts";
import clsx from "clsx";
import Page from "../components/Page";
import Card from "../components/Card";
import FicheActivite from "../components/FicheActivite";
import { Section, Squelettes } from "../components/ui";
import { Graphique, InfoBulle, axeX, axeY, grille, curseur } from "../components/graphiques";
import { ciel } from "../components/FicheExtras";
import { getCompteRendu, getActivite } from "../api";
import { fmtDate, fmtAllureSec, fmtDistance, nombre, pluriel } from "../carnet";

// Compte rendu d'une course courue : résultat, écart kilomètre par kilomètre, moitiés, météo et
// préparation des semaines d'avant. Des constats, jamais de conseil.

const hms = (sec) => {
  if (sec == null) return "—";
  const s = Math.round(sec), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  const mm = h ? String(m).padStart(2, "0") : m;
  return `${h ? `${h}:` : ""}${mm}:${String(s % 60).padStart(2, "0")}`;
};
const ecart = (sec) => (sec == null ? "—" : `${sec > 0 ? "+" : sec < 0 ? "−" : ""}${hms(Math.abs(sec))}`);
const ton = (sec) => (sec == null ? "" : sec <= 0 ? "text-ios-green" : "text-ios-orange");

function Chiffre({ label, valeur, sub, classe }) {
  return (
    <div className="tuile px-3 py-2.5 min-w-0">
      <p className="text-[12px] font-semibold text-label-2 truncate">{label}</p>
      <p className={clsx("font-rounded text-[20px] font-bold chiffres leading-7 truncate", classe)}>{valeur}</p>
      {sub && <p className="text-[12px] text-label-2 chiffres">{sub}</p>}
    </div>
  );
}

function Deroule({ d, nomRef }) {
  const [tout, setTout] = useState(false);
  const p = d.passages;
  const avecEcart = p[0].ecart_sec != null;
  const visibles = tout ? p : p.slice(0, 10);
  const fc = p.some((x) => x.fc), dplus = p.some((x) => x.dplus_m || x.dmoins_m);
  const fin = p[p.length - 1];
  return (
    <>
      {avecEcart && (
        <Card>
          <p className="text-[15px] font-semibold">Écart cumulé {nomRef}</p>
          <p className="text-[13px] text-label-2 mb-2">Au-dessus de zéro : en retard. En dessous : en avance.</p>
          <Graphique label={`Écart cumulé ${nomRef}, kilomètre par kilomètre`} resume={`À l'arrivée : ${ecart(fin.ecart_sec)}`} className="h-[190px]">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={p} margin={{ top: 6, right: 0, left: 4, bottom: 0 }}>
                <CartesianGrid {...grille} />
                <XAxis dataKey="km" type="number" domain={[0, "dataMax"]} {...axeX} tickFormatter={(v) => nombre(v, 0)} />
                <YAxis {...axeY} width={48} tickFormatter={ecart} />
                <Tooltip cursor={{ stroke: "rgb(var(--gray))", strokeOpacity: 0.4 }}
                  content={<InfoBulle format={(v) => ecart(v)} />} labelFormatter={(v) => `Km ${nombre(v, 1)}`} />
                <ReferenceLine y={0} stroke="rgb(var(--gray))" strokeOpacity={0.6} />
                <Line dataKey="ecart_sec" name="Écart" stroke="rgb(var(--blue))" strokeWidth={2.5} dot={false} isAnimationActive={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </Graphique>
        </Card>
      )}
      <Card>
        <div className="chiffres" role="table" aria-label="Passages kilomètre par kilomètre">
          <div role="row" className="flex items-center gap-2 pb-1.5 text-[12px] font-semibold text-label-2">
            <span role="columnheader" className="w-[44px]">Km</span>
            <span role="columnheader" className="flex-1">Allure</span>
            {fc && <span role="columnheader" className="w-[40px] text-right">FC</span>}
            {dplus && <span role="columnheader" className="w-[70px] text-right hidden sm:block">Dénivelé</span>}
            <span role="columnheader" className="w-[66px] text-right">Passage</span>
            {avecEcart && <span role="columnheader" className="w-[62px] text-right">Écart</span>}
          </div>
          {visibles.map((x) => (
            <div role="row" key={x.km} className="flex items-center gap-2 py-2 border-t-[0.5px] border-separateur text-[15px]">
              <span role="cell" className="w-[44px] font-semibold">{nombre(x.km, x.partiel ? 2 : 0)}</span>
              <span role="cell" className="flex-1 min-w-0">
                {fmtAllureSec(x.allure_sec_km)}
                {x.km === d.plus_rapide && <span className="block text-[11px] text-ios-green">le plus rapide</span>}
                {x.km === d.plus_lent && <span className="block text-[11px] text-ios-orange">le plus lent</span>}
              </span>
              {fc && <span role="cell" className="w-[40px] text-right text-[14px]">{x.fc ?? "—"}</span>}
              {dplus && <span role="cell" className="w-[70px] text-right text-[13px] text-label-2 hidden sm:block">+{Math.round(x.dplus_m || 0)} −{Math.round(x.dmoins_m || 0)}</span>}
              <span role="cell" className="w-[66px] text-right font-semibold">{hms(x.cumul_sec)}</span>
              {avecEcart && <span role="cell" className={clsx("w-[62px] text-right text-[14px]", ton(x.ecart_sec))}>{ecart(x.ecart_sec)}</span>}
            </div>
          ))}
        </div>
        {p.length > 10 && (
          <button type="button" className="btn-texte mt-2 text-[15px]" onClick={() => setTout(!tout)} aria-expanded={tout}>
            {tout ? "Réduire" : `Voir les ${p.length} passages`}
          </button>
        )}
        <p className="mt-3 text-[12px] text-label-2">
          Temps écoulé, arrêts compris, sur la distance mesurée par la montre ({fmtDistance(d.distance_km, 2)}).
          {avecEcart && " Le temps prévu est réparti sur cette distance."}
        </p>
      </Card>
    </>
  );
}

function Moities({ m }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {m.map((x, i) => (
        <Chiffre key={i} label={i ? "Seconde moitié" : "Première moitié"} valeur={hms(x.sec)}
          sub={[fmtAllureSec(x.allure_sec_km), x.fc && `${x.fc} bpm`, x.dplus_m ? `${Math.round(x.dplus_m)} m D+` : null].filter(Boolean).join(" · ")} />
      ))}
    </div>
  );
}

function Preparation({ p }) {
  const data = p.semaines.map((s, i) => ({ ...s, label: `S-${p.semaines.length - i}` }));
  const derniere = data.length - 1;
  return (
    <Card>
      <div className="grid grid-cols-3 gap-2 mb-3">
        <Chiffre label="Moyenne" valeur={nombre(p.km_moyen)} sub="km/sem" />
        <Chiffre label="Séances" valeur={p.seances} sub="à pied" />
        <Chiffre label="Plus longue" valeur={nombre(p.plus_longue_km)} sub="km" />
      </div>
      <Graphique label="Distance à pied des huit semaines avant la course" resume={data.map((s) => `${s.label} : ${nombre(s.km)} km`).join(", ")} className="h-[160px]">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 6, right: 0, left: 4, bottom: 0 }}>
            <CartesianGrid {...grille} />
            <XAxis dataKey="label" {...axeX} />
            <YAxis {...axeY} />
            <Tooltip cursor={curseur} content={<InfoBulle format={(v) => fmtDistance(v)} />} />
            <Bar dataKey="km" name="Distance" radius={[5, 5, 0, 0]} isAnimationActive={false}>
              {data.map((s, i) => <Cell key={s.debut} fill="rgb(var(--blue))" fillOpacity={i === derniere ? 1 : 0.55} />)}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </Graphique>
      <p className="mt-2 text-[12px] text-label-2">
        Course, trail et marche, sans les trajets. S-1 : les sept jours avant la course
        {p.derniere_vs_moyenne_pct != null && ` (${p.derniere_vs_moyenne_pct > 0 ? "+" : p.derniere_vs_moyenne_pct < 0 ? "−" : ""}${Math.abs(p.derniere_vs_moyenne_pct)} % par rapport à la moyenne des semaines d’avant)`}.
      </p>
    </Card>
  );
}

export default function CompteRendu() {
  const [params] = useSearchParams();
  const id = Number(params.get("id")) || null;
  const [fiche, setFiche] = useState(null);
  const { data: d, isLoading, isError } = useQuery({ queryKey: ["compte-rendu", id], queryFn: () => getCompteRendu(id), enabled: !!id, staleTime: 300000 });
  const o = d?.objectif;
  const nomRef = d?.reference === "cible" ? "au temps visé" : "à l’estimation";
  const ouvrir = async () => { try { setFiche(await getActivite(d.seance.id)); } catch { /* séance supprimée entre-temps */ } };
  const t = d?.estimation?.temps;

  return (
    <Page titre="Compte rendu" sousTitre="Objectifs" large>
      {!id && <p className="card p-6 text-center text-[15px] text-label-2">Ouvre cette page depuis une course terminée. <Link to="/objectifs" className="text-brand font-medium">Voir les objectifs</Link></p>}
      {isLoading && !!id && <Squelettes n={4} label="Chargement du compte rendu" />}
      {isError && <p className="card p-6 text-center text-[15px] text-label-2">Compte rendu indisponible : l’objectif est introuvable ou le serveur ne répond pas.</p>}
      {d && !d.disponible && (
        <p className="card p-6 text-center text-[15px] text-label-2">{d.raison} <Link to="/objectifs" className="text-brand font-medium">Voir les objectifs</Link></p>
      )}
      {d?.disponible && (
        <>
          <Card>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[20px] font-bold leading-6 text-balance">{o.titre}</p>
                <p className="mt-1 text-[14px] text-label-2">
                  {(d.seance?.date ?? o.date) && fmtDate(d.seance?.date ?? o.date, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
                  {o.distance_km ? ` · ${fmtDistance(o.distance_km)}` : ""}{o.dplus_m ? ` · ${nombre(o.dplus_m, 0)} m D+` : ""}
                </p>
                {d.meteo && (
                  <p className="mt-0.5 text-[14px] text-label-2 chiffres">
                    {d.meteo.code != null && `${ciel(d.meteo.code)[0]} `}{nombre(d.meteo.temperature, 0)} °C
                    {d.meteo.vent_kmh != null && ` · vent ${nombre(d.meteo.vent_kmh, 0)} km/h`}
                    {d.meteo.humidite != null && ` · humidité ${nombre(d.meteo.humidite, 0)} %`}
                  </p>
                )}
              </div>
              {d.seance && <button type="button" onClick={ouvrir} className="btn-gris btn-sm shrink-0">Voir la séance</button>}
            </div>
            <div className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-2">
              <Chiffre label="Réalisé" valeur={hms(d.realise.temps_sec)} sub={d.allure_sec_km ? fmtAllureSec(d.allure_sec_km) : null} />
              {o.temps_cible_sec && <Chiffre label="Visé" valeur={hms(o.temps_cible_sec)} sub={o.distance_km ? fmtAllureSec(o.temps_cible_sec / o.distance_km) : null} />}
              {d.ecart_sec != null && <Chiffre label="Écart" valeur={ecart(d.ecart_sec)} classe={ton(d.ecart_sec)}
                sub={d.ecart_allure_sec_km != null ? `${d.ecart_allure_sec_km > 0 ? "+" : d.ecart_allure_sec_km < 0 ? "−" : ""}${nombre(Math.abs(d.ecart_allure_sec_km), 0)} s/km` : null} />}
              {d.seance?.fc_moyenne && <Chiffre label="FC moyenne" valeur={`${d.seance.fc_moyenne} bpm`} sub={d.seance.fc_max ? `max ${d.seance.fc_max}` : null} />}
            </div>
            {t && (
              <p className="mt-3 text-[13px] text-label-2 chiffres">
                Estimation avec les séances d’avant la course : <span className="font-semibold text-label">{hms(t.visee.sec)}</span>, entre {hms(t.optimiste.sec)} et {hms(t.prudente.sec)}
                {d.estimation.base ? ` (base : ${d.estimation.base})` : ""}. Recalculée aujourd’hui, elle peut différer de celle affichée à l’époque.
              </p>
            )}
          </Card>

          {d.constats.length > 0 && (
            <Section titre="En bref">
              <Card><ul className="space-y-2 text-[15px] leading-snug">
                {d.constats.map((c) => <li key={c} className="flex gap-2.5"><span aria-hidden className="mt-[7px] w-1.5 h-1.5 rounded-full bg-brand shrink-0" /><span>{c}</span></li>)}
              </ul></Card>
            </Section>
          )}

          <div className="grid gap-6 lg:grid-cols-2 items-start">
            <Section titre="Kilomètre par kilomètre">
              {d.deroule ? <div className="space-y-3"><Moities m={d.deroule.moities} /><Deroule d={d.deroule} nomRef={nomRef} /></div>
                : <p className="card p-5 text-[14px] text-label-2">{d.seance ? "Pas de relevé assez complet pour découper cette course." : "Aucune séance rattachée : rattache la séance de la course à cet objectif pour voir le détail."}</p>}
            </Section>
            {d.preparation && <Section titre={`Les ${pluriel(d.preparation.semaines.length, "semaine")} d’avant`}><Preparation p={d.preparation} /></Section>}
          </div>
        </>
      )}
      {fiche && <FicheActivite key={fiche.id} activite={fiche} onClose={() => setFiche(null)} />}
    </Page>
  );
}
