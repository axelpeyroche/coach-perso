import { lazy, Suspense, useRef, useState } from "react";
import { Selecteur } from "../components/Menu";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import clsx from "clsx";
import Card from "../components/Card";
import Page from "../components/Page";
import Feuille from "../components/Feuille";
import ConfirmDialog from "../components/ConfirmDialog";
import { BoutonAjout, Segmente, Squelettes } from "../components/ui";
import {
  getObjectifs, creerObjectif, modifierObjectif, supprimerObjectif,
  creerFavoriItineraire, getFavoriItineraire, lierParcoursObjectif,
} from "../api";
import { lireGpx, resumerTrace } from "../components/ApercuParcours";

// Carte chargée à la demande (maplibre) : seulement quand un tracé est là
const ApercuParcours = lazy(() => import("../components/ApercuParcours"));
import { fmtEcart,
  SPORTS, sportInfo, fmtDate, parseDuree, dureeVersTexte, nombre, inputCls, fmtDistance,
} from "../carnet";

const METRIQUES = {
  distance_km: "Distance cumulée (km)",
  duree_h: "Temps cumulé (h)",
  dplus_m: "Dénivelé cumulé (m D+)",
  nb_seances: "Nombre de séances",
  valeur_libre: "Valeur libre (saisie manuelle)",
};

const TYPES = { course: "Course officielle", perso: "Objectif perso" };

// Écart signé en minutes/secondes : « +4 min 01 », « −1 min 12 »
// Écart d'allure : « +11 s/km »
function fmtEcartAllure(sec) {
  if (sec == null) return null;
  const a = Math.round(Math.abs(sec));
  const signe = sec > 0 ? "+" : sec < 0 ? "−" : "";
  return a >= 60 ? `${signe}${Math.floor(a / 60)}:${String(a % 60).padStart(2, "0")} /km` : `${signe}${a} s/km`;
}

const ORIGINE_REALISE = { saisi: "saisi à la main", liee: "séance liée", jour: "séance du jour" };

const DISTANCES = [["5 km", 5], ["10 km", 10], ["Semi", 21.0975], ["Marathon", 42.195]];

// Jauge façon anneaux d'activité : piste grise, remplissage vert
function Barre({ pct, repere }) {
  return (
    <div className="relative h-2 rounded-full bg-remplissage overflow-hidden">
      <div className="h-full rounded-full bg-ios-green transition-all duration-500"
        style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
      {repere != null && (
        <div className="absolute -top-0.5 -bottom-0.5 w-[2px] rounded-full bg-label/50"
          style={{ left: `${Math.min(100, Math.max(0, repere))}%` }} title="Attendu à date" />
      )}
    </div>
  );
}

function Tuile({ label, value, sub, ton }) {
  return (
    <div className="tuile px-3 py-2.5 min-w-0">
      <p className="text-[12px] text-label-2 truncate">{label}</p>
      <p className={clsx("font-rounded text-[17px] font-bold chiffres truncate",
        ton === "bon" ? "text-ios-green" : ton === "mauvais" ? "text-ios-orange" : "text-label")}>{value}</p>
      {sub && <p className="text-[11px] text-label-2 truncate">{sub}</p>}
    </div>
  );
}

// Tracé lié à une course, déplié à la demande (la carte ne se charge qu'à l'ouverture)
function TraceObjectif({ id }) {
  const q = useQuery({ queryKey: ["itineraire-favori", id], queryFn: () => getFavoriItineraire(id) });
  if (q.data?.points?.length > 1) {
    return (
      <Suspense fallback={<div className="h-[180px] rounded-xl bg-remplissage" />}>
        <ApercuParcours points={q.data.points} />
      </Suspense>
    );
  }
  if (q.isError) return <p className="text-[13px] text-label-2">Tracé introuvable : le parcours a peut-être été supprimé.</p>;
  return <div className="h-[180px] rounded-xl bg-remplissage animate-pulse" />;
}

export function ObjectifCarte({ o, onEdit, compact = false }) {
  const j = o.jours_restants;
  const echeance = o.date_cible
    ? j > 0 ? `J-${j}` : j === 0 ? "Aujourd'hui" : `il y a ${-j} j`
    : null;

  const [traceOuvert, setTraceOuvert] = useState(false);
  const avecTrace = !compact && o.type === "course" && !!o.itineraire_id;
  const avecPreparation = !compact && o.type === "course" && o.statut === "actif";
  const avecCompteRendu = !compact && !!o.realise;
  const avecPage = !compact && !!o.url;

  return (
    <div className={clsx("card p-4 flex flex-col gap-3 min-w-0", o.statut !== "actif" && "opacity-60")}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className={clsx("text-[13px] font-semibold", o.type === "course" ? "text-ios-orange" : "text-ios-green")}>
            {o.type === "course" ? "Course" : "Objectif perso"}
            <span className="font-normal text-label-2">
              {o.sport ? ` · ${sportInfo(o.sport).label}` : ""}
              {o.date_cible ? ` · ${fmtDate(o.date_cible)}` : ""}
            </span>
          </p>
          <h3 className="text-[17px] font-semibold truncate">{o.titre}</h3>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {/* Course courue mais temps visé manqué : « Terminé », pas « Atteint » */}
          {o.statut === "atteint" && (o.realise && o.ecart_sec > 0
            ? <span className="badge bg-remplissage text-label-2">Terminé</span>
            : <span className="badge bg-ios-green/15 text-ios-green">Atteint</span>)}
          {o.statut === "abandonne" && <span className="badge bg-remplissage text-label-2">Abandonné</span>}
          {o.statut === "actif" && echeance && (
            <span className="badge bg-brand/[0.12] text-brand text-[12px] chiffres">{echeance}</span>
          )}
          {onEdit && <button onClick={() => onEdit(o)} className="btn-texte text-[15px]">Modifier</button>}
        </div>
      </div>

      {o.type === "course" ? (
        <div className={clsx("grid gap-2", compact ? "grid-cols-2" : "grid-cols-2 sm:grid-cols-[repeat(auto-fit,minmax(9.5rem,1fr))]")}>
          {/* Une tuile sans valeur ne s'affiche pas : la carte reste courte tant que l'objectif est vague */}
          {o.distance_km > 0 && <Tuile label="Distance" value={fmtDistance(o.distance_km, 2)} sub={o.dplus_m ? `${nombre(o.dplus_m, 0)} m D+` : null} />}
          {o.temps_cible_sec > 0 && <Tuile label="Objectif" value={o.temps_cible_str} sub={o.allure_cible_str} />}
          {o.realise ? (
            <>
              {/* Course courue : écart sur le temps final (réalisé − visé) */}
              <Tuile label="Réalisé" value={o.realise.temps_str}
                sub={o.realise.titre ? `${o.realise.titre}` : ORIGINE_REALISE[o.realise.origine]} />
              {o.ecart_sec != null && (
                <Tuile label="Écart" value={fmtEcart(o.ecart_sec)} sub={fmtEcartAllure(o.ecart_allure_sec_km)}
                  ton={o.ecart_sec <= 0 ? "bon" : "mauvais"} />
              )}
            </>
          ) : (
            <>
              {o.prediction && (
                <Tuile label="Prédiction" value={o.prediction.temps_str} sub={`base : ${o.prediction.base}`}
                  ton={o.ecart_prediction_sec == null ? null : o.ecart_prediction_sec <= 0 ? "bon" : "mauvais"} />
              )}
              {o.ecart_prediction_sec != null && (
                <Tuile label="Écart prévu" value={fmtEcart(o.ecart_prediction_sec)} sub="prédiction − objectif"
                  ton={o.ecart_prediction_sec <= 0 ? "bon" : "mauvais"} />
              )}
            </>
          )}
          {!compact && !o.realise && (
            <>
              <Tuile label="Sur 4 semaines" value={`${nombre(o.km_hebdo_4sem)} km/sem`} />
              {o.plus_longue_4sem_km > 0 && <Tuile label="Plus longue sortie" value={`${nombre(o.plus_longue_4sem_km)} km`} sub="4 dernières semaines" />}
            </>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex items-baseline justify-between">
            <span className="font-rounded text-[22px] font-bold chiffres">
              {nombre(o.valeur_actuelle)}
              <span className="text-[15px] font-semibold text-label-2">
                {o.valeur_cible ? ` / ${nombre(o.valeur_cible)}` : ""} {o.unite ?? ""}
              </span>
            </span>
            {o.pourcentage != null && <span className="text-[15px] font-semibold text-ios-green chiffres">{nombre(o.pourcentage, 0)} %</span>}
          </div>
          {o.valeur_cible ? (
            <Barre pct={o.pourcentage ?? 0}
              repere={o.attendu_a_date != null ? (100 * o.attendu_a_date) / o.valeur_cible : null} />
          ) : null}
          {o.projection != null && (
            <p className="text-[13px] text-label-2">
              Attendu à date : {nombre(o.attendu_a_date)} {o.unite} · Projection :{" "}
              <span className={clsx("font-semibold", o.projection >= o.valeur_cible ? "text-ios-green" : "text-ios-orange")}>
                {nombre(o.projection)} {o.unite}
              </span>
            </p>
          )}
          {o.necessaire_semaine != null && (
            <p className="text-[13px] text-label-2">
              Reste {nombre(o.reste)} {o.unite}, soit <span className="font-semibold text-label chiffres">{nombre(o.necessaire_semaine)} {o.unite}</span> par semaine
              {o.debute_dans_jours ? ` à partir du ${fmtDate(o.date_debut)}` : ""} · {nombre(o.rythme_4sem)} {o.unite} par semaine ces 4 dernières semaines
            </p>
          )}
        </div>
      )}

      {!compact && o.notes && <p className="text-[13px] text-label-2 whitespace-pre-line">{o.notes}</p>}
      {avecTrace && traceOuvert && <TraceObjectif id={o.itineraire_id} />}
      {/* Actions : toujours au pied de la carte, même quand la voisine est plus haute */}
      {(avecTrace || avecPreparation || avecCompteRendu || avecPage) && (
        <div className="mt-auto pt-1 flex flex-wrap items-center gap-x-3 gap-y-2">
          {avecTrace && (
            <button type="button" onClick={() => setTraceOuvert((v) => !v)} aria-expanded={traceOuvert} className="btn-gris btn-sm">
              {traceOuvert ? "Masquer" : "Voir le tracé"}
            </button>
          )}
          {avecPreparation && (
            <Link to={`/objectifs/preparation?id=${o.id}`} className="btn-teinte btn-sm">Préparer la course</Link>
          )}
          {avecCompteRendu && (
            <Link to={`/objectifs/compte-rendu?id=${o.id}`} className="btn-teinte btn-sm">Compte rendu</Link>
          )}
          {avecPage && (
            <a href={o.url} target="_blank" rel="noreferrer" className="btn-texte text-[15px] whitespace-nowrap">Site officiel ↗</a>
          )}
        </div>
      )}
    </div>
  );
}

function L({ label, children, className = "" }) {
  return (
    <label className={`block ${className}`}>
      <span className="libelle">{label}</span>
      {children}
    </label>
  );
}

// Tracé de la course : import d'un GPX, aperçu carte + profil, remplacement ou retrait
function TraceCourse({ objectif, trace, setTrace, onImport }) {
  const fichier = useRef(null);
  const [erreur, setErreur] = useState(null);
  const lieId = !trace && objectif?.itineraire_id ? objectif.itineraire_id : null;
  const lie = useQuery({ queryKey: ["itineraire-favori", lieId], queryFn: () => getFavoriItineraire(lieId), enabled: !!lieId });
  const points = trace?.nouveau?.points ?? (lieId ? lie.data?.points : null);

  async function importer(f) {
    if (!f) return;
    setErreur(null);
    try {
      const { points: pts, nom } = lireGpx(await f.text());
      const r = resumerTrace(pts);
      if (!r) throw new Error();
      setTrace({ nouveau: r });
      onImport({ ...r, nom });
    } catch {
      setErreur("Fichier GPX illisible ou sans tracé.");
    }
  }

  return (
    <div className="col-span-2 space-y-2">
      <span className="libelle">Tracé de la course</span>
      {points?.length > 1 ? (
        <Suspense fallback={<div className="h-[180px] rounded-xl bg-remplissage" />}>
          <ApercuParcours points={points} />
        </Suspense>
      ) : lieId && lie.isLoading ? (
        <div className="h-[180px] rounded-xl bg-remplissage animate-pulse" />
      ) : (
        <button type="button" onClick={() => fichier.current?.click()}
          className="w-full rounded-xl border border-dashed border-separateur px-4 py-5 text-center">
          <span className="block text-[15px] font-semibold text-brand">Importer le GPX</span>
          <span className="block text-[12px] text-label-2 mt-0.5">Aperçu du parcours et de son profil · distance et D+ remplis s'ils sont vides</span>
        </button>
      )}
      {points?.length > 1 && (
        <div className="flex gap-2">
          <button type="button" className="btn-gris btn-sm flex-1" onClick={() => fichier.current?.click()}>Remplacer le GPX</button>
          <button type="button" className="btn-gris btn-sm flex-1 text-ios-red" onClick={() => setTrace(objectif?.itineraire_id ? { retire: true } : null)}>Retirer</button>
        </div>
      )}
      {trace?.nouveau && <p className="text-[12px] text-label-2">À l'enregistrement, il rejoint aussi Itinéraires › Mes parcours.</p>}
      {erreur && <p className="text-[13px] text-ios-red">{erreur}</p>}
      <input ref={fichier} type="file" accept=".gpx,application/gpx+xml" className="hidden"
        onChange={(e) => { importer(e.target.files?.[0]); e.target.value = ""; }} />
    </div>
  );
}

const ANNEE = new Date().getFullYear();

function ModalObjectif({ objectif, onClose }) {
  const qc = useQueryClient();
  const [f, setF] = useState(() => ({
    type: objectif?.type ?? "course",
    titre: objectif?.titre ?? "",
    sport: objectif?.sport ?? (objectif ? "" : "course"),
    date_cible: objectif?.date_cible ?? "",
    date_debut: objectif?.date_debut ?? new Date().toISOString().slice(0, 10),
    distance_km: objectif?.distance_km ?? "",
    dplus_m: objectif?.dplus_m ?? "",
    temps_cible: dureeVersTexte(objectif?.temps_cible_sec),
    url: objectif?.url ?? "",
    metrique: objectif?.metrique ?? "distance_km",
    valeur_cible: objectif?.valeur_cible ?? "",
    valeur_actuelle: objectif?.valeur_actuelle_saisie ?? "",
    unite: objectif?.metrique === "valeur_libre" ? (objectif?.unite ?? "") : "",
    statut: objectif?.statut ?? "actif",
    resultat: dureeVersTexte(objectif?.resultat_temps_sec),
    notes: objectif?.notes ?? "",
  }));
  const [erreur, setErreur] = useState(null);
  const [confirmSuppr, setConfirmSuppr] = useState(false);
  // Tracé de la course : null = inchangé, { nouveau } = GPX importé, { retire: true } = délier
  const [trace, setTrace] = useState(null);
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.value }));
  const n = (v) => (v === "" || v == null ? null : Number(String(v).replace(",", ".")));

  const invalider = () => { qc.invalidateQueries({ queryKey: ["objectifs"] }); };
  const enregistrer = useMutation({
    mutationFn: async (p) => {
      const course = p.type === "course";
      // Le GPX devient d'abord un parcours enregistré (Itinéraires › Mes parcours) : s'il échoue, rien n'est créé
      let parcours = null;
      if (course && trace?.nouveau) {
        const r = trace.nouveau;
        parcours = await creerFavoriItineraire({
          nom: p.titre.slice(0, 120), sport: p.sport === "trail" ? "trail" : "course", boucle: r.boucle,
          distance_km: r.distance_km, dplus_m: r.dplus_m, points: r.points, depart: r.points[0].slice(0, 2),
        });
        qc.invalidateQueries({ queryKey: ["itineraires-favoris"] });
      }
      const o = await (objectif ? modifierObjectif(objectif.id, p) : creerObjectif(p));
      if (parcours) return lierParcoursObjectif(o.id, parcours.id);
      if (course && trace?.retire) return lierParcoursObjectif(o.id, null);
      return o;
    },
    onSuccess: () => { invalider(); onClose(); },
    onError: (e) => setErreur(JSON.stringify(e?.response?.data?.detail ?? "Erreur")),
  });
  const supprimer = useMutation({
    mutationFn: () => supprimerObjectif(objectif.id),
    onSuccess: () => { invalider(); onClose(); },
  });

  function soumettre(e) {
    e.preventDefault();
    const course = f.type === "course";
    enregistrer.mutate({
      type: f.type,
      titre: f.titre,
      sport: f.sport || null,
      date_cible: f.date_cible || null,
      date_debut: course ? null : f.date_debut || null,
      distance_km: course ? n(f.distance_km) : null,
      dplus_m: course ? n(f.dplus_m) : null,
      temps_cible_sec: course ? parseDuree(f.temps_cible) : null,
      url: f.url || null,
      metrique: course ? null : f.metrique,
      valeur_cible: course ? null : n(f.valeur_cible),
      valeur_actuelle: !course && f.metrique === "valeur_libre" ? n(f.valeur_actuelle) : null,
      unite: !course && f.metrique === "valeur_libre" ? f.unite || null : null,
      statut: f.statut,
      resultat_temps_sec: course ? parseDuree(f.resultat) : null,
      notes: f.notes || null,
    });
  }

  return (
    <Feuille as="form" onSubmit={soumettre} onClose={onClose} titre={objectif ? TYPES[f.type] : "Nouvel objectif"}
      action={<button type="submit" className="btn-texte font-semibold" disabled={enregistrer.isPending}>
        {enregistrer.isPending ? "…" : objectif ? "OK" : "Ajouter"}
      </button>}>

      {/* Le type se choisit uniquement à la création ; en modification on reste dans son type */}
      {!objectif && (
        <Segmente options={Object.entries(TYPES)} valeur={f.type}
          onChange={(v) => setF((p) => ({ ...p, type: v }))} />
      )}

      <div className="grid grid-cols-2 gap-x-3 gap-y-4">
        <L label="Titre" className="col-span-2">
          <input required className={inputCls} value={f.titre} onChange={set("titre")}
            placeholder={f.type === "course" ? "Marathon de Paris" : `1000 km de course en ${ANNEE + 1}`} />
        </L>
        <L label="Sport">
          <Selecteur className={inputCls} value={f.sport} onChange={set("sport")}>
            <option value="">Tous sports</option>
            {Object.entries(SPORTS).map(([k, s]) => <option key={k} value={k}>{s.emoji} {s.label}</option>)}
          </Selecteur>
        </L>
        <L label={f.type === "course" ? "Date de la course" : "Échéance"}>
          <input type="date" className={inputCls} value={f.date_cible} onChange={set("date_cible")} />
        </L>

        {f.type === "course" ? (
          <>
            <div className="col-span-2 flex flex-wrap gap-1.5">
              {DISTANCES.map(([l, d]) => (
                <button type="button" key={l} onClick={() => setF((p) => ({ ...p, distance_km: d }))}
                  className={clsx("puce", Number(f.distance_km) === d && "puce-active")}>
                  {l}
                </button>
              ))}
            </div>
            <L label="Distance (km)"><input inputMode="decimal" className={inputCls} value={f.distance_km} onChange={set("distance_km")} /></L>
            <L label="D+ (m)"><input inputMode="numeric" className={inputCls} value={f.dplus_m} onChange={set("dplus_m")} /></L>
            <L label="Temps visé (h:mm:ss)"><input className={inputCls} value={f.temps_cible} onChange={set("temps_cible")} placeholder="3:30:00" /></L>
            <L label="Lien de la course"><input className={inputCls} value={f.url} onChange={set("url")} placeholder="https://…" /></L>
            <TraceCourse objectif={objectif} trace={trace} setTrace={setTrace}
              onImport={(r) => setF((p) => ({
                ...p,
                distance_km: p.distance_km === "" || p.distance_km == null ? r.distance_km : p.distance_km,
                dplus_m: (p.dplus_m === "" || p.dplus_m == null) && r.dplus_m ? r.dplus_m : p.dplus_m,
                titre: p.titre || (r.nom ?? "").slice(0, 200),
              }))} />
          </>
        ) : (
          <>
            <div className="col-span-2 flex flex-wrap items-center gap-1.5">
              <span className="text-[13px] text-label-2 mr-1">Période</span>
              {[ANNEE, ANNEE + 1].map((a) => (
                <button type="button" key={a} onClick={() => setF((p) => ({ ...p, date_debut: `${a}-01-01`, date_cible: `${a}-12-31` }))}
                  className={clsx("puce", f.date_debut === `${a}-01-01` && f.date_cible === `${a}-12-31` && "puce-active")}>
                  Année {a}
                </button>
              ))}
            </div>
            <L label="Mesure" className="col-span-2">
              <Selecteur className={inputCls} value={f.metrique} onChange={set("metrique")}>
                {Object.entries(METRIQUES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </Selecteur>
            </L>
            <L label="Début de la période"><input type="date" className={inputCls} value={f.date_debut} onChange={set("date_debut")} /></L>
            <L label="Valeur cible"><input inputMode="decimal" className={inputCls} value={f.valeur_cible} onChange={set("valeur_cible")} /></L>
            {f.metrique === "valeur_libre" && (
              <>
                <L label="Valeur actuelle"><input inputMode="decimal" className={inputCls} value={f.valeur_actuelle} onChange={set("valeur_actuelle")} /></L>
                <L label="Unité"><input className={inputCls} value={f.unite} onChange={set("unite")} placeholder="tractions, kg…" /></L>
              </>
            )}
          </>
        )}

        {objectif && (
          <L label="Statut">
            <Selecteur className={inputCls} value={f.statut} onChange={set("statut")}>
              <option value="actif">En cours</option>
              <option value="atteint">Atteint</option>
              <option value="abandonne">Abandonné</option>
            </Selecteur>
          </L>
        )}
        {objectif && f.type === "course" && (
          <L label="Temps réalisé">
            <input className={inputCls} value={f.resultat} onChange={set("resultat")}
              placeholder={objectif.realise && objectif.realise.origine !== "saisi" ? `${dureeVersTexte(objectif.realise.temps_sec)} (séance)` : "3:27:41"} />
          </L>
        )}
        <L label="Notes" className="col-span-2">
          <textarea rows={2} className={inputCls} value={f.notes} onChange={set("notes")} />
        </L>
      </div>

      {erreur && <p className="text-[13px] text-ios-red text-center break-words">{erreur}</p>}

      <div className="space-y-2">
        <button type="submit" className="btn-primaire w-full" disabled={enregistrer.isPending}>Enregistrer</button>
        {objectif && (
          <button type="button" className="btn-danger w-full" onClick={() => setConfirmSuppr(true)}>Supprimer l'objectif</button>
        )}
      </div>

      <ConfirmDialog open={confirmSuppr} title="Supprimer cet objectif ?" message={`« ${f.titre} » sera définitivement supprimé.`}
        danger pending={supprimer.isPending} confirmLabel="Supprimer"
        onConfirm={() => supprimer.mutate()} onCancel={() => setConfirmSuppr(false)} />
    </Feuille>
  );
}

export default function Objectifs() {
  const [modal, setModal] = useState(undefined);
  const { data: objectifs = [], isLoading } = useQuery({ queryKey: ["objectifs"], queryFn: getObjectifs });
  const actifs = objectifs.filter((o) => o.statut === "actif");
  const passes = objectifs.filter((o) => o.statut !== "actif");

  return (
    <Page titre="Objectifs" sousTitre="Courses officielles et objectifs perso"
      action={<BoutonAjout onClick={() => setModal(null)} label="Nouvel objectif" />}>

      {isLoading ? (
        <Squelettes n={3} label="Chargement des objectifs" />
      ) : objectifs.length === 0 ? (
        <Card>
          <div className="text-center py-8 space-y-3">
            <p className="text-4xl">🎯</p>
            <p className="text-[17px] font-semibold">Aucun objectif</p>
            <p className="text-[15px] text-label-2 max-w-sm mx-auto">
              Ajoute une course officielle (ex. marathon) ou un objectif perso (ex. 1 000 km dans l'année) : la progression se calcule toute seule.
            </p>
            <button className="btn-primaire" onClick={() => setModal(null)}>Créer un objectif</button>
          </div>
        </Card>
      ) : (
        <>
          <div className="grid gap-3 lg:grid-cols-2 lg:[&>*:last-child:nth-child(odd)]:col-span-2">
            {actifs.map((o) => <ObjectifCarte key={o.id} o={o} onEdit={setModal} />)}
          </div>
          {passes.length > 0 && (
            <div className="space-y-1.5">
              <h2 className="entete-liste">Terminés</h2>
              <div className="grid gap-3 lg:grid-cols-2 lg:[&>*:last-child:nth-child(odd)]:col-span-2">
                {passes.map((o) => <ObjectifCarte key={o.id} o={o} onEdit={setModal} />)}
              </div>
            </div>
          )}
        </>
      )}

      {modal !== undefined && <ModalObjectif objectif={modal} onClose={() => setModal(undefined)} />}
    </Page>
  );
}
